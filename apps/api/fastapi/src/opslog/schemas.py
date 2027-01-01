"""Request and response bodies of the operations log (ADR-0025 schema names)."""

import uuid
from datetime import UTC, date, datetime
from typing import Annotated

from pydantic import Field, PlainSerializer

from src.models import BaseModel, UtcDateTime

from .models import MAX_EDIT_WINDOW_MINUTES, OpsLogEditRule, OpsLogEntrySource


def version_stamp(value: datetime) -> str:
    """With microseconds, which ``UtcDateTime`` drops: two changes in one second
    are two versions. The same form as in ``cases``."""
    if value.tzinfo is None:
        value = value.replace(tzinfo=UTC)
    return (
        value.astimezone(UTC).isoformat(timespec="microseconds").replace("+00:00", "Z")
    )


OpsLogVersion = Annotated[
    UtcDateTime, PlainSerializer(version_stamp, return_type=str, when_used="json")
]


class OpsLogCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    description: str | None = Field(default=None, max_length=500)
    edit_rule: OpsLogEditRule = OpsLogEditRule.OPEN
    edit_window_minutes: int | None = Field(
        default=None, ge=1, le=MAX_EDIT_WINDOW_MINUTES
    )
    only_if_no_open_log: bool = Field(
        default=False,
        description="Refuse creation if the organisation already has an open log.",
    )
    automatic_entries: bool = True
    airport: str | None = Field(
        default=None,
        pattern=r"^[A-Z]{4}$",
        description="ICAO location indicator of the airport the log is about.",
    )


class OpsLogUpdate(BaseModel):
    """Only the fields sent change. ``archived: true`` hides the log from writers."""

    name: str | None = Field(default=None, min_length=1, max_length=80)
    description: str | None = Field(default=None, max_length=500)
    edit_rule: OpsLogEditRule | None = None
    edit_window_minutes: int | None = Field(
        default=None, ge=1, le=MAX_EDIT_WINDOW_MINUTES
    )
    automatic_entries: bool | None = None
    airport: str | None = Field(
        default=None,
        pattern=r"^[A-Z]{4}$",
        description="ICAO location indicator; null clears it.",
    )
    archived: bool | None = None


class OpsLogPublic(BaseModel):
    id: str
    name: str
    description: str | None
    edit_rule: OpsLogEditRule
    edit_window_minutes: int | None
    automatic_entries: bool
    airport: str | None = None
    archived_at: UtcDateTime | None
    created_at: UtcDateTime
    updated_at: UtcDateTime


class OpsLogList(BaseModel):
    data: list[OpsLogPublic]
    #: Whether the reader may change the logs (``opslog.settings.manage``).
    can_manage: bool = False


