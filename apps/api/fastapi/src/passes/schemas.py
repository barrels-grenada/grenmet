import uuid
from datetime import date
from typing import Annotated, Literal, Self

from pydantic import AfterValidator, Field, StringConstraints, model_validator

from src.models import BaseModel, UtcDateTime
from src.utils.text import refuse_nul

from .models import (
    DEFAULT_MAX_MONTHS,
    PassAction,
    PassInvalidReason,
    PassStatus,
)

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
    max_months: int = Field(default=DEFAULT_MAX_MONTHS, ge=1, le=120)


class PassLevelSave(PassLevelInput):
    replaces: PassLevelInput | None = Field(
        default=None,
        description="The level as the page showed it; null for a new one. 409 when it is different now.",
    )


class PassConditionsInput(BaseModel):
    text: Annotated[
        str,
        StringConstraints(strip_whitespace=True, min_length=1, max_length=20_000),
        NoNul,
    ]
    #: The version that was read before writing this one; null for the first.
    replaces: str | None = Field(default=None, max_length=80)


class PassConditionsPublic(BaseModel):
    """``version`` goes into the application as ``conditions_version``."""

    version: str
    text: str
    published_at: UtcDateTime


class PassConditionsCurrent(BaseModel):
    #: Null until the first text is published. Nobody can apply before that.
    current: PassConditionsPublic | None


class PassMe(BaseModel):
    """The signed-in member: the pass keys held now, and what their account knows."""

    user_id: uuid.UUID
    can: list[str]
    name: str | None
    phone: str | None


class PassColleague(BaseModel):
    user_id: uuid.UUID
    name: str | None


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
        needs_previous = self.action in (
            PassAction.RENEWAL,
            PassAction.REPLACEMENT,
            PassAction.CHANGE_DETAILS,
        )
        if needs_previous != (self.previous_id is not None):
            raise ValueError(
                "A renewal, replacement or change of details names the previous pass, "
                "and no other application does"
            )
        return self


class PassCorrection(PassApplication):
    version: int | None = Field(default=None, ge=1, le=2_147_483_647)


class PassReason(BaseModel):
    reason: Detail


class PassReview(BaseModel):
    """``version`` is the one the reviewer read; a changed application is a 409."""

    version: int = Field(ge=1, le=2_147_483_647)


class PassApproval(PassReview):
    last_day: date
    allow_second: bool = False


class PassReviewReason(PassReview, PassReason):
    pass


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


class PassCheckPublic(BaseModel):
    valid: bool
    reason: PassInvalidReason | None = None
    level: str | None = None
    valid_from: date | None = None
    valid_to: date | None = None


class PassSearch(BaseModel):
    status: PassStatus | None = None
    waiting: bool = False
    #: Cards that must come back and have not: the person left, or the card ended or
    #: was replaced or revoked.
    to_collect: bool = False
    expiring_days: int | None = Field(default=None, ge=0, le=3660)
    q: Annotated[str, StringConstraints(max_length=160), NoNul] | None = None


class AccessPassPublic(BaseModel):
    """``note``, ``reason`` and ``issued_by`` are empty for a reader they are not for."""

    id: uuid.UUID
    version: int
    applicant_name: str
    #: The name on the account that applied, beside the name that was typed.
    account_name: str | None
    mine: bool
    #: The card is kept for collection after its holder's account was deleted.
    holder_deleted: bool = False
    #: On the detail read, a manager can revoke later issued cards from this one.
    has_issued_successors: bool = False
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
    second_allowed: bool
    issued_by: uuid.UUID | None
    issued_at: UtcDateTime | None
    cancelled_before_use_at: UtcDateTime | None = None
    #: The holder is no longer an active member, so the pass is not valid.
    left: bool
    #: The card is out and must come back.
    to_collect: bool
    #: Another pass of this person was revoked. Null for a reader who does not decide.
    revoked_before: bool | None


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
