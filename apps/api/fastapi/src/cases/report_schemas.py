"""Request and response bodies of reports without sign-in (ADR-0069 decisions 3 and 9)."""

import uuid
from enum import StrEnum
from typing import Any

from pydantic import Field, field_validator

from src.models import BaseModel, TextInput, UtcDateTime

#: The largest photo a report may carry: the storage limit of its purpose (a test holds
#: the two together).
MAX_PHOTO_BYTES = 10 * 1024 * 1024

# --- settings and places (staff) ----------------------------------------------------


class ReportSettingsPublic(BaseModel):
    """Both are off until the organisation turns them on."""

    allow_public: bool
    allow_anonymous: bool
    #: Months after sorting that a report's name and contact are kept (12 until
    #: the organisation sets it); counted from its arrival while nobody has sorted it.
    contact_kept_months: int
    updated_at: UtcDateTime | None


class ReportSettingsUpdate(TextInput):
    #: May people report through a place's address without signing in at all.
    allow_public: bool
    #: May they stay anonymous. When not, a name and a contact are required.
    allow_anonymous: bool
    #: Not sent: unchanged (12 for a new row). 1 to 60 months after a report is sorted,
    #: or after it arrived while nobody has sorted it.
    contact_kept_months: int | None = Field(default=None, ge=1, le=60)


class ReportPlaceCreate(TextInput):
    name: str = Field(min_length=1, max_length=120)


class ReportPlaceUpdate(TextInput):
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
    #: Required: one per opening of the form (a repeat of it saves once).
    submission_id: uuid.UUID
    #: The number the form showed; the report keeps the smaller of it and the setting.
    contact_kept_months: int | None = Field(default=None, ge=1, le=60)

    @field_validator("where", "when", "name", "contact", mode="before")
    @classmethod
    def _empty_is_none(cls, value: object) -> object:
        if isinstance(value, str) and not value.strip():
            return None
        return value

    @field_validator("contact_kept_months", mode="before")
    @classmethod
    def _empty_months_is_none(cls, value: object) -> object:
        if isinstance(value, str) and not value.strip():
            return None
        return value

    @field_validator("anonymous", mode="before")
    @classmethod
    def _empty_is_false(cls, value: object) -> object:
        if isinstance(value, str) and not value.strip():
            return False
        return value


def _photo_schema(schema: dict[str, Any]) -> None:
    """The file part as FastAPI shows an ``UploadFile``: an octet-stream string, here
    bounded and optional. The bound is the photo limit (10 MiB)."""
    schema.pop("type", None)
    schema.pop("maxLength", None)
    schema["anyOf"] = [
        {
            "type": "string",
            "contentMediaType": "application/octet-stream",
            "maxLength": MAX_PHOTO_BYTES,
        },
        {"type": "null"},
    ]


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
    #: One picture, sent as a file part. Shown as a bounded octet-stream string (OpenAPI
    #: 3.1), as FastAPI shows an ``UploadFile``, so the generated client takes a ``Blob``;
    #: ``format: binary`` could not carry a size. The bound is the photo limit,
    #: ``report_public.MAX_PHOTO_BYTES``; a longer body is refused (413) before it is
    #: read. Nothing validates the form through this model.
    photo: str | None = Field(default=None, json_schema_extra=_photo_schema)
    turnstile_token: str | None = Field(default=None, max_length=4096)
    #: One per opening of the form: a repeat of the same form is answered the same and
    #: saved once; the same id with another content is a 409.
    submission_id: uuid.UUID
    #: The number the form showed (``contact_kept_months`` of the form page). The report
    #: keeps the smaller of it and the organisation's setting; without it, the setting.
    contact_kept_months: int | None = Field(default=None, ge=1, le=60)


class PublicReportPlaceInfo(BaseModel):
    """What the form needs and nothing else."""

    organisation_name: str
    place_name: str
    #: True when the organisation does not allow anonymous reports: name and contact
    #: are then required.
    name_required: bool
    #: Whether a photo is taken.
    photo_accepted: bool
    #: Months a name and contact are kept after the report is sorted, or after it was
    #: sent if nobody has sorted it by then. The words and photo stay until staff remove
    #: them. The page says all three.
    contact_kept_months: int


class PublicReportAccepted(BaseModel):
    """The only answer to a report: no id, no number."""

    received: bool


# --- sorting (staff) ----------------------------------------------------------------


class ReportOutcome(StrEnum):
    CASE = "case"
    INCIDENT = "incident"
    CLOSE = "close"


class ReportSort(TextInput):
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
    #: When the name and contact were removed; null before.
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


class ReportErase(TextInput):
    """Remove the whole content of one report (words, place detail, name, contact,
    photo). The reason is kept in the trail; the content is not."""

    reason: str = Field(min_length=1, max_length=1000)


class ReportErased(BaseModel):
    """What removal did, and nothing of the report: the key to delete is not the key to
    read. ``case_text_removed`` is null without a case, true when nothing of the report
    is left in the case, false when the case's text is no longer what sorting wrote: it
    stays, so look at it."""

    id: str
    words_removed_at: UtcDateTime
    status: str
    case_id: str | None
    case_reference: str | None
    case_text_removed: bool | None


class ReportContact(BaseModel):
    """What the person left. Reading it is recorded."""

    name: str | None
    contact: str | None