class OpsLogCategoryCreate(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    parent_id: str | None = Field(default=None, max_length=100)


class OpsLogCategoryUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    archived: bool | None = None


class OpsLogCategoryPublic(BaseModel):
    id: str
    log_id: str
    parent_id: str | None
    name: str
    depth: int
    archived_at: UtcDateTime | None
    created_at: UtcDateTime


class OpsLogCategoryList(BaseModel):
    data: list[OpsLogCategoryPublic]
    following: list[str] = Field(
        description="Ids of the listed categories that you follow directly."
    )


class OpsLogEntryCreate(BaseModel):
    text: str = Field(min_length=1, max_length=5000)
    #: When it happened; now when left out. Naive values are read as UTC.
    occurred_at: UtcDateTime | None = None
    category_id: str | None = Field(default=None, max_length=100)
    location: str | None = Field(default=None, max_length=200)
    private: bool = False


class OpsLogEntryUpdate(BaseModel):
    """Only the fields sent change. The earlier values stay in the history."""

    text: str | None = Field(default=None, min_length=1, max_length=5000)
    occurred_at: UtcDateTime | None = None
    category_id: str | None = Field(default=None, max_length=100)
    location: str | None = Field(default=None, max_length=200)


class OpsLogRecordRef(BaseModel):
    """The record another module posted an entry about (ADR-0067).

    ``title`` is filled only when the viewer may see that record; otherwise
    ``available`` is false and the screen shows "record not available"."""

    kind: str
    id: str
    title: str | None = None
    available: bool = False


class OpsLogEntryPublic(BaseModel):
    id: str
    log_id: str
    category_id: str | None
    occurred_at: UtcDateTime
    author_id: uuid.UUID | None
    author_name: str | None
    text: str
    location: str | None
    private: bool
    source: OpsLogEntrySource
    record: OpsLogRecordRef | None
    comment_count: int
    edited_at: UtcDateTime | None
    created_at: UtcDateTime
    #: When it was marked as an open item; null if it never was.
    follow_up_at: UtcDateTime | None = None
    #: When the open item was closed; null while it is open.
    follow_up_closed_at: UtcDateTime | None = None
    #: Send it back as ``expected_updated_at`` with a change of the open item.
    updated_at: OpsLogVersion


class OpsLogEntryPage(BaseModel):
    """Newest first. Pass ``next_cursor`` back as ``cursor`` for the next page."""

    data: list[OpsLogEntryPublic]
    limit: int
    next_cursor: str | None


class OpsLogCommentCreate(BaseModel):
    text: str = Field(min_length=1, max_length=2000)


class OpsLogCommentPublic(BaseModel):
    id: str
    entry_id: str
    author_id: uuid.UUID
    author_name: str | None
    text: str
    created_at: UtcDateTime


class OpsLogAttachmentCreate(BaseModel):
    """A finished ``opslog-photo`` upload (``POST /storage/uploads``)."""

    file_id: uuid.UUID
    caption: str | None = Field(default=None, max_length=200)


class OpsLogAttachmentPublic(BaseModel):
    """Read the photo with ``GET /storage/files/{file_id}``."""

    id: str
    file_id: uuid.UUID
    caption: str | None
    added_by: uuid.UUID
    created_at: UtcDateTime


class OpsLogEntryDetail(OpsLogEntryPublic):
    comments: list[OpsLogCommentPublic]
    attachments: list[OpsLogAttachmentPublic] = []


class OpsLogSummarySubscription(BaseModel):
    """Whether you get this log's daily summary (bell and email)."""

    subscribed: bool


class OpsLogCategoryFollow(BaseModel):
    """Whether you follow this category directly."""

    following: bool


class OpsLogFollowUpUpdate(BaseModel):
    """``open: true`` carries the entry to every following handover until it is
    closed with ``open: false``."""

    open: bool
    expected_updated_at: OpsLogVersion | None = Field(
        default=None,
        description=(
            "Echo the updated_at you read exactly; 409 with the current one when it "
            "was changed since. Omit for an unconditional write."
        ),
    )


class OpsLogActionConflict(BaseModel):
    """``updated_at`` comes with a stale ``expected_updated_at`` only."""

    detail: str
    updated_at: OpsLogVersion | None = None


class OpsLogHandoverCreate(BaseModel):
    """The shift being handed over, as the person handing over states it."""

    period_from: UtcDateTime
    period_to: UtcDateTime
    note: str | None = Field(default=None, max_length=2000)


class OpsLogHandoverUpdateLine(BaseModel):
    """A comment on an item's entry, as it stood when the handover was made."""

    text: str
    author_name: str | None
    created_at: UtcDateTime


class OpsLogHandoverItem(BaseModel):
    entry_id: str
    occurred_at: UtcDateTime
    text: str
    author_name: str | None
    #: Written by the system, not a person. A person with no name to show also
    #: has no ``author_name``.
    automatic: bool
    category: str | None
    location: str | None
    private: bool
    marked_at: UtcDateTime
    closed_at: UtcDateTime | None
    closed_by_name: str | None
    #: The latest updates only; ``updates_omitted`` says how many are older.
    updates: list[OpsLogHandoverUpdateLine]
    updates_omitted: int
    #: The entry was corrected after the handover was made.
    edited_since: bool
    #: Who does it and by which Grenada day, when the action list says so (#1873).
    owner_name: str | None = None
    #: A department or company that does it.
    team: str | None = None
    due_on: date | None = None
    #: Still open and past its last day when the handover was made.
    late: bool = False
    started: bool = False
    #: Set when it was dropped instead of done.
    dropped_reason: str | None = None


class OpsLogHandoverSummary(BaseModel):
    id: str
    log_id: str
    log_name: str
    period_from: UtcDateTime
    period_to: UtcDateTime
    note: str | None
    created_by_name: str | None
    #: Whether you made it; someone else has to acknowledge it.
    created_by_me: bool
    created_at: UtcDateTime
    acknowledged_by_name: str | None
    acknowledged_at: UtcDateTime | None
    #: Set when the maker took it back; it can no longer be acknowledged.
    withdrawn_at: UtcDateTime | None
    #: Where the shift before this one ended; differs from ``period_from`` when
    #: there is a gap or an overlap.
    previous_period_to: UtcDateTime | None
    open_count: int
    closed_count: int
    #: Private items on it. Always 0 without ``opslog.entries.private``.
    private_item_count: int
    #: Private items the person who acknowledged could not see. Always 0
    #: without ``opslog.entries.private``.
    acknowledger_missed_private: int


class OpsLogHandoverList(BaseModel):
    """Newest first."""

    data: list[OpsLogHandoverSummary]
    limit: int
    skip: int
    has_more: bool
    #: Where the next shift starts: the latest end of any handover that stands.
    next_period_from: UtcDateTime | None


class OpsLogHandoverPublic(OpsLogHandoverSummary):
    open_items: list[OpsLogHandoverItem]
    closed_items: list[OpsLogHandoverItem]
    #: Items over the cap, not listed here.
    open_omitted: int
    closed_omitted: int
    #: Items opened or reopened after it was made. Always 0 once acknowledged.
    open_items_since: int
