"""Request and response bodies of reports without sign-in (ADR-0069 decisions 3 and 9)."""

from pydantic import Field, field_validator

from src.models import BaseModel, UtcDateTime

# --- settings and places (staff) ----------------------------------------------------


class ReportSettingsPublic(BaseModel):
    """Both are off until the organisation turns them on."""

    allow_public: bool
    allow_anonymous: bool
    updated_at: UtcDateTime | None


class ReportSettingsUpdate(BaseModel):
    #: May people report through a place's address without signing in at all.
    allow_public: bool
    #: May they stay anonymous. When not, a name and a contact are required.
    allow_anonymous: bool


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

    @field_validator("where", "when", "name", "contact", mode="before")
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
    photo: bytes | None = None
    turnstile_token: str | None = None


class PublicReportPlaceInfo(BaseModel):
    """What the form needs and nothing else."""

    organisation_name: str
    place_name: str
    #: True when the organisation does not allow anonymous reports: name and contact
    #: are then required.
    name_required: bool
    #: Whether a photo is taken.
    photo_accepted: bool


class PublicReportAccepted(BaseModel):
    """The only answer to a report: no id, no number."""

    received: bool
