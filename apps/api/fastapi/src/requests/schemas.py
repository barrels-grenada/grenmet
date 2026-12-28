"""API shapes of public requests (#1892)."""

import uuid
from datetime import UTC, date, datetime
from enum import Enum
from typing import Annotated, Self

from pydantic import AfterValidator, EmailStr, Field, field_validator, model_validator

from src.models import BaseModel, UtcDateTime

from .kinds import FormModel, Line, RequestDetails, Text
from .models import (
    MAX_RETENTION_DAYS,
    MIN_RETENTION_DAYS,
    FoundItemState,
    PropertyCategory,
    RequestAction,
    RequestDecision,
    RequestKind,
    RequestState,
)
from .steps import FoundItemStep, RequestStep

Token = Annotated[str, Field(max_length=2048)]


# The public site


class RequestFormsPublic(BaseModel):
    """What the site's request pages may offer today."""

    kinds: list[RequestKind]
    airports: list[str]
    #: Days after closing before contact details and answers are removed.
    retention_days: int


class SenderRequestCreate(FormModel):
    #: A random id the form makes for one request. Sending the same request again with
    #: the same id answers the first reference and stores nothing.
    request_key: uuid.UUID
    name: Line = Field(min_length=2, max_length=120)
    email: EmailStr = Field(max_length=254)
    phone: str | None = Field(
        default=None, min_length=5, max_length=40, pattern=r"^[0-9+() .-]+$"
    )
    #: One of the airports the forms route lists; needed when it lists any.
    airport: Line | None = Field(default=None, max_length=80)
    #: A retry after the airport choices changed can replay the original airport.
    airport_corrected: bool = False
    details: RequestDetails
    #: The period the page showed, from the forms route. Removal never waits longer.
    retention_days: int = Field(ge=MIN_RETENTION_DAYS, le=MAX_RETENTION_DAYS)
    turnstile_token: Token | None = None


class SenderRequestReceived(BaseModel):
    reference: str
    kind: RequestKind
    state: RequestState
    received_at: UtcDateTime


class RequestStatusLookup(FormModel):
    reference: Line = Field(min_length=4, max_length=30)
    email: EmailStr = Field(max_length=254)
    turnstile_token: Token | None = None


class RequestStatusPublic(BaseModel):
    """The state, the decision and the date, and nothing else about the request."""

    state: RequestState
    #: How it ended; null while it is open.
    decision: RequestDecision | None
    state_changed_at: UtcDateTime


# Staff


def _distinct(values: list[str]) -> list[str]:
    if len(set(values)) != len(values):
        raise ValueError("Each name may be listed once")
    return values


Names = Annotated[
    list[Annotated[Line, Field(min_length=2, max_length=80)]],
    Field(max_length=30),
    AfterValidator(_distinct),
]


class RequestSettingsValues(FormModel):
    open_kinds: list[RequestKind] = Field(max_length=len(RequestKind))
    airports: Names
    teams: Names
    retention_days: int = Field(ge=MIN_RETENTION_DAYS, le=MAX_RETENTION_DAYS)


class RequestSettingsUpdate(RequestSettingsValues):
    #: What the page showed. When it is sent and the settings are other ones now,
    #: nothing is saved (409).
    seen: RequestSettingsValues | None = None


class RequestSettingsState(BaseModel):
    open_kinds: list[RequestKind]
    airports: list[str]
    teams: list[str]
    retention_days: int


class RequestSettingsPublic(RequestSettingsState):
    #: The reader may save the settings.
    can_change: bool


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
    #: Null when nobody has it, or when the account has no name of its own.
    assignee_name: str | None
    team: str | None
    created_at: UtcDateTime
    state_changed_at: UtcDateTime


class SenderRequestPage(BaseModel):
    data: list[SenderRequestSummary]
    count: int


class RequestAssignee(BaseModel):
    user_id: uuid.UUID
    #: Null when the account has no name of its own.
    name: str | None


class RequestAssignees(BaseModel):
    data: list[RequestAssignee]
    #: From the settings: somebody who assigns need not hold the key that reads those.
    teams: list[str]


class RequestMailState(str, Enum):
    """What became of the mail one step sent."""

    WAITING = "waiting"
    SENT = "sent"
    #: Dropped for a later answer, refused by the provider, or never allowed to leave.
    NOT_SENT = "not_sent"


class RequestHistoryEntry(BaseModel):
    action: RequestAction
    actor_user_id: uuid.UUID | None
    #: Null when no member of staff did it, or the account has no name of its own.
    actor_name: str | None
    text: str | None
    #: The text went into a mail. ``mail`` says whether that mail left.
    sent_to_sender: bool
    #: Null when the step sent no mail, or nothing is known about it any more.
    mail: RequestMailState | None
    created_at: UtcDateTime


class SenderRequestDetail(SenderRequestSummary):
    #: Null once ``contact_removed_at`` is set.
    sender_email: str | None
    sender_phone: str | None
    details: RequestDetails | None
    closed_at: UtcDateTime | None
    contact_removed_at: UtcDateTime | None
    history: list[RequestHistoryEntry]
    #: What the reader may do with the request now.
    steps: list[RequestStep]
    #: Every item matched to it, also those that were handed over.
    found_item_ids: list[str]
    #: Those of ``found_item_ids`` that were handed over.
    collected_item_ids: list[str]
    #: The reader may open those items; not everybody who reads a request may.
    can_open_found_items: bool


