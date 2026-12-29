import uuid
from datetime import date

from pydantic import EmailStr, Field

from src.models import BaseModel, UtcDateTime
from src.staff.models import EmploymentStatus, EmploymentType


class StaffCard(BaseModel):
    email_verified: bool = False
    account_approved: bool = True
    employment_ready: bool = False
    issued_at: UtcDateTime | None = None
    user_id: uuid.UUID
    number: str
    name: str
    department: str
    grade: str
    photo: str | None = None
    status: str


class StaffSetup(BaseModel):
    organisation_id: str | None = None
    account_active: bool = False
    staff_approval_ready: bool = False
    registration_pending: bool = False
    user_id: uuid.UUID
    email: str
    name: str
    number: str
    department_id: str
    grade_id: str
    mailbox_ready: bool
    email_verified: bool
    employment_ready: bool
    employee_number: str | None = None
    employment_type: EmploymentType | None = None
    start_date: date | None = None
    continuous_service_date: date | None = None
    probation_end_date: date | None = None
    probation_completed_date: date | None = None
    service_details_source: str | None = Field(default=None, max_length=500)
    supervisor_id: uuid.UUID | None = None
    status: str
    version: str | None = Field(
        default=None,
        description=(
            "Opaque version of the stored state this row shows. Send it back as "
            "expected_version; a save made on an older state is refused with 409."
        ),
    )


class OrganisationStaffRow(StaffSetup):
    employment_status: EmploymentStatus | None = None


class StaffRecord(OrganisationStaffRow):
    """One staff record for HR staff (#3790): the setup facts with names resolved.

    The names come from the person's own organisation, so the screen needs no
    second read for grades or the supervisor.
    """

    department_name: str | None = None
    grade_label: str | None = None
    supervisor_name: str | None = None
    end_date: date | None = None


class GradeInput(BaseModel):
    department_id: str = Field(min_length=1, max_length=100)
    code: str = Field(pattern=r"^[A-Z0-9_]+$", max_length=50)
    label: str = Field(min_length=1, max_length=150)
    rank: int = Field(ge=1, le=1000)
    establishment_band: str | None = Field(default=None, max_length=100)
    is_active: bool = True


class GradeSetup(GradeInput):
    id: str


class DepartmentSetup(BaseModel):
    id: str
    organisation_id: str
    code: str
    name: str


class StaffInput(BaseModel):
    organisation_id: str | None = None
    department_id: str
    grade_id: str
    employee_number: str | None = Field(default=None, min_length=1, max_length=50)
    employment_type: EmploymentType | None = None
    start_date: date | None = None
    continuous_service_date: date | None = None
    probation_end_date: date | None = None
    probation_completed_date: date | None = None
    service_details_source: str | None = Field(default=None, max_length=500)
    supervisor_id: uuid.UUID | None = None
    mailbox_ready: bool | None = None
    expected_version: str | None = Field(
        default=None,
        max_length=64,
        description=(
            "Optional: the version of the row the page showed. When the stored "
            "state has changed since, nothing is written and the answer is 409."
        ),
    )


class StaffAddInput(BaseModel):
    """Add staff: the whole onboarding in one action (#3237)."""

    email: EmailStr
    organisation_id: str | None = Field(
        default=None,
        description="Optional check: must match the department's organisation.",
    )
    expected_user_id: uuid.UUID | None = Field(
        default=None,
        description=(
            "Optional bind to a known person (a pending registration): the account "
            "found by email must have this id, else the request is refused with a "
            "409 before anything is written."
        ),
    )
    department_id: str
    grade_id: str
    role_ids: list[uuid.UUID] = Field(default_factory=list, max_length=10)
    first_name: str | None = Field(default=None, max_length=100)
    last_name: str | None = Field(default=None, max_length=100)
    expected_version: str | None = Field(
        default=None,
        max_length=64,
        description=(
            "Optional: the version of the person's row the page showed (a known "
            "person only). When it has changed since, the answer is 409."
        ),
    )


class StaffAddResult(BaseModel):
    user_id: uuid.UUID
    email: str
    account_created: bool
    approved: bool
    department_id: str
    grade_id: str
    roles_granted: list[str]
    roles_already_held: list[str]
    email_sent: bool
    message: str


class PolicyInput(BaseModel):
    allow_self_approval: bool = False
    require_distinct_approvers: bool = True


class PolicyPublic(PolicyInput):
    key: str


class ProductAccessInput(BaseModel):
    grade_ids: list[str] = Field(max_length=50)


class ProductAccessPublic(ProductAccessInput):
    kind: str


class ProductAccessCurrent(BaseModel):
    allowed_kinds: list[str]


class CataloguePreview(BaseModel):
    department_id: str
    missing_grade_ids: list[str]
    missing_policy_keys: list[str]
    missing_workflow_types: list[str]
    conflicts: list[str]


class CatalogueApply(BaseModel):
    department_id: str


class UnitSpec(BaseModel):
    id: str
    name: str
    parent_id: str | None
    source_slide: int


class PositionSpec(BaseModel):
    id: str
    unit_id: str
    reports_to_position_id: str | None = None
    additional_connection_id: str | None = None
    grade_code: str
    title: str
    authorised_posts: int | None = Field(ge=0)
    reported_vacancies: int | None = Field(ge=0)
    source_slide: int
    notes: str


class OrganisationCatalogue(BaseModel):
    version: str
    source: str
    source_date: str
    units: list[UnitSpec]
    positions: list[PositionSpec]
    notes: list[str]


class OrganisationPreview(BaseModel):
    catalogue: OrganisationCatalogue
    missing_departments: list[str] = Field(default_factory=list)
    missing_units: list[str] = Field(default_factory=list)
    missing_positions: list[str] = Field(default_factory=list)
    conflicts: list[str] = Field(default_factory=list)
    gms_staff_by_grade: dict[str, int] = Field(default_factory=dict)
    gms_differences: list[str] = Field(default_factory=list)
