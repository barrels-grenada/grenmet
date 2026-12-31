"""Request and response bodies of the case engine (ADR-0025 schema names)."""

import uuid
from datetime import UTC, date, datetime
from enum import Enum
from typing import Annotated

from pydantic import Field, PlainSerializer, field_validator

from src.models import BaseModel, TextInput, UtcDateTime

from .hazard_schemas import LinkedHazardPublic
from .models import (
    CaseActionStatus,
    CaseRiskBand,
    CaseRiskKind,
    CaseStatus,
    FactorCategory,
    InvestigationStatus,
)


def version_stamp(value: datetime) -> str:
    """Keep PostgreSQL microseconds on versions. UtcDateTime normally drops them."""
    if value.tzinfo is None:
        value = value.replace(tzinfo=UTC)
    return (
        value.astimezone(UTC).isoformat(timespec="microseconds").replace("+00:00", "Z")
    )


CaseTimestamp = Annotated[
    UtcDateTime, PlainSerializer(version_stamp, return_type=str, when_used="json")
]


class CaseVersion(TextInput):
    expected_updated_at: CaseTimestamp | None = Field(
        default=None,
        description="Echo the row's updated_at exactly. Omit for an unconditional write. Null expects no stored row.",
    )


class CaseSeen(TextInput):
    """What the person who decides had read of the case itself."""

    expected_case_updated_at: CaseTimestamp | None = Field(
        default=None,
        description="Echo the case's updated_at exactly, so that a correction of the case stops a decision about it. Omit for no check.",
    )


class CaseDecisionVersion(CaseSeen, CaseVersion):
    """The version of the row that is decided, and of its case."""


class CaseConflictPublic(BaseModel):
    """``updated_at`` comes with a stale ``expected_updated_at``, ``current_band`` with
    a stale ``expected_band``; other conflicts carry ``detail`` only."""

    detail: str
    updated_at: CaseTimestamp | None = None
    current_band: CaseRiskBand | None = None


class CaseAccess(BaseModel):
    permission_keys: list[str]


class CaseMemberPublic(BaseModel):
    user_id: uuid.UUID
    name: str | None
    can_open_issues: bool = Field(
        description="Whether this person may read this programme's cases now."
    )


class CaseMemberListPublic(BaseModel):
    data: list[CaseMemberPublic]
    count: int
    page: int
    size: int


# --- risk grid ----------------------------------------------------------------------


class CaseRiskLikelihood(TextInput):
    value: int = Field(ge=1, le=9)
    label: str = Field(min_length=1, max_length=60)


class CaseRiskSeverity(TextInput):
    code: str = Field(pattern=r"^[A-Z]$")
    label: str = Field(min_length=1, max_length=60)


class CaseRiskGridPublic(BaseModel):
    """``cells`` maps an index such as ``4B`` to its band. ``custom`` is false
    while the organisation uses the ICAO Doc 9859 example grid."""

    likelihoods: list[CaseRiskLikelihood]
    severities: list[CaseRiskSeverity]
    cells: dict[str, CaseRiskBand]
    custom: bool
    updated_at: CaseTimestamp | None = None


class CaseRiskGridUpdate(CaseVersion):
    likelihoods: list[CaseRiskLikelihood] = Field(min_length=2, max_length=7)
    severities: list[CaseRiskSeverity] = Field(min_length=2, max_length=7)
    cells: dict[str, CaseRiskBand]


# --- cases --------------------------------------------------------------------------


class CaseOrder(str, Enum):
    """``urgent``: late actions first, then the highest risk now (not rated comes
    before acceptable), then the oldest."""

    NEWEST = "newest"
    URGENT = "urgent"


class CaseRiskFilter(str, Enum):
    INTOLERABLE = "intolerable"
    TOLERABLE = "tolerable"
    ACCEPTABLE = "acceptable"
    NONE = "none"


class CaseWaitingKind(str, Enum):
    """What waits for a person: their own open action, their investigation sent back,
    or a decision they may take on somebody else's work."""

    OWN_ACTION = "own_action"
    RETURNED = "returned"
    APPROVE = "approve"
    ACCEPT = "accept"
    VERIFY = "verify"


class CaseWaitingItem(BaseModel):
    case_id: str
    reference: str
    title: str
    #: The three below are set for ``own_action`` and ``verify`` only.
    action_id: str | None
    action_title: str | None
    due_date: date | None


class CaseWaitingGroup(BaseModel):
    kind: CaseWaitingKind
    count: int
    items: list[CaseWaitingItem]


class CaseWorkPublic(BaseModel):
    """``waiting`` counts everything that waits for the caller. Each group that has
    something shows its first 20."""

    open_cases: int
    late_actions: int
    waiting: int
    waiting_groups: list[CaseWaitingGroup]