#: As long as the column (``FoundItem.id``).
FoundItemId = Annotated[str, Field(max_length=40)]


class RequestSeen(FormModel):
    """What the page showed when the person decided."""

    #: Lines in ``history``.
    history: int = Field(ge=1)
    found_item_ids: list[FoundItemId] = Field(max_length=200)
    collected_item_ids: list[FoundItemId] = Field(max_length=200)
    #: SHA-256 of the sorted matched and collected lists, comma joined and separated by /.
    items_fingerprint: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")
    #: Checked when starting work. Null means nobody was shown as the assignee.
    assignee_user_id: uuid.UUID | None = None


class SeenForm(FormModel):
    #: A newer event makes a different action on this view stale (409).
    seen: RequestSeen | None = None


class RequestAnswer(SeenForm):
    """An optional answer; it is mailed to the sender."""

    answer: Text | None = Field(default=None, min_length=2, max_length=1000)


class RequestAnswerRequired(SeenForm):
    """A question or a reason; it is mailed to the sender."""

    answer: Text = Field(min_length=5, max_length=1000)


class RequestReopen(SeenForm):
    reason: Text = Field(min_length=5, max_length=1000)


class RetryableForm(FormModel):
    #: When a keyed form opened. It may be retried for 24 hours from this time.
    opened_at: UtcDateTime | None = None

    @field_validator("opened_at")
    @classmethod
    def _opened_at_in_utc(cls, value: datetime | None) -> datetime | None:
        # The write routes compare this with utc_now(), a naive UTC time.
        if value is None or value.tzinfo is None:
            return value
        try:
            return value.astimezone(UTC).replace(tzinfo=None)
        except OverflowError as error:
            raise ValueError("The date is out of range") from error


class RequestNoteCreate(RetryableForm):
    """An internal note. It is never mailed."""

    text: Text = Field(min_length=2, max_length=1000)


class RequestAssignment(SeenForm):
    """A person, a team, both, or neither to clear the assignment."""

    assignee_user_id: uuid.UUID | None = None
    team: Line | None = Field(default=None, max_length=80)
    #: Assign to the caller, keep the current team, and start if new and permitted.
    take: bool = False


class FoundItemCreate(RetryableForm):
    """Do not write a name or a document number in the description."""

    category: PropertyCategory
    description: Text = Field(min_length=3, max_length=500)
    found_on: date
    place_found: Line = Field(min_length=2, max_length=200)
    airport: Line | None = Field(default=None, max_length=80)
    storage_place: Line = Field(min_length=1, max_length=120)


class FoundItemSeen(FormModel):
    """What the page showed of the fields that are changed."""

    description: Text | None = Field(default=None, max_length=500)
    place_found: Line | None = Field(default=None, max_length=200)
    storage_place: Line | None = Field(default=None, max_length=120)


class FoundItemUpdate(FormModel):
    """Only the fields sent are changed; none may be null."""

    #: When a field sent here is another one on the item now, nothing is changed (409).
    seen: FoundItemSeen | None = None

    # A factory keeps the default out of the contract: the generated client would
    # otherwise fill in an empty text, which the length rules refuse.
    description: Text = Field(default_factory=str, min_length=3, max_length=500)
    place_found: Line = Field(default_factory=str, min_length=2, max_length=200)
    storage_place: Line = Field(default_factory=str, min_length=1, max_length=120)


class FoundItemMatch(FormModel):
    request_id: str = Field(max_length=40)


class FoundItemUnmatch(FormModel):
    #: The request the person saw on the item; another match is then left alone.
    matched_request_id: str = Field(max_length=40)


class FoundItemHandOver(FormModel):
    #: The request the person saw on the item, null for none. When it is sent and the
    #: match is another one now, nothing is recorded.
    matched_request_id: str | None = Field(default=None, max_length=40)
    #: When opened from a request, the item must be matched to that request.
    origin_request_id: str | None = Field(default=None, pattern=r"^req_[0-9a-f]{16}$")
    handed_over_to: Line = Field(min_length=2, max_length=120)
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
    #: Null once removed, a retention period after the item left.
    description: str | None
    found_on: date
    place_found: str
    airport: str | None
    storage_place: str
    state: FoundItemState
    request_id: str | None
    handed_over_to: str | None
    identity_checked: bool
    disposal_note: str | None
    released_at: UtcDateTime | None
    created_at: UtcDateTime
    #: What the reader may do with the item now.
    steps: list[FoundItemStep]


class FoundItemPage(BaseModel):
    data: list[FoundItemPublic]
    count: int
    #: The reader may record an item.
    can_add: bool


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
    #: Who took the collected items, as staff wrote it down.
    collected_by: list[str]


class RequestPersonExport(BaseModel):
    requests: list[RequestPersonRecord]
    #: Assistance requests of this person that the reader may not see.
    assistance_left_out: int


class RequestPersonErased(BaseModel):
    requests: int
