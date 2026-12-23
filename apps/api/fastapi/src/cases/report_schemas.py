"""Request and response bodies of reports without sign-in (ADR-0069 decisions 3 and 9)."""

from pydantic import Field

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
