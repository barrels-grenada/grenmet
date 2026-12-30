import uuid
from datetime import UTC, date, datetime
from enum import Enum
from typing import Annotated, Self

from pydantic import Field, PlainSerializer, StringConstraints, model_validator

from src.models import BaseModel, TextInput, UtcDateTime


class TrainingLevel(str, Enum):
    """How far somebody came in a lesson, from having watched it to teaching it."""

    SEEN = "seen"
    WITH_HELP = "with_help"
    ALONE = "alone"
    CAN_TEACH = "can_teach"


Title = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)
]
PathName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)
]
Reason = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=5, max_length=500)
]
LessonText = Annotated[str, StringConstraints(strip_whitespace=True, max_length=20_000)]
# No "name@" before the host: such an address looks like one site and opens another.
HttpsLink = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        max_length=2000,
        pattern=r"^https://[^\s/?#@\\.]+\.[^\s/?#@\\]+([/?#]\S*)?$",
    ),
]


QuestionId = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$"
    ),
]
Sentence = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)
]


class CheckQuestion(TextInput):
    id: QuestionId
    question: Sentence
    options: list[Sentence] = Field(min_length=2, max_length=6)
    correct_index: int = Field(ge=0, le=5, description="Counted from 0.")
    why: Sentence = Field(description="Shown with the answer.")


def _version_string(value: datetime) -> str:
    utc = value.astimezone(UTC) if value.tzinfo else value.replace(tzinfo=UTC)
    return utc.isoformat(timespec="microseconds").replace("+00:00", "Z")


# A form returns this string as it was rendered, including all six fractional digits.
EditTimestamp = Annotated[
    UtcDateTime,
    PlainSerializer(_version_string, return_type=str, when_used="json"),
]


class TrainingLessonFields(TextInput):
    title: Title
    minutes: int | None = Field(default=None, ge=1, le=480)
    link_url: HttpsLink | None = Field(
        default=None, description="Where the lesson can be read. An https address."
    )
    recording_url: HttpsLink | None = Field(
        default=None, description="Where the recording can be seen. An https address."
    )


class TrainingLessonChange(TrainingLessonFields):
    updated_at: EditTimestamp


class TrainingLessonInput(TrainingLessonFields):
    organisation_id: str = Field(min_length=1, max_length=100)
    department_id: str = Field(min_length=1, max_length=100)
    number: int = Field(
        ge=1, le=999, description="Kept for good; an ended lesson keeps its number too."
    )


class TrainingLessonPublic(TrainingLessonFields):
    updated_at: EditTimestamp
    id: uuid.UUID
    number: int
    has_text: bool = Field(description="Whether the lesson can be read in the app.")
    question_count: int


class TrainingLessonTextInput(TextInput):
    updated_at: EditTimestamp
    body: LessonText | None = Field(
        description="Plain text with simple marks for headings, lists, bold and italics; never HTML. Empty takes the text away."
    )


class CheckQuestionPublic(BaseModel):
    """A question as the learner sees it, without its answer."""

    id: str
    question: str
    options: list[str]


class CheckResult(BaseModel):
    """One marked attempt and the number of tries so far."""

    correct: int
    total: int
    taken_at: UtcDateTime
    tries: int = Field(description="How often they answered, this time included.")
    questions_changed: bool = Field(
        description="Whether the questions or their answers are no longer the ones answered."
    )


class TrainingLessonDetail(TrainingLessonPublic):
    body: str | None
    questions: list[CheckQuestionPublic]
    questions_version: str = Field(description="Sent back with the answers.")
    can_answer: bool = Field(
        description="Whether the caller works in the department, so their result is kept."
    )
    my_check: CheckResult | None = Field(description="The caller's own newest result.")
    department: TrainingLessonDepartment
    can_set: bool


class TrainingPathFields(TextInput):
    """The whole path: what is left out is taken off it."""

    name: PathName
    everyone: bool = Field(
        description="For everybody in the department; otherwise for member_ids."
    )
    lesson_ids: list[uuid.UUID] = Field(
        max_length=200, description="In the order in which they are taught."
    )
    member_ids: list[uuid.UUID] = Field(max_length=500)

    @model_validator(mode="after")
    def once(self) -> Self:
        if self.everyone and self.member_ids:
            raise ValueError("A path for everybody has no chosen people")
        for ids in (self.lesson_ids, self.member_ids):
            if len(set(ids)) != len(ids):
                raise ValueError("Name each lesson and each person once")
        return self


class TrainingPathChange(TrainingPathFields):
    updated_at: EditTimestamp


class TrainingPathInput(TrainingPathFields):
    organisation_id: str = Field(min_length=1, max_length=100)
    department_id: str = Field(min_length=1, max_length=100)


class TrainingPathPublic(BaseModel):
    updated_at: EditTimestamp
    id: uuid.UUID
    name: str
    everyone: bool
    lesson_ids: list[uuid.UUID]
    member_ids: list[uuid.UUID] = Field(
        description="Empty for a caller who may not change the path."
    )


class TrainingLessonPerson(BaseModel):
    user_id: uuid.UUID
    name: str


class TrainingLessonDepartment(BaseModel):
    id: str
    name: str


class TrainingCoursePublic(BaseModel):
    department: TrainingLessonDepartment | None
    departments: list[TrainingLessonDepartment] = Field(
        description="Departments whose lessons the caller may open."
    )
    lessons: list[TrainingLessonPublic]
    paths: list[TrainingPathPublic]
    people: list[TrainingLessonPerson] = Field(
        description="Who can be put on a path; empty for a caller who may not change it."
    )
    can_set: bool
    can_remove: bool
    next_number: int | None = Field(
        description="A number that no lesson here ever had, after the last one while there is room. Null: all 999 are used."
    )


