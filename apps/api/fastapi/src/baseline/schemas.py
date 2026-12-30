import uuid
from datetime import date
from enum import Enum
from typing import Annotated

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
    organisation_wide_role_ids: list[uuid.UUID] = Field(
        default_factory=list,
        max_length=10,
        description=(
            "Those of `role_ids` that the page showed with `wider_than_department` for "
            "this job. Superuser only, and refused with a 409 when the job does not "
            "suggest them that way. Left out, such a role works in the department."
        ),
    )
    suggestions_revision: str | None = Field(default=None, max_length=64)
    suggested_role_ids: list[uuid.UUID] | None = Field(default=None, max_length=10)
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


class RoleReach(str, Enum):
    """How far a role works once it is given with a job."""

    OWN = "own"
    DEPARTMENT = "department"
    ORGANISATION = "organisation"


class JobRole(BaseModel):
    """A staff role as a job's list or a person's plan shows it."""

    role_id: uuid.UUID
    name: str
    description: str | None = None
    reach: RoleReach = Field(
        description=(
            "Where the role works when it is given with a job. `organisation` means that "
            "it cannot be limited to a department. No role can be limited to one airport "
            "or other place yet."
        )
    )
    wider_than_department: bool = Field(
        default=False,
        description="Works in the whole organisation although it could be limited to a department. Always shown with `ask_first`.",
    )
    high_risk: bool = Field(
        description="Holds a permission that the catalogue marks elevated or privileged."
    )
    high_risk_permissions: list[str] = Field(
        default_factory=list, description="What those permissions allow, in words."
    )
    ask_first: bool = Field(
        description="Show apart and never tick in advance, unless the role takes the place of a wider one in `remove`. Always true for a high-risk role."
    )
    from_job: str | None = Field(
        default=None,
        description="The job this role comes from when the list includes another job's.",
    )
    covered_by: list[str] = Field(
        default_factory=list,
        description="Roles of the same list that already allow all of this. With one of them this role adds nothing.",
    )
    ends_at: UtcDateTime | None = Field(
        default=None,
        description="When the role ends by itself. A suggested role has it when it replaces a wider one that was given until then, and is given until then too.",
    )


class JobMembershipRole(BaseModel):
    """A role of the organisation's member list that a job names. It is given on the
    organisation's own member screen, not here."""

    role_key: str
    label: str
    description: str
    owner_only: bool = Field(
        description="Only an owner of the organisation with two-step sign-in may give it."
    )
    held: bool = False
    from_job: str | None = None


class JobRolesPublic(BaseModel):
    revision: str | None = None
    grade_id: str
    grade_label: str
    department_id: str
    includes_grade_ids: list[str] = Field(
        description="Jobs of the same department whose whole lists this one includes."
    )
    roles: list[JobRole] = Field(description="The roles this job adds itself.")
    membership_roles: list[JobMembershipRole]
    included_roles: list[JobRole] = Field(
        default_factory=list, description="What comes from the included jobs."
    )
    included_membership_roles: list[JobMembershipRole] = Field(default_factory=list)


class JobRoleLine(BaseModel):
    role_id: uuid.UUID
    ask_first: bool = False


class JobRolesInput(BaseModel):
    revision: str | None = Field(default=None, max_length=64)
    roles: list[JobRoleLine] = Field(default_factory=list, max_length=20)
    membership_role_keys: list[Annotated[str, Field(max_length=60)]] = Field(
        default_factory=list, max_length=20
    )
    includes_grade_ids: list[Annotated[str, Field(max_length=120)]] = Field(
        default_factory=list, max_length=20
    )


class JobRolesList(BaseModel):
    jobs: list[JobRolesPublic]
    choices: list[JobRole] = Field(
        description="The staff roles that a job may name. Roles that give access to private records or to the Barrels console are left out: they are given by name only."
    )
    membership_choices: list[JobMembershipRole] = Field(
        description="The member roles that a job may name."
    )
    starter_department_ids: list[str] = Field(
        description="Departments with a ready-made list and at least one job without roles."
    )


class JobRolesStarter(BaseModel):
    department_id: str = Field(min_length=1, max_length=100)


class TypedJob(BaseModel):
    """A job that somebody typed into HR Setup."""

    code: str
    label: str
    is_active: bool


class JobImportJob(BaseModel):
    code: str
    label: str
    maybe_same: list[TypedJob] = Field(
        description="Jobs of the department under another code that may be this one. Ask before adding it."
    )


class JobImportDepartment(BaseModel):
    department_id: str
    name: str
    missing: list[JobImportJob]
    present: int = Field(description="Jobs of the structure that are here already")
    switched_off: list[TypedJob] = Field(
        description="Jobs of the structure that are here but not active. An import leaves them so."
    )
    not_in_structure: list[TypedJob] = Field(
        description="Jobs that only this department has. An import leaves them alone."
    )


class JobImportPreview(BaseModel):
    source_date: str | None = Field(
        default=None, description="Date of the structure; empty when there is none"
    )
    departments: list[JobImportDepartment]
    missing_departments: list[str] = Field(
        description="Departments of the structure that do not exist here. An import does not make them."
    )


class JobImportApply(BaseModel):
    department_id: str = Field(min_length=1, max_length=100)
    codes: list[Annotated[str, Field(min_length=1, max_length=50)]] = Field(
        min_length=1, max_length=100
    )


class HeldRole(JobRole):
    assignment_id: uuid.UUID


class JobRolesBlock(str, Enum):
    """Why nothing is suggested for this person."""

    PLATFORM_ACCOUNT = "platform_account"
    NOT_EMPLOYED = "not_employed"
    OWN_ACCESS = "own_access"


class JobRolesPlan(BaseModel):
    """What a job suggests for one person. Reading it changes nothing."""

    grade_id: str
    grade_label: str
    department_id: str
    configured: bool = Field(
        description="False when nobody has chosen roles for this job yet."
    )
    revision: str | None = None
    blocked: JobRolesBlock | None = None
    add: list[JobRole] = Field(default_factory=list)
    remove: list[HeldRole] = Field(
        default_factory=list,
        description="Roles that came from an earlier job and are not in this job's list.",
    )
    keep: list[HeldRole] = Field(default_factory=list)
    review: list[HeldRole] = Field(
        default_factory=list,
        description="Roles that were given by hand and are not in this job's list, or work more widely than it gives them. Never proposed for removal.",
    )
    ends_with_move: list[HeldRole] = Field(
        default_factory=list,
        description="Roles that saving this job ends by itself, because it is in another department.",
    )
    membership_roles: list[JobMembershipRole] = Field(default_factory=list)


class JobRolesConfirm(BaseModel):
    grade_id: str = Field(
        max_length=120,
        description="The job the screen showed. Refused with 409 when the person now has another one.",
    )
    revision: str = Field(
        max_length=64,
        description="The `revision` of the plan the screen showed. Refused with 409 when the plan is another one now.",
    )
    add_role_ids: list[uuid.UUID] = Field(default_factory=list, max_length=20)
    remove_assignment_ids: list[uuid.UUID] = Field(default_factory=list, max_length=50)


class JobRolesConfirmed(BaseModel):
    added: list[str]
    removed: list[str]
