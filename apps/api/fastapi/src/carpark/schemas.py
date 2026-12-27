"""API shapes of Barrels Parking (never the ORM models; ADR-0025)."""

import uuid
from typing import Annotated

from pydantic import AfterValidator, Field, StringConstraints

from src.models import BaseModel, UtcDateTime
from src.organisations.models import MembershipRole
from src.utils.text import refuse_nul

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
