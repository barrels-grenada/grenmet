import uuid
from datetime import date
from enum import Enum
from typing import Annotated, Self

from pydantic import Field, StringConstraints, model_validator

from src.models import BaseModel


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
HttpsLink = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, max_length=2000, pattern=r"^https://[^\s/]+\.[^\s]+$"
    ),
]


class TrainingLessonChange(BaseModel):
    number: int = Field(ge=1, le=999)
    title: Title
    minutes: int | None = Field(default=None, ge=1, le=480)
    link_url: HttpsLink | None = Field(
        default=None, description="Where the lesson can be read. An https address."
    )
    recording_url: HttpsLink | None = Field(
        default=None, description="Where the recording can be seen. An https address."
    )


class TrainingLessonInput(TrainingLessonChange):
    organisation_id: str = Field(min_length=1, max_length=100)
    department_id: str = Field(min_length=1, max_length=100)


class TrainingLessonPublic(TrainingLessonChange):
    id: uuid.UUID
    has_text: bool = Field(description="Whether the lesson can be read in the app.")


class TrainingLessonTextInput(BaseModel):
    body: LessonText | None = Field(
        description="Plain text with simple marks for headings, lists, bold and italics; never HTML. Empty takes the text away."
    )


class TrainingLessonDetail(TrainingLessonPublic):
    body: str | None
    department: TrainingLessonDepartment
    can_set: bool


class TrainingPathChange(BaseModel):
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


class TrainingPathInput(TrainingPathChange):
    organisation_id: str = Field(min_length=1, max_length=100)
    department_id: str = Field(min_length=1, max_length=100)


class TrainingPathPublic(BaseModel):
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


class TrainingLevelInput(BaseModel):
    lesson_id: uuid.UUID
    user_id: uuid.UUID
    level: TrainingLevel
    taught_on: date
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


class TrainingLevelWithdrawInput(BaseModel):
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


class TrainingProgressPerson(BaseModel):
    user_id: uuid.UUID
    name: str
    paths: list[str]
    left: int = Field(description="Lessons shown here that are not yet done alone.")
    cells: list[TrainingProgressCell]


class TrainingProgressPublic(BaseModel):
    department: TrainingLessonDepartment | None
    departments: list[TrainingLessonDepartment]
    lessons: list[TrainingLessonPublic]
    data: list[TrainingProgressPerson]
    count: int
    page: int
    size: int