class TrainingLevelInput(TextInput):
    submission_id: uuid.UUID
    organisation_id: str = Field(min_length=1, max_length=100)
    lesson_id: uuid.UUID
    user_id: uuid.UUID
    level: TrainingLevel
    taught_on: date = Field(ge=date(1900, 1, 1), description="On or after 1900-01-01.")
    trained_by: uuid.UUID | None = Field(
        default=None, description="Who taught; left out, the caller."
    )


class TrainingLevelPublic(BaseModel):
    id: uuid.UUID
    lesson_id: uuid.UUID
    user_id: uuid.UUID
    level: TrainingLevel
    taught_on: date
    trained_by: uuid.UUID
    recorded_by: uuid.UUID


class TrainingLevelWithdrawInput(TextInput):
    organisation_id: str = Field(min_length=1, max_length=100)
    reason: Reason


class TrainingProgressCell(BaseModel):
    lesson_id: uuid.UUID
    level: TrainingLevel | None = Field(description="Null: not started.")
    entry_id: uuid.UUID | None = None
    taught_on: date | None = None
    trained_by_name: str | None = None
    may_give: list[TrainingLevel] = Field(
        description="Levels the caller may record for this person in this lesson."
    )
    can_withdraw: bool = False
    check: CheckResult | None = Field(
        default=None, description="The newest result of the check questions."
    )


class CheckAnswer(BaseModel):
    question_id: QuestionId
    option: int = Field(ge=0, le=5, description="The chosen option, counted from 0.")


class CheckAnswersInput(TextInput):
    organisation_id: str = Field(min_length=1, max_length=100)
    questions_version: str = Field(max_length=64)
    answers: list[CheckAnswer] = Field(min_length=1, max_length=20)


class CheckedAnswer(BaseModel):
    question_id: str
    right: bool
    correct_index: int
    why: str


class CheckedAnswers(BaseModel):
    result: CheckResult
    answers: list[CheckedAnswer]


class CourseFileLesson(TextInput):
    """What is left out stays as it is; ``null`` clears it."""

    number: int = Field(ge=1, le=999)
    title: Title
    draft: bool = Field(
        default=False,
        description="Not ready: this lesson and its questions are left out.",
    )
    minutes: int | None = Field(default=None, ge=1, le=480)
    body: LessonText | None = None
    link_url: HttpsLink | None = None
    recording_url: HttpsLink | None = None


class CourseFileQuestion(CheckQuestion):
    lesson: int = Field(ge=1, le=999, description="The number of its lesson.")


class CourseFileInput(TextInput):
    organisation_id: str = Field(min_length=1, max_length=100)
    department_id: str = Field(min_length=1, max_length=100)
    lessons: list[CourseFileLesson] = Field(min_length=1, max_length=200)
    questions: list[CourseFileQuestion] = Field(default_factory=list, max_length=1000)
    save: bool = Field(
        default=False, description="False only reports what would change."
    )
    checked: str | None = Field(
        default=None,
        max_length=64,
        description="From a successful check, required to save.",
    )
    new_titles: bool = Field(
        default=False,
        description="Whether the file may give a lesson another title. False makes that a problem, because it can be a different lesson.",
    )


class CourseFileReport(BaseModel):
    checked: str | None = Field(description="Send it back to save this checked file.")
    saved: bool
    problems: list[str] = Field(description="Nothing is saved while there is one.")
    added: list[str] = Field(description="Lessons as '3. Title'.")
    changed: list[str]
    unchanged: int
    drafts: list[str] = Field(description="Left out because they are marked as draft.")
    questions: int = Field(description="Questions in the lessons that are taken over.")


class TrainingProgressPerson(BaseModel):
    user_id: uuid.UUID
    name: str
    paths: list[str]
    left: int = Field(description="Lessons shown here that are not yet done alone.")
    cells: list[TrainingProgressCell]
    can_open_record: bool = Field(
        description="Whether the caller may open this person's lesson record."
    )


class TrainingProgressPublic(BaseModel):
    department: TrainingLessonDepartment | None
    departments: list[TrainingLessonDepartment]
    lessons: list[TrainingLessonPublic]
    data: list[TrainingProgressPerson]
    count: int
    page: int
    size: int


class LessonRecordEntry(BaseModel):
    id: uuid.UUID
    level: TrainingLevel
    taught_on: date
    trained_by_name: str
    recorded_by_name: str = Field(description="Who signed the level off.")
    recorded_at: UtcDateTime
    withdrawn_at: UtcDateTime | None
    withdrawn_by_name: str | None


class LessonRecordLesson(BaseModel):
    lesson_id: uuid.UUID
    number: int
    title: str = Field(description="As the lesson is called now.")
    department_name: str
    ended: bool
    needed: bool = Field(description="On a path of this person today.")
    level: TrainingLevel | None = Field(
        description="What counts now. Null: nothing recorded, or withdrawn."
    )
    check: CheckResult | None = Field(description="The newest result.")
    entries: list[LessonRecordEntry] = Field(
        description="Every level ever recorded, oldest first, withdrawn ones too."
    )


class LessonRecordPublic(BaseModel):
    user_id: uuid.UUID
    name: str
    department_name: str | None = Field(
        description="Null when none is recorded, or when job_hidden."
    )
    position: str | None
    works_here: bool
    job_hidden: bool = Field(
        description="The person's department is outside the caller's scope, so neither it nor the lessons needed there are shown."
    )
    covers: list[str] | None = Field(
        description="The departments whose lessons are in it. Null: all of them."
    )
    made_at: UtcDateTime
    made_by_name: str
    lessons: list[LessonRecordLesson]
