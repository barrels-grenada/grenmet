import uuid
from datetime import date
from typing import Literal, Self

from pydantic import Field, field_validator, model_validator

from src.models import BaseModel, TextInput, UtcDateTime

from .validity import TrainingStatus


class TrainingRecordInput(TextInput):
    organisation_id: str = Field(min_length=1, max_length=100)
    user_id: uuid.UUID
    course_name: str = Field(min_length=1, max_length=200)
    provider: str = Field(min_length=1, max_length=200)
    completed_on: date
    result: Literal["completed", "attended", "failed"]
    expires_on: date | None = None
    notes: str | None = Field(default=None, max_length=2000)

    @field_validator("course_name", "provider")
    @classmethod
    def nonblank(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("This field cannot be blank")
        return value

    @model_validator(mode="after")
    def dates(self) -> Self:
        if self.expires_on and (
            self.result != "completed" or self.expires_on < self.completed_on
        ):
            raise ValueError("Expiry must be on or after successful completion")
        return self


class TrainingArchiveInput(TextInput):
    reason: str = Field(min_length=5, max_length=500)

    @field_validator("reason")
    @classmethod
    def nonblank(cls, value: str) -> str:
        value = value.strip()
        if len(value) < 5:
            raise ValueError("Give a reason of at least five characters")
        return value


class TrainingRecordPublic(TrainingRecordInput):
    id: uuid.UUID
    department_id: str
    created_by: uuid.UUID
    created_at: UtcDateTime
    archived_at: UtcDateTime | None = None
    archive_reason: str | None = None
    can_manage: bool = False


class TrainingRecordList(BaseModel):
    data: list[TrainingRecordPublic]
    count: int
    page: int
    size: int
    can_create: bool


class TrainingEmployeePublic(BaseModel):
    user_id: uuid.UUID
    name: str
    department_id: str
    can_create: bool


class TrainingEmployeeList(BaseModel):
    data: list[TrainingEmployeePublic]
    count: int
    page: int
    size: int


class TrainingRequirementInput(TextInput):
    organisation_id: str = Field(min_length=1, max_length=100)
    department_id: str = Field(min_length=1, max_length=100)
    position: str | None = Field(
        default=None,
        max_length=150,
        description="Only people in this position; left out, the whole department.",
    )
    course_name: str = Field(min_length=1, max_length=200)
    valid_months: int | None = Field(
        default=None,
        ge=1,
        le=120,
        description="Months the training counts; left out, it does not end by itself.",
    )

    @field_validator("course_name")
    @classmethod
    def named(cls, value: str) -> str:
        value = " ".join(value.split())
        if not value:
            raise ValueError("Name the training")
        return value

    @field_validator("position")
    @classmethod
    def tidy_position(cls, value: str | None) -> str | None:
        return " ".join(value.split()) or None if value else None


class TrainingRequirementPublic(TrainingRequirementInput):
    id: uuid.UUID
    department_name: str
    can_remove: bool = False


class TrainingRequirementDepartment(BaseModel):
    """A department the caller may set training for, with the positions held there."""

    id: str
    name: str
    positions: list[str]


class TrainingRequirementList(BaseModel):
    data: list[TrainingRequirementPublic]
    count: int
    page: int
    size: int
    departments: list[TrainingRequirementDepartment] = Field(
        description="Departments the caller may set training for."
    )


class TrainingMatrixCourse(BaseModel):
    key: str
    name: str


class TrainingMatrixCell(BaseModel):
    course_key: str
    status: TrainingStatus
    ends_on: date | None = Field(
        default=None, description="Last day the training counts, when it ends."
    )


class TrainingMatrixPerson(BaseModel):
    user_id: uuid.UUID
    name: str
    department_id: str
    department_name: str
    position: str | None = None
    cells: list[TrainingMatrixCell]


class TrainingMatrixDepartment(BaseModel):
    id: str
    name: str


class TrainingMatrixTotals(BaseModel):
    """Needed courses in the caller's scope, by status, before paging."""

    valid: int = 0
    ends_soon: int = 0
    ended: int = 0
    missing: int = 0


class TrainingMatrixPublic(BaseModel):
    courses: list[TrainingMatrixCourse]
    data: list[TrainingMatrixPerson]
    count: int
    page: int
    size: int
    totals: TrainingMatrixTotals
    departments: list[TrainingMatrixDepartment] = Field(
        description="Departments whose people the caller may see."
    )
    reminder_days: list[int] = Field(
        description="Days before its end that training is reminded of here, longest first; empty when switched off."
    )
