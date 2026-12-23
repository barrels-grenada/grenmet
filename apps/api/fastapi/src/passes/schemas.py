import uuid
from datetime import date
from typing import Annotated, Literal, Self

from pydantic import AfterValidator, Field, StringConstraints, model_validator

from src.models import BaseModel, UtcDateTime
from src.utils.text import refuse_nul

from .models import PassAction, PassStatus

NoNul = AfterValidator(refuse_nul)
Name = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160), NoNul
]
Code = Annotated[str, StringConstraints(max_length=40, pattern=r"^[a-z][a-z0-9-]*$")]
Detail = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500), NoNul
]


class PassLevelInput(BaseModel):
    code: Code
    label: Annotated[
        str,
        StringConstraints(strip_whitespace=True, min_length=1, max_length=100),
        NoNul,
    ]
    enabled: bool = True


class PassApplication(BaseModel):
    applicant_name: Name
    company: Name
    phone: Annotated[
        str,
        StringConstraints(strip_whitespace=True, min_length=1, max_length=30),
        NoNul,
    ]
    action: PassAction
    note: Detail | None = None
    previous_id: uuid.UUID | None = None
    level_code: Code
    agreed: Literal[True]
    conditions_version: Annotated[
        str,
        StringConstraints(strip_whitespace=True, min_length=1, max_length=80),
        NoNul,
    ]

    @model_validator(mode="after")
    def validate_action(self) -> Self:
        if self.action == PassAction.OTHER and not self.note:
            raise ValueError("Explain the other action")
        needs_previous = self.action in (PassAction.RENEWAL, PassAction.REPLACEMENT)
        if needs_previous != (self.previous_id is not None):
            raise ValueError("Only renewals and replacements require a previous pass")
        return self


class PassReason(BaseModel):
    reason: Detail


class PassRefusal(PassReason):
    withdraw_approval: bool = False


class PassNumber(BaseModel):
    number: Annotated[
        str,
        StringConstraints(
            strip_whitespace=True,
            max_length=40,
            pattern=r"^[A-Za-z0-9][A-Za-z0-9./-]*$",
            to_upper=True,
        ),
    ]


class PassIssue(PassNumber):
    valid_from: date
    valid_to: date

    @model_validator(mode="after")
    def dates(self) -> Self:
        if self.valid_to < self.valid_from:
            raise ValueError("The end date precedes the start date")
        return self


class PassCheckPublic(BaseModel):
    valid: bool
    level: str | None = None
    valid_from: date | None = None
    valid_to: date | None = None


class PassSearch(BaseModel):
    status: PassStatus | None = None
    waiting: bool = False
    expiring_days: int | None = Field(default=None, ge=0, le=3660)
    q: Annotated[str, StringConstraints(max_length=160), NoNul] | None = None


class AccessPassPublic(BaseModel):
    id: uuid.UUID
    applicant_name: str
    company: str
    phone: str
    action: PassAction
    note: str | None
    previous_id: uuid.UUID | None
    level_code: str
    level: str
    conditions_version: str
    agreed_at: UtcDateTime
    created_at: UtcDateTime
    status: PassStatus
    reason: str | None
    number: str | None
    valid_from: date | None
    valid_to: date | None
    issued_by: uuid.UUID | None
    issued_at: UtcDateTime | None


class AccessPassPage(BaseModel):
    data: list[AccessPassPublic]
    count: int
    page: int
    size: int


class VisitorPassCreate(BaseModel):
    visitor: Name
    company: Name
    host: Name
    escort: Name
    hours: int = Field(ge=1, le=24)


class VisitorPassPublic(BaseModel):
    id: uuid.UUID
    visitor: str
    company: str
    host: str
    escort: str
    issued_at: UtcDateTime
    valid_until: UtcDateTime
    returned_at: UtcDateTime | None


class VisitorPassPage(BaseModel):
    data: list[VisitorPassPublic]
    count: int
    page: int
    size: int
