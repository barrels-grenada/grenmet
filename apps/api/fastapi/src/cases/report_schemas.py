"""Request and response bodies of reports without sign-in (ADR-0069 decisions 3 and 9)."""

import uuid
from enum import StrEnum

from pydantic import Field, field_validator

from src.models import BaseModel, UtcDateTime

# --- settings and places (staff) ----------------------------------------------------


class ReportSettingsPublic(BaseModel):
    """Both are off until the organisation turns them on."""

    allow_public: bool
    allow_anonymous: bool
    #: Months after sorting that a report's name, contact and photo are kept (12 until
    #: the organisation sets it).
    contact_kept_months: int
    updated_at: UtcDateTime | None


class ReportSettingsUpdate(BaseModel):
    #: May people report through a place's address without signing in at all.
    allow_public: bool
    #: May they stay anonymous. When not, a name and a contact are required.
    allow_anonymous: bool
    #: Not sent: unchanged (12 for a new row). 1 to 60 months after a report is sorted.
    contact_kept_months: int | None = Field(default=None, ge=1, le=60)


class ReportPlaceCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)


class ReportPlaceUpdate(BaseModel):
    """Only the fields sent change. A place that is switched off answers like one that
    does not exist."""

    name: str | None = Field(default=None, min_length=1, max_length=120)
    is_active: bool | None = None


class ReportPlacePublic(BaseModel):
    """``code`` is a secret in the address and the printed label: share it only through
    them."""

    id: str
    name: str
    code: str
    is_active: bool
    created_at: UtcDateTime
    updated_at: UtcDateTime


# --- the public form ----------------------------------------------------------------


class PublicReportInput(BaseModel):
    """The text fields of the form, as they arrive (strings), before the text rules in
    ``report_public.parse`` are applied. Not part of the API contract: the form is
    multipart (see the route's request body)."""

    words: str = Field(max_length=20000)
    where: str | None = Field(default=None, max_length=2000)
    when: UtcDateTime | None = None
    anonymous: bool = False
    name: str | None = Field(default=None, max_length=2000)
    contact: str | None = Field(default=None, max_length=2000)
    submission_id: uuid.UUID | None = None

    @field_validator("where", "when", "name", "contact", "submission_id", mode="before")
    @classmethod
    def _empty_is_none(cls, value: object) -> object:
        if isinstance(value, str) and not value.strip():
            return None
        return value

    @field_validator("anonymous", mode="before")
    @classmethod
    def _empty_is_false(cls, value: object) -> object:
        if isinstance(value, str) and not value.strip():
            return False
        return value


class PublicReportForm(BaseModel):
    """The multipart form as the contract shows it. The route reads the form itself, so
    that the size is checked before any of it is read; ``src/main.py`` registers this
    as a named component."""

    words: str = Field(max_length=5000)
    where: str | None = Field(default=None, max_length=200)
    when: UtcDateTime | None = None
    anonymous: bool = False
    name: str | None = Field(default=None, max_length=120)
    contact: str | None = Field(default=None, max_length=200)
    #: One picture, sent as a file part. Shown as a bounded media-typed string (OpenAPI
    #: 3.1) and not as ``format: binary``, which cannot carry a size: the bound is the
    #: photo limit, ``report_public.MAX_PHOTO_BYTES``; a longer body is refused (413)
    #: before it is read. Nothing validates the form through this model.
    photo: str | None = Field(
        default=None,
        max_length=8_000_000,
        json_schema_extra={"contentMediaType": "image/*"},
    )
    turnstile_token: str | None = Field(default=None, max_length=4096)
    #: One per opening of the form: a repeat of the same value is answered the same and
    #: saved once.
    submission_id: uuid.UUID | None = None


class PublicReportPlaceInfo(BaseModel):
    """What the form needs and nothing else."""

    organisation_name: str
    place_name: str
    #: True when the organisation does not allow anonymous reports: name and contact
    #: are then required.
    name_required: bool
    #: Whether a photo is taken.
    photo_accepted: bool
    #: Months after sorting that a name, contact and photo are kept.
    contact_kept_months: int


class PublicReportAccepted(BaseModel):
    """The only answer to a report: no id, no number."""

    received: bool


# --- sorting (staff) ----------------------------------------------------------------


class ReportOutcome(StrEnum):
    CASE = "case"
    INCIDENT = "incident"
    CLOSE = "close"


class ReportSort(BaseModel):
    """Sort one report. ``case`` needs ``title``; ``incident`` needs ``incident_id``
    (an incident the sorter may see); ``close`` needs ``reason``."""

    outcome: ReportOutcome
    title: str | None = Field(default=None, max_length=200)
    incident_id: str | None = Field(default=None, max_length=100)
    reason: str | None = Field(default=None, max_length=1000)


class PublicReportEntry(BaseModel):
    """A report as staff read it. The name and contact are never part of it: see
    ``ReportContact``."""

    id: str
    status: str
    #: Null once the content was removed (``words_removed_at`` says when).
    words: str | None
    words_removed_at: UtcDateTime | None
    where: str | None
    occurred_at: UtcDateTime | None
    received_at: UtcDateTime
    place_id: str
    place_name: str
    has_contact: bool
    #: When the name, contact and photo were removed after the period; null before.
    contact_removed_at: UtcDateTime | None
    photo_file_id: str | None
    case_id: str | None
    case_reference: str | None
    incident_id: str | None
    close_reason: str | None
    sorted_at: UtcDateTime | None


class ReportPage(BaseModel):
    data: list[PublicReportEntry]
    count: int
    page: int
    size: int
    total_pages: int


class ReportErase(BaseModel):
    """Remove the whole content of one report (words, place detail, name, contact,
    photo). The reason is kept in the trail; the content is not."""

    reason: str = Field(min_length=1, max_length=1000)


class ReportErased(BaseModel):
    """The report after removal; ``case_id`` names a case already made from it, whose
    own text is not touched."""

    report: PublicReportEntry
    case_id: str | None
    case_reference: str | None


class ReportContact(BaseModel):
    """What the person left. Reading it is recorded."""

    name: str | None
    contact: str | None
