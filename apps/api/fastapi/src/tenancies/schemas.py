"""Bounded tenancy requests and public records."""

import uuid
from datetime import date
from typing import Annotated, Any, Self

from pydantic import (
    AfterValidator,
    ConfigDict,
    EmailStr,
    Field,
    NonNegativeInt,
    computed_field,
    field_validator,
    model_validator,
)
from pydantic.json_schema import SkipJsonSchema

from src.models import BaseModel, UtcDateTime
from src.utils.email_hash import normalise_email
from src.utils.text import refuse_nul

from .models import (
    TenancyDocumentKind,
    TenancyHandoverKind,
    TenancyItemKind,
    TenancyStatus,
    TenancyUnitKind,
)


def _one_space(value: str) -> str:
    return " ".join(value.split())


#: A typed name, stored with single spaces so that one person has one spelling.
PersonName = Annotated[
    str, Field(min_length=1, max_length=120), AfterValidator(_one_space)
]
Reason = Annotated[str, Field(min_length=1, max_length=500)]


class TenancyInput(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")

    @field_validator("*")
    @classmethod
    def storable(cls, value: Any) -> Any:
        return refuse_nul(value) if isinstance(value, str) else value


class TenancyMe(BaseModel):
    """What the signed-in person may do here, and the name their account shows."""

    user_id: uuid.UUID
    can: list[str]
    name: str | None


class TenancyUnitInput(TenancyInput):
    code: str = Field(min_length=1, max_length=40, pattern=r"^[a-zA-Z0-9._/-]+$")
    name: str = Field(min_length=1, max_length=160)
    kind: TenancyUnitKind
    site: str = Field(min_length=1, max_length=120)
    place: str = Field(min_length=1, max_length=200)
    size_m2: float | None = Field(
        default=None, gt=0, le=9999999999.99, multiple_of=0.01
    )
    in_use: bool = True


def _when_given[T](value: T | None) -> T:
    if value is None:
        raise ValueError("Send the value shown or leave the field out.")
    return value


class TenancyUnitUpdate(TenancyUnitInput):
    seen: Annotated[
        TenancyUnitInput | SkipJsonSchema[None], AfterValidator(_when_given)
    ] = Field(
        default=None,
        description="The unit as the page showed it. 409 when a field you change was changed since.",
    )


class TenancyUnitPublic(TenancyUnitInput):
    id: uuid.UUID


class TenancyUnitListing(TenancyUnitPublic):
    present_tenant: str | None


class TenancyContact(TenancyInput):
    name: PersonName
    role: str = Field(min_length=1, max_length=120)
    email: EmailStr | None = Field(default=None, max_length=254)
    phone: str | None = Field(default=None, min_length=1, max_length=40)

    @field_validator("email")
    @classmethod
    def one_spelling(cls, value: str | None) -> str | None:
        """Export and deletion look a person up by address."""
        return normalise_email(value) if value else None


class TenancyTenantInput(TenancyInput):
    company_name: str = Field(min_length=1, max_length=200)
    activity: str = Field(min_length=1, max_length=240)
    active: bool = True


class TenancyTenantUpdate(TenancyTenantInput):
    seen: Annotated[
        TenancyTenantInput | SkipJsonSchema[None], AfterValidator(_when_given)
    ] = Field(
        default=None,
        description="The company as the page showed it. 409 when a field you change was changed since.",
    )


class TenancyTenantPublic(TenancyTenantInput):
    id: uuid.UUID


class TenancyContacts(TenancyInput):
    """The whole list, with the revision it was read at."""

    revision: int = Field(ge=1)
    contacts: list[TenancyContact] = Field(max_length=50)


class TenancyCreate(TenancyInput):
    tenant_id: uuid.UUID
    unit_id: uuid.UUID
    start_date: date
    end_date: date
    notice_days: int = Field(default=0, ge=0, le=36500)

    @model_validator(mode="after")
    def dates_in_order(self) -> Self:
        if self.start_date >= self.end_date:
            raise ValueError("The end date must follow the start date")
        return self


class TenancyPublic(TenancyCreate):
    id: uuid.UUID
    status: TenancyStatus
    end_reason: str | None
    ended_on: date | None


class TenancyListing(TenancyPublic):
    unit_code: str
    unit_name: str
    company_name: str
    insured: bool = Field(
        description="An insurance document that is not withdrawn covers today"
    )


class TenancyEnd(TenancyInput):
    reason: Reason | None = None


class TenancyDocumentCreate(TenancyInput):
    file_id: uuid.UUID
    kind: TenancyDocumentKind
    expiry_date: date | None = None

    @model_validator(mode="after")
    def insurance_expires(self) -> Self:
        if self.kind is TenancyDocumentKind.INSURANCE and self.expiry_date is None:
            raise ValueError("Insurance needs an expiry date")
        return self


class TenancyDocumentPublic(TenancyDocumentCreate):
    id: uuid.UUID
    tenancy_id: uuid.UUID
    withdrawn_at: UtcDateTime | None
    withdrawn_reason: str | None


class TenancyReason(TenancyInput):
    reason: Reason


class TenancyTemplateLine(TenancyInput):
    area: str = Field(min_length=1, max_length=120)
    item: str = Field(min_length=1, max_length=160)


class TenancyTemplateCreate(TenancyInput):
    name: str = Field(min_length=1, max_length=120)
    lines: list[TenancyTemplateLine] = Field(min_length=1, max_length=200)

    @model_validator(mode="after")
    def distinct_lines(self) -> Self:
        if len({(line.area, line.item) for line in self.lines}) != len(self.lines):
            raise ValueError("Each item must be unique within its area")
        return self


class TenancyTemplatePublic(TenancyTemplateCreate):
    id: uuid.UUID


class TenancyHandoverCreate(TenancyInput):
    tenancy_id: uuid.UUID
    kind: TenancyHandoverKind
    template_id: uuid.UUID | None = None


class TenancyObservation(TenancyTemplateLine):
    condition: str = Field(min_length=1, max_length=120)
    note: str | None = Field(default=None, max_length=500)


class TenancyHandoverUpdate(TenancyInput):
    revision: Annotated[
        NonNegativeInt | SkipJsonSchema[None], AfterValidator(_when_given)
    ] = Field(default=None, description="The revision of the check you read.")
    lines: list[TenancyObservation] = Field(min_length=1, max_length=200)


class TenancyHandoverConfirm(TenancyInput):
    """The names recorded for both sides. Typed text, not signatures."""

    revision: int = Field(ge=1, description="The revision of the conditions you read.")
    officer: PersonName
    representative: PersonName

    @model_validator(mode="after")
    def different_people(self) -> Self:
        if self.officer.casefold() == self.representative.casefold():
            raise ValueError("Enter the names of two different people")
        return self


class TenancyHandoverLinePublic(TenancyTemplateLine):
    condition: str | None = None
    note: str | None = None
    previous_condition: str | None = None
    previous_note: str | None = None

    @computed_field
    def changed(self) -> bool | None:
        if self.previous_condition is None or self.condition is None:
            return None
        return (self.condition, self.note) != (
            self.previous_condition,
            self.previous_note,
        )


class TenancyHandoverPublic(BaseModel):
    id: uuid.UUID
    tenancy_id: uuid.UUID
    template_id: uuid.UUID
    kind: TenancyHandoverKind
    lines: list[TenancyHandoverLinePublic]
    revision: int
    recorded_by: uuid.UUID | None
    recorded_by_name: str | None = None
    officer: str | None
    representative: str | None
    confirmed_at: UtcDateTime | None
    confirmed_by: uuid.UUID | None
    confirmed_by_name: str | None = None


class TenancyItemCreate(TenancyInput):
    tenancy_id: uuid.UUID
    kind: TenancyItemKind
    number: str | None = Field(
        default=None,
        min_length=1,
        max_length=40,
        pattern=r"^[a-zA-Z0-9._/-]+$",
        description="Stamped on one key or piece of equipment. A key needs one.",
    )
    description: str = Field(min_length=1, max_length=160)
    quantity: int = Field(default=1, ge=1, le=1000000)
    issued_to: PersonName

    @model_validator(mode="after")
    def numbered_items_are_single(self) -> Self:
        if self.kind is TenancyItemKind.KEY and self.number is None:
            raise ValueError("A key needs its number")
        if self.number is not None and self.quantity != 1:
            raise ValueError("Issue numbered items one at a time")
        return self


class TenancyItemPublic(TenancyItemCreate):
    id: uuid.UUID
    issued_at: UtcDateTime
    returned_at: UtcDateTime | None
    lost_at: UtcDateTime | None
    lost_reason: str | None


class TenancyPersonLookup(TenancyInput):
    email: EmailStr = Field(max_length=254)
    name: PersonName | None = Field(
        default=None,
        description="Also find hand-overs and items under this typed name, for a person who is no longer a contact.",
    )


class TenancyPersonRecord(BaseModel):
    company_name: str
    contacts: list[TenancyContact]
    handovers: list[UtcDateTime]
    items: list[TenancyItemPublic]


class TenancyPersonExport(BaseModel):
    records: list[TenancyPersonRecord]