class CaseRecordRef(TextInput):
    """The record a case came from, for example ``incidents.incident``."""

    kind: str = Field(min_length=1, max_length=60, pattern=r"^[a-z_]+\.[a-z_]+$")
    id: str = Field(min_length=1, max_length=100)


class CaseSourcePublic(BaseModel):
    kind: str
    id: str
    title: str | None = None
    available: bool = False


class CaseCreate(TextInput):
    title: str = Field(min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=20000)
    location: str | None = Field(default=None, max_length=200)
    occurred_at: UtcDateTime | None = None
    source: CaseRecordRef | None = None


class CaseUpdate(CaseVersion):
    """Only the fields sent change."""

    title: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=20000)
    location: str | None = Field(default=None, max_length=200)
    occurred_at: UtcDateTime | None = None


LatestAssessmentId = Annotated[
    str | None,
    Field(
        max_length=100,
        description="The newest assessment of either kind the page showed; null expects none. 409 when there is another by now. Omit to skip the check.",
    ),
]


class CaseStatusChange(CaseVersion):
    """``no_risk`` closes a case in which no hazard was found; it needs ``reason``.
    Reopening a closed case (to ``assessing``) needs ``reason`` too."""

    status: CaseStatus
    no_risk: bool = False
    reason: str | None = Field(default=None, max_length=1000)
    expected_latest_id: LatestAssessmentId = None


class CaseCurrentRisk(BaseModel):
    """The newest assessment of either kind."""

    band: CaseRiskBand
    index: str


class CasePublic(BaseModel):
    current_risk: CaseCurrentRisk | None = None
    overdue_actions: int = 0
    next_due_date: date | None = None
    investigation_status: InvestigationStatus | None = None
    id: str
    programme: str
    reference: str
    title: str
    description: str | None
    location: str | None
    occurred_at: UtcDateTime | None
    status: CaseStatus
    source: CaseSourcePublic | None
    reported_by: uuid.UUID
    reported_by_name: str | None
    reopened_at: UtcDateTime | None = Field(
        default=None,
        description="When the case was last opened again. Closing needs a residual assessment made since.",
    )
    closed_at: UtcDateTime | None
    closed_by: uuid.UUID | None
    closed_no_risk: bool
    close_reason: str | None
    created_at: UtcDateTime
    updated_at: CaseTimestamp


class CasePage(BaseModel):
    data: list[CasePublic]
    count: int
    page: int
    size: int
    total_pages: int


class CaseRiskAssessmentCreate(CaseSeen):
    kind: CaseRiskKind
    likelihood: int = Field(ge=1, le=9)
    severity: str = Field(pattern=r"^[A-Z]$")
    rationale: str | None = Field(default=None, max_length=10000)
    expected_band: CaseRiskBand | None = Field(
        default=None,
        description="The band the page showed for this square. 409 when the grid gives another by now.",
    )
    expected_grid_updated_at: CaseTimestamp | None = Field(
        default=None,
        description="Echo the updated_at of the grid the page showed; null is the example grid. 409 when the grid changed since. Omit to skip the check.",
    )
    expected_latest_id: LatestAssessmentId = None


class CaseRiskAcceptance(CaseDecisionVersion):
    note: str = Field(min_length=1, max_length=1000)


class CaseRiskAssessmentPublic(BaseModel):
    """``index`` is the grid index, such as ``4B``. The labels and band are as
    they were when the assessment was made."""

    id: str
    kind: CaseRiskKind
    likelihood: int
    likelihood_label: str
    severity: str
    severity_label: str
    index: str
    band: CaseRiskBand
    rationale: str | None
    assessed_by: uuid.UUID
    assessed_by_name: str | None = None
    accepted_by: uuid.UUID | None
    accepted_by_name: str | None = None
    accepted_at: UtcDateTime | None
    acceptance_note: str | None
    updated_at: CaseTimestamp | None = None
    created_at: UtcDateTime


class CaseActionCreate(TextInput):
    title: str = Field(min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=10000)
    #: An active member of the organisation.
    owner_user_id: uuid.UUID
    due_date: date


class CaseActionUpdate(CaseVersion):
    """Only the fields sent change. The title, description, owner and due date change
    only while the action is open; a verified action takes no change at all."""

    title: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=10000)
    owner_user_id: uuid.UUID | None = None
    due_date: date | None = None
    progress_note: str | None = Field(default=None, max_length=2000)


class CaseActionStatusChange(CaseDecisionVersion):
    status: CaseActionStatus


class CaseOwnerCorrectionCreate(CaseDecisionVersion):
    """Somebody was made the owner of the action by mistake and did no work on it."""

    user_id: uuid.UUID
    reason: str = Field(min_length=1, max_length=1000)


class CaseOwnerCorrection(BaseModel):
    user_id: uuid.UUID
    name: str | None = None
    reason: str
    corrected_by: uuid.UUID
    corrected_by_name: str | None = None
    corrected_at: UtcDateTime


class CaseEarlierOwner(BaseModel):
    user_id: uuid.UUID
    name: str | None = None


