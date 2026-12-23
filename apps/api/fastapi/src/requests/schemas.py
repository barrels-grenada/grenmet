"""API shapes of public requests (#1892)."""

import uuid
from datetime import date
from typing import Annotated, Self

from pydantic import AfterValidator, EmailStr, Field, model_validator

from src.models import BaseModel, UtcDateTime

from .kinds import FormModel, RequestDetails, Text, check_dates
from .models import (
    MAX_RETENTION_DAYS,
    MIN_RETENTION_DAYS,
    FoundItemState,
    PropertyCategory,
    RequestAction,
    RequestKind,
    RequestState,
)

Token = Annotated[str, Field(max_length=2048)]


# The public site


class RequestFormsPublic(BaseModel):
    """What the site's request pages may offer today."""

    kinds: list[RequestKind]
    airports: list[str]
    #: Days after closing before contact details and answers are removed.
    retention_days: int


class SenderRequestCreate(FormModel):
    name: Text = Field(min_length=2, max_length=120)
    email: EmailStr = Field(max_length=254)
    phone: str | None = Field(
        default=None, min_length=5, max_length=40, pattern=r"^[0-9+() .-]+$"
    )
    #: One of the airports the forms route lists; needed when it lists any.
    airport: Text | None = Field(default=None, max_length=80)
    details: RequestDetails
    turnstile_token: Token | None = None

    @model_validator(mode="after")
    def _dates(self) -> Self:
        check_dates(self.details)
        return self


class SenderRequestReceived(BaseModel):
    reference: str
    kind: RequestKind
    state: RequestState
    received_at: UtcDateTime


class RequestStatusLookup(FormModel):
    reference: Text = Field(min_length=4, max_length=30)
    email: EmailStr = Field(max_length=254)
    turnstile_token: Token | None = None


class RequestStatusPublic(BaseModel):
    """The state and its date, and nothing else about the request."""

    state: RequestState
    state_changed_at: UtcDateTime


# Staff


def _distinct(values: list[str]) -> list[str]:
    if len(set(values)) != len(values):
        raise ValueError("Each name may be listed once")
    return values


Names = Annotated[
    list[Annotated[Text, Field(min_length=2, max_length=80)]],
    Field(max_length=30),
    AfterValidator(_distinct),
]


class RequestSettingsUpdate(FormModel):
    open_kinds: list[RequestKind] = Field(max_length=len(RequestKind))
    airports: Names
    teams: Names
    retention_days: int = Field(ge=MIN_RETENTION_DAYS, le=MAX_RETENTION_DAYS)


class RequestSettingsPublic(BaseModel):
    open_kinds: list[RequestKind]
    airports: list[str]
    teams: list[str]
    retention_days: int


class SenderRequestSummary(BaseModel):
    id: str
    reference: str
    kind: RequestKind
    state: RequestState
    #: Ends with a decision, by a holder of the approve permission.
    needs_approval: bool
    airport: str | None
    sender_name: str | None
    assignee_user_id: uuid.UUID | None
    team: str | None
    created_at: UtcDateTime
    state_changed_at: UtcDateTime


class SenderRequestPage(BaseModel):
    data: list[SenderRequestSummary]
    count: int


class RequestHistoryEntry(BaseModel):
    action: RequestAction
    actor_user_id: uuid.UUID | None
    text: str | None
    sent_to_sender: bool
    created_at: UtcDateTime


class SenderRequestDetail(SenderRequestSummary):
    #: Null once ``contact_removed_at`` is set.
    sender_email: str | None
    sender_phone: str | None
    details: RequestDetails | None
    closed_at: UtcDateTime | None
    contact_removed_at: UtcDateTime | None
    history: list[RequestHistoryEntry]
    found_item_ids: list[str]


class RequestAnswer(FormModel):
    """An optional answer; it is mailed to the sender."""

    answer: Text | None = Field(default=None, min_length=2, max_length=1000)


class RequestAnswerRequired(FormModel):
    """A question or a reason; it is mailed to the sender."""

    answer: Text = Field(min_length=5, max_length=1000)


class RequestReopen(FormModel):
    reason: Text = Field(min_length=5, max_length=1000)


class RequestNoteCreate(FormModel):
    """An internal note. It is never mailed."""

    text: Text = Field(min_length=2, max_length=1000)


class RequestAssignment(FormModel):
    """A person, a team, both, or neither to clear the assignment."""

    assignee_user_id: uuid.UUID | None = None
    team: Text | None = Field(default=None, max_length=80)


class FoundItemCreate(FormModel):
    """Do not write a name or a document number in the description."""

    category: PropertyCategory
    description: Text = Field(min_length=3, max_length=500)
    found_on: date
    place_found: Text = Field(min_length=2, max_length=200)
    airport: Text | None = Field(default=None, max_length=80)
    storage_place: Text = Field(min_length=1, max_length=120)


class FoundItemUpdate(FormModel):
    """Only the fields sent are changed; none may be null."""

    description: Text = Field(default="", min_length=3, max_length=500)
    place_found: Text = Field(default="", min_length=2, max_length=200)
    storage_place: Text = Field(default="", min_length=1, max_length=120)


class FoundItemMatch(FormModel):
    request_id: str = Field(max_length=40)


class FoundItemHandOver(FormModel):
    handed_over_to: Text = Field(min_length=2, max_length=120)
    #: Staff looked at a photo ID. The ID's number is never recorded.
    identity_checked: bool

    @model_validator(mode="after")
    def _checked(self) -> Self:
        if not self.identity_checked:
            raise ValueError("Check the person's identity before handing over")
        return self


class FoundItemDispose(FormModel):
    note: Text = Field(min_length=3, max_length=500)


class FoundItemPublic(BaseModel):
    id: str
    reference: str
    category: PropertyCategory
    description: str
    found_on: date
    place_found: str
    airport: str | None
    storage_place: str
    state: FoundItemState
    request_id: str | None
    handed_over_to: str | None
    disposal_note: str | None
    released_at: UtcDateTime | None
    created_at: UtcDateTime


class FoundItemPage(BaseModel):
    data: list[FoundItemPublic]
    count: int


class RequestPersonLookup(FormModel):
    email: EmailStr = Field(max_length=254)


class RequestPersonRecord(BaseModel):
    """Everything held about one person's request. Staff are not named."""

    reference: str
    kind: RequestKind
    state: RequestState
    airport: str | None
    name: str | None
    email: str | None
    phone: str | None
    details: RequestDetails | None
    created_at: UtcDateTime
    closed_at: UtcDateTime | None
    texts: list[str]
    collected_items: list[str]


class RequestPersonExport(BaseModel):
    requests: list[RequestPersonRecord]


class RequestPersonErased(BaseModel):
    requests: int
