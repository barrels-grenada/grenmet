"""API shapes of Barrels Parking (never the ORM models; ADR-0025)."""

import uuid
from typing import Annotated, Literal, Self

from pydantic import AfterValidator, EmailStr, Field, StringConstraints, model_validator

from src.auth.onboarding_schemas import AdminReasonText
from src.models import BaseModel, UtcDateTime
from src.organisations.models import MembershipRole
from src.utils.text import refuse_nul

from .access import CarparkAccess
from .models import CarparkFullness


class CarparkMyOrganisation(BaseModel):
    """An organisation the caller belongs to that has Barrels Parking (the picker)."""

    id: str
    name: str
    role: MembershipRole


class CarparkInput(BaseModel):
    name: Annotated[
        str,
        StringConstraints(strip_whitespace=True, min_length=1, max_length=80),
        AfterValidator(refuse_nul),
    ]
    place: Annotated[
        str,
        StringConstraints(strip_whitespace=True, min_length=1, max_length=200),
        AfterValidator(refuse_nul),
    ] = Field(description="Where it is, in words a visitor understands.")
    space_count: int | None = Field(
        default=None, ge=1, le=100_000, description="Null when nobody has counted."
    )
    in_use: bool = True
    is_public: bool = Field(
        default=False, description="Show it on the organisation's public site."
    )


class CarparkUpdate(CarparkInput):
    # No defaults: a change that leaves one of these out must not switch it.
    in_use: bool
    is_public: bool = Field(description="Show it on the organisation's public site.")
    revision: int = Field(ge=1, description="The revision that was read.")


class CarparkFullnessInput(BaseModel):
    level: CarparkFullness
    revision: int = Field(
        ge=1, description="The revision that was on the screen when it was tapped."
    )


class CarparkStaffView(BaseModel):
    id: uuid.UUID
    name: str
    place: str
    space_count: int | None
    in_use: bool
    is_public: bool
    revision: int
    level: CarparkFullness | None = Field(
        description=(
            "The last record, however old, since the name, the place or the use last "
            "changed. Null when there is none."
        )
    )
    recorded_at: UtcDateTime | None
    age_seconds: int | None = Field(
        description=(
            "How old the last record was when this was answered, by the server's "
            "clock. A phone's own clock can be wrong."
        )
    )
    is_current: bool = Field(
        description="False when the last record is too old to tell a visitor."
    )


class CarparkStaffList(BaseModel):
    car_parks: list[CarparkStaffView]
    can_record: bool
    can_create: bool
    can_update: bool


class CarparkVisitorView(BaseModel):
    name: str
    place: str
    space_count: int | None
    level: CarparkFullness | None = Field(
        description="Null when there is no record from the last two hours."
    )
    recorded_at: UtcDateTime | None


class CarparkVisitorList(BaseModel):
    car_parks: list[CarparkVisitorView]


class CarparkMemberAccess(BaseModel):
    """One member of an organisation and what they may do in Barrels Parking."""

    membership_id: str
    email: str
    full_name: str
    role: MembershipRole
    access: CarparkAccess = Field(
        description="What the member's own parking role gives. See `full_access`."
    )
    full_access: bool = Field(
        description="An owner or admin: everything, without a parking role."
    )
    can_give_access: bool = Field(
        description="May give parking roles to others. A new level ends it, except for "
        "an owner or admin."
    )
    can_sign_in: bool = Field(
        description="The account may sign in to the Barrels Parking app now."
    )


class CarparkMemberAccessPage(BaseModel):
    data: list[CarparkMemberAccess]
    count: int
    page: int
    size: int


class CarparkMemberAccessUpdate(BaseModel):
    access: CarparkAccess
    reason: AdminReasonText


class CarparkMemberAdd(BaseModel):
    """An existing account, by its id or its email address."""

    user_id: uuid.UUID | None = None
    email: EmailStr | None = Field(default=None, max_length=255)
    access: Literal[CarparkAccess.ATTENDANT, CarparkAccess.MANAGER]
    reason: AdminReasonText

    @model_validator(mode="after")
    def _exactly_one_target(self) -> Self:
        if (self.user_id is None) == (self.email is None):
            raise ValueError("give exactly one of user_id or email")
        return self