class CaseActionPublic(BaseModel):
    id: str
    case_id: str
    title: str
    description: str | None
    owner_user_id: uuid.UUID
    owner_name: str | None
    due_date: date
    overdue: bool
    status: CaseActionStatus
    progress_note: str | None
    done_at: UtcDateTime | None
    done_by: uuid.UUID | None = None
    done_by_name: str | None = None
    verified_by: uuid.UUID | None
    verified_by_name: str | None = None
    verified_at: UtcDateTime | None
    can_verify: bool = Field(
        default=False, description="Whether the caller may verify it now."
    )
    correctable_owners: list[CaseEarlierOwner] = Field(
        default_factory=list,
        description="Earlier owners the caller may say of now that it was a mistake.",
    )
    owner_corrections: list[CaseOwnerCorrection] = Field(default_factory=list)
    created_at: UtcDateTime
    updated_at: CaseTimestamp


# --- investigation -----------------------------------------------------------------


class ContributingFactorCreate(TextInput):
    category: FactorCategory
    name: str = Field(min_length=1, max_length=120)


class ContributingFactorUpdate(CaseVersion):
    """Only the fields sent change. A retired factor (``is_active`` false) stays on
    the investigations that chose it but cannot be chosen again."""

    category: FactorCategory | None = None
    name: str | None = Field(default=None, min_length=1, max_length=120)
    is_active: bool | None = None


class ContributingFactorPublic(BaseModel):
    """A factor on the programme's list. Before anything is written, the list shows
    the starting suggestions: they have no ``id``, cannot be chosen, and carry
    ``is_default_suggestion`` true. Writing any factor or investigation stores them."""

    id: str | None
    category: FactorCategory
    name: str
    is_active: bool
    is_default_suggestion: bool = False
    updated_at: CaseTimestamp | None


class WhyStep(TextInput):
    """One step of the "5 whys". ``answer`` may be empty while the investigation
    is a draft; submitting needs every step answered."""

    question: str = Field(min_length=1, max_length=500)
    answer: str = Field(default="", max_length=2000)

    @field_validator("question")
    @classmethod
    def _question_has_text(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("A why needs a question")
        return cleaned

    @field_validator("answer")
    @classmethod
    def _strip_answer(cls, value: str) -> str:
        return value.strip()


class InvestigationFactorPublic(BaseModel):
    """A factor chosen for an investigation. For an approved or not-needed one, name
    and category are as they were at approval; ``is_active`` is current."""

    id: str
    category: FactorCategory
    name: str
    is_active: bool


class InvestigationUpdate(CaseVersion):
    """Only the fields sent change. ``why_steps`` and ``contributing_factor_ids``
    replace the whole list when sent. Only a draft changes."""

    what_happened: str | None = Field(default=None, max_length=10000)
    unsafe_acts: str | None = Field(default=None, max_length=10000)
    unsafe_conditions: str | None = Field(default=None, max_length=10000)
    why_steps: list[WhyStep] | None = Field(default=None, max_length=5)
    root_cause: str | None = Field(default=None, max_length=10000)
    contributing_factor_ids: list[str] | None = Field(default=None, max_length=50)


class InvestigationReturn(CaseDecisionVersion):
    """Why an investigation goes back to draft. Kept on the record."""

    reason: str = Field(min_length=1, max_length=1000)


class InvestigationWaiver(CaseDecisionVersion):
    """Why no investigation is needed. Only for a case that needs none: never for
    an investigation with written content, or one the caller created, edited or
    submitted."""

    reason: str = Field(min_length=1, max_length=1000)


class InvestigationPublic(BaseModel):
    id: str
    case_id: str
    status: InvestigationStatus
    what_happened: str | None
    unsafe_acts: str | None
    unsafe_conditions: str | None
    why_steps: list[WhyStep]
    root_cause: str | None
    contributing_factors: list[InvestigationFactorPublic]
    no_investigation_reason: str | None
    return_reason: str | None
    returned_by: uuid.UUID | None
    returned_by_name: str | None = None
    returned_at: UtcDateTime | None
    submitted_by: uuid.UUID | None
    submitted_by_name: str | None = None
    submitted_at: UtcDateTime | None
    decided_by: uuid.UUID | None
    decided_by_name: str | None = None
    decided_at: UtcDateTime | None
    can_decide: bool = Field(
        default=False, description="Whether the caller may approve or return it now."
    )
    created_at: UtcDateTime
    updated_at: CaseTimestamp


class CaseDetail(CasePublic):
    """Assessments oldest first; actions by due date. ``investigation`` is null until
    the investigation is first written."""

    risk_assessments: list[CaseRiskAssessmentPublic]
    actions: list[CaseActionPublic]
    investigation: InvestigationPublic | None = None
    #: The hazards linked to this case; null when the reader may not read hazards.
    hazards: list[LinkedHazardPublic] | None = None
