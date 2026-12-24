"""Request and response bodies of the hazard register (ADR-0069 decision 7)."""

import uuid
from datetime import date
from enum import Enum

from pydantic import Field

from src.models import BaseModel, TextInput, UtcDateTime

from .hazard_models import ControlStatus, HazardAssessmentKind, HazardStatus
from .models import CaseRiskBand, CaseStatus

# --- classes ------------------------------------------------------------------------


class HazardClassCreate(TextInput):
    name: str = Field(min_length=1, max_length=120)


class HazardClassUpdate(TextInput):
    """Only the fields sent change. A retired class (``is_active`` false) stays on the
    hazards that use it but cannot be chosen again."""

    name: str | None = Field(default=None, min_length=1, max_length=120)
    is_active: bool | None = None


class HazardClassPublic(BaseModel):
    """A class on the programme's list. Before anything is written the list shows the
    starting suggestions: they have no ``id``, cannot be chosen, and carry
    ``is_default_suggestion`` true. Writing a class or a hazard stores them."""

    id: str | None
    name: str
    is_active: bool
    is_default_suggestion: bool = False
    updated_at: UtcDateTime | None


# --- risk ---------------------------------------------------------------------------


class HazardRiskInput(TextInput):
    """A likelihood and a severity on the organisation's present grid."""

    likelihood: int = Field(ge=1, le=9)
    severity: str = Field(pattern=r"^[A-Z]$")


class HazardAssessmentPublic(BaseModel):
    """``index`` is the grid index, such as ``4B``. Labels and band are as they were
    when the assessment was made; an assessment is never changed or deleted."""

    id: str
    kind: HazardAssessmentKind
    likelihood: int
    likelihood_label: str
    severity: str
    severity_label: str
    index: str
    band: CaseRiskBand
    remark: str | None
    copied_forward: bool
    assessed_by: uuid.UUID
    assessed_by_name: str | None
    created_at: UtcDateTime


# --- hazards ------------------------------------------------------------------------


class HazardCreate(TextInput):
    title: str = Field(min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=10000)
    class_id: str | None = Field(default=None, max_length=100)
    place: str | None = Field(default=None, max_length=200)
    #: The task during which the hazard shows itself, and the equipment involved.
    activity: str | None = Field(default=None, max_length=200)
    equipment: str | None = Field(default=None, max_length=200)
    #: What the person who entered it would do about it.
    suggested_remedy: str | None = Field(default=None, max_length=5000)
    #: The responsible person, an active member of the organisation.
    owner_user_id: uuid.UUID
    #: The first review is due on this date; it may not be in the past.
    review_date: date
    #: A first assessment, if the hazard is already assessed.
    risk: HazardRiskInput | None = None
    risk_remark: str | None = Field(default=None, max_length=10000)


class HazardUpdate(TextInput):
    """Only the fields sent change. A retired hazard is locked until it is reopened."""

    title: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=10000)
    class_id: str | None = Field(default=None, max_length=100)
    place: str | None = Field(default=None, max_length=200)
    activity: str | None = Field(default=None, max_length=200)
    equipment: str | None = Field(default=None, max_length=200)
    suggested_remedy: str | None = Field(default=None, max_length=5000)
    owner_user_id: uuid.UUID | None = None
    review_date: date | None = None


class HazardStatusReason(TextInput):
    """Why a hazard is retired or reopened. Kept on the record and in its history."""

    reason: str = Field(min_length=1, max_length=1000)


class HazardReviewCreate(TextInput):
    """A review. Without ``risk`` it copies the latest assessment forward (rated again on
    the present grid); with ``risk`` it takes the new values."""

    risk: HazardRiskInput | None = None
    remark: str | None = Field(default=None, max_length=10000)
    next_review_date: date


class HazardPublic(BaseModel):
    id: str
    programme: str
    reference: str
    title: str
    description: str | None
    class_id: str | None
    class_name: str | None
    place: str | None
    activity: str | None
    equipment: str | None
    suggested_remedy: str | None
    owner_user_id: uuid.UUID
    owner_name: str | None
    review_date: date
    review_overdue: bool
    status: HazardStatus
    status_reason: str | None
    latest_band: CaseRiskBand | None
    latest_index: str | None
    created_at: UtcDateTime
    updated_at: UtcDateTime


class HazardPage(BaseModel):
    data: list[HazardPublic]
    count: int
    page: int
    size: int
    total_pages: int


# --- controls -----------------------------------------------------------------------
# (used from the controls routes)


class HazardControlCheckPublic(BaseModel):
    id: str
    checked_by: uuid.UUID
    checked_by_name: str | None
    checked_at: UtcDateTime
    effective: bool
    remark: str | None
    next_check_date: date | None


class HazardControlPublic(BaseModel):
    """``last_check_effective`` is null until the first check. A control found not
    effective stays marked so until the next check."""

    id: str
    hazard_id: str
    description: str
    owner_user_id: uuid.UUID
    owner_name: str | None
    next_check_date: date
    taken_on: date | None
    taken_by: str | None
    check_overdue: bool
    status: ControlStatus
    end_reason: str | None
    ended_at: UtcDateTime | None
    last_check_effective: bool | None
    last_checked_at: UtcDateTime | None
    created_at: UtcDateTime
    updated_at: UtcDateTime


class HazardControlCreate(TextInput):
    description: str = Field(min_length=1, max_length=2000)
    owner_user_id: uuid.UUID
    next_check_date: date
    #: "Action taken": the day (not in the future) and who did it, as free text. Both
    #: or neither.
    taken_on: date | None = None
    taken_by: str | None = Field(default=None, max_length=120)


class HazardControlUpdate(TextInput):
    """Only the fields sent change. An ended control is locked. ``taken_on`` and
    ``taken_by`` are both set or both null after the change."""

    description: str | None = Field(default=None, min_length=1, max_length=2000)
    owner_user_id: uuid.UUID | None = None
    next_check_date: date | None = None
    taken_on: date | None = None
    taken_by: str | None = Field(default=None, max_length=120)


class HazardControlEnd(TextInput):
    reason: str = Field(min_length=1, max_length=1000)


class HazardControlCheckCreate(TextInput):
    effective: bool
    remark: str | None = Field(default=None, max_length=2000)
    next_check_date: date


class HazardControlCheckDone(HazardControlPublic):
    """The control after the check, with the check that was recorded."""

    check: HazardControlCheckPublic


class LinkedCasePublic(BaseModel):
    id: str
    reference: str
    title: str
    status: CaseStatus


class LinkedHazardPublic(BaseModel):
    id: str
    reference: str
    title: str
    status: HazardStatus


class HazardDetail(HazardPublic):
    """Assessments oldest first; controls in use first."""

    assessments: list[HazardAssessmentPublic]
    controls: list[HazardControlPublic]
    #: The cases linked to this hazard; null when the reader may not read cases.
    cases: list[LinkedCasePublic] | None = None


# --- links and overdue --------------------------------------------------------------


class HazardCaseLinkCreate(TextInput):
    case_id: str = Field(min_length=1, max_length=100)


class OverdueKind(str, Enum):
    REVIEW = "review"
    CHECK = "check"


class OverdueItemPublic(BaseModel):
    """A review or a control check whose date has passed."""

    kind: OverdueKind
    due_date: date
    days_overdue: int
    hazard_id: str
    hazard_reference: str
    hazard_title: str
    control_id: str | None
    control_description: str | None
    owner_user_id: uuid.UUID
    owner_name: str | None


class OverduePage(BaseModel):
    data: list[OverdueItemPublic]
    count: int
    page: int
    size: int
    total_pages: int
