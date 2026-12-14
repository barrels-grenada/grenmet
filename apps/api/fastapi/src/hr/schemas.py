import uuid
from datetime import date
from decimal import Decimal

from pydantic import Field, field_validator

from src.auth.models import RoleAssignmentScope, Title
from src.auth.schemas import clean_name
from src.hr.leave.models import LeaveType
from src.models import BaseModel, UtcDateTime

from .models import (
    EmploymentStatus,
    EmploymentType,
    Gender,
    Parish,
    ShiftPattern,
    UserStatus,
)


class ProfileIdentityPublic(BaseModel):
    username: str
    email: str
    phone: str | None = None
    #: Same-origin link to the profile photo (256 px), or None when there is none.
    avatar_url: str | None = None
    status: UserStatus


class ProfileDetailsPublic(BaseModel):
    title: Title | None = None
    first_name: str
    middle_name: str | None = None
    last_name: str
    display_name: str | None = None
    date_of_birth: date | None = None
    nationality: str | None = None
    gender: Gender | None = None


class AddressPublic(BaseModel):
    line_1: str | None = None
    line_2: str | None = None
    city: str | None = None
    parish: Parish | None = None
    postal_code: str | None = None
    country: str | None = None


class EmergencyContactPublic(BaseModel):
    name: str | None = None
    phone: str | None = None
    relationship: str | None = None


class OrganisationCreate(BaseModel):
    id: str = Field(pattern=r"^[a-z][a-z0-9_-]*$", max_length=100)
    code: str = Field(pattern=r"^[A-Z][A-Z0-9_-]*$", max_length=100)
    name: str = Field(min_length=1, max_length=255)


class OrganisationUpdate(BaseModel):
    name: str = Field(min_length=1, max_length=255)


class OrganisationPublic(BaseModel):
    id: str
    code: str
    name: str
    slug: str | None = None


class HrMeOrganisationPublic(BaseModel):
    id: str
    slug: str
    name: str
    scope: RoleAssignmentScope


class HrMeLeaveBalancePublic(BaseModel):
    leave_type: str
    balance_days: Decimal


class HrMeEmploymentPublic(BaseModel):
    """The caller's own live employment in one organisation.

    Leave balances are held per person, not per organisation. A person has at
    most one employment record, so the balances are those of this employment.
    They are returned only while the caller has live employment in the
    requested organisation.
    """

    organisation_id: str
    status: EmploymentStatus
    position: str | None = None
    department_id: str | None = None
    department_name: str
    employment_type: EmploymentType | None = None
    start_date: date | None = None
    end_date: date | None = None
    leave_balances: list[HrMeLeaveBalancePublic]
    # Leave types that need a reason; the API refuses a submission without one.
    leave_note_required_types: list[LeaveType]


class DepartmentPublic(BaseModel):
    organisation_id: str
    code: str
    id: str
    name: str


class DepartmentsPublic(BaseModel):
    data: list[DepartmentPublic]
    count: int


class DepartmentCreate(BaseModel):
    organisation_id: str | None = None
    code: str | None = Field(default=None, min_length=1, max_length=100)
    id: str = Field(max_length=100, pattern=r"^[a-z0-9_-]+$")
    name: str = Field(max_length=255)


class DepartmentUpdate(BaseModel):
    name: str = Field(max_length=255)


class EmploymentCreate(BaseModel):
    employee_number: str = Field(max_length=50)
    department_id: str = Field(max_length=100)
    position: str | None = Field(default=None, max_length=150)
    employment_type: EmploymentType = EmploymentType.FULL_TIME
    start_date: date | None = None
    continuous_service_date: date | None = None
    probation_end_date: date | None = None
    probation_completed_date: date | None = None
    service_details_source: str | None = Field(default=None, max_length=500)
    supervisor_id: uuid.UUID | None = None
    work_location: str | None = Field(default=None, max_length=255)


class EmploymentRecordPublic(BaseModel):
    organisation_id: str
    id: uuid.UUID
    user_id: uuid.UUID
    employee_number: str | None = None
    department_id: str
    position: str | None = None
    employment_type: EmploymentType | None = None
    start_date: date | None = None
    end_date: date | None = None
    continuous_service_date: date | None = None
    probation_end_date: date | None = None
    probation_completed_date: date | None = None
    service_details_source: str | None = Field(default=None, max_length=500)
    supervisor_id: uuid.UUID | None = None
    work_location: str | None = None
    status: EmploymentStatus


class GradePublic(BaseModel):
    code: str
    label: str
    rank: int
    establishment_band: str | None = None


class DepartmentMemberPublic(BaseModel):
    user_id: uuid.UUID
    username: str
    first_name: str
    last_name: str
    #: Personnel-record name, for every surface except the dense roster grid.
    full_name: str
    #: What the printed duty roster prints for this person; null means "derive
    #: it from the personnel record" (see hr.employment_record.roster_name).
    roster_name: str | None = None
    employee_number: str | None = None
    position: str | None = None
    grade: GradePublic | None = None
    employment_status: EmploymentStatus


class DepartmentMembersPublic(BaseModel):
    data: list[DepartmentMemberPublic]
    count: int


class EmploymentPublic(BaseModel):
    organisation_id: str | None = None
    grade: GradePublic | None = None
    supervisor_name: str | None = None
    details_complete: bool = False
    employee_number: str | None = None
    department: DepartmentPublic | None = None
    position: str | None = None
    employment_type: EmploymentType | None = None
    start_date: date | None = None
    end_date: date | None = Field(
        default=None,
        description="Last day of employment. Roles work through that day and end at midnight Grenada time.",
    )
    continuous_service_date: date | None = None
    probation_end_date: date | None = None
    probation_completed_date: date | None = None
    service_details_source: str | None = Field(default=None, max_length=500)
    supervisor_id: uuid.UUID | None = None
    work_location: str | None = None
    status: EmploymentStatus | None = None


class HrRolePublic(BaseModel):
    name: str
    scope: RoleAssignmentScope


class RosterPreferencesPublic(BaseModel):
    default_shift_pattern: ShiftPattern = ShiftPattern.ROTATION
    preferred_shifts: list[str] = Field(default_factory=list)
    restricted_shifts: list[str] = Field(default_factory=list)
    max_night_shifts_per_month: int = 6


class LeavePublic(BaseModel):
    balances: dict[str, Decimal] = Field(
        default_factory=dict,
        description="Current ledger balance in days for each leave type with a verified opening.",
    )
    unverified_carry_over: dict[str, int] = Field(
        default_factory=dict,
        description=(
            "Legacy carry-over days not yet reconciled with the ledger. "
            "Carry-over needs written approval (rule GAA-LV-VAC-CARRY-01); "
            "these figures are not part of the balance."
        ),
    )


_APPROVAL_FLAG_DEPRECATION = (
    "Deprecated (#3244): no approval reads this flag; permission keys and role "
    "assignments decide. Kept for one release, then removed."
)


class ApprovalAuthorityPublic(BaseModel):
    can_approve_leave: bool = Field(default=False, deprecated=True)
    can_approve_shift_swap: bool = Field(default=False, deprecated=True)
    can_approve_timesheets: bool = Field(default=False, deprecated=True)
    can_approve_absentee_reports: bool = Field(default=False, deprecated=True)


class ProfileAuditPublic(BaseModel):
    created_at: UtcDateTime | None = None
    created_by: uuid.UUID | None = None
    updated_at: UtcDateTime | None = None


class UserProfilePublic(BaseModel):
    id: uuid.UUID
    identity: ProfileIdentityPublic
    profile: ProfileDetailsPublic
    address: AddressPublic
    emergency_contact: EmergencyContactPublic
    employment: EmploymentPublic
    roles: list[HrRolePublic] = Field(default_factory=list)
    permissions: list[str] = Field(default_factory=list)
    roster_preferences: RosterPreferencesPublic
    leave: LeavePublic
    approval_authority: ApprovalAuthorityPublic = Field(
        deprecated=True, description=_APPROVAL_FLAG_DEPRECATION
    )
    audit: ProfileAuditPublic


class ProfileDetailsUpdate(BaseModel):
    title: Title | None = None
    first_name: str | None = Field(default=None, min_length=1, max_length=100)
    middle_name: str | None = Field(default=None, max_length=100)
    last_name: str | None = Field(default=None, min_length=1, max_length=100)
    date_of_birth: date | None = None
    nationality: str | None = Field(default=None, max_length=100)
    gender: Gender | None = None
    #: A Grenadian local form or a valid E.164 number is saved as the Account number;
    #: any other text is kept as typed in the legacy profile column and shown in place
    #: of it. Blank removes both. No new refusal (#2732).
    phone: str | None = Field(default=None, max_length=30)

    @field_validator("middle_name", mode="before")
    @classmethod
    def _middle_name(cls, value: object) -> object:
        if value is None:
            return None
        if not isinstance(value, str):
            return value
        return clean_name(value) or None


class AddressUpdate(BaseModel):
    line_1: str | None = Field(default=None, max_length=255)
    line_2: str | None = Field(default=None, max_length=255)
    city: str | None = Field(default=None, max_length=100)
    parish: Parish | None = None
    postal_code: str | None = Field(default=None, max_length=20)
    country: str | None = Field(default=None, max_length=100)


class RosterPreferencesUpdate(BaseModel):
    default_shift_pattern: ShiftPattern | None = None
    preferred_shifts: list[str] | None = None
    restricted_shifts: list[str] | None = None
    max_night_shifts_per_month: int | None = Field(default=None, ge=0, le=31)


class EmergencyContactUpdate(BaseModel):
    name: str | None = Field(default=None, max_length=255)
    phone: str | None = Field(default=None, max_length=30)
    relationship: str | None = Field(default=None, max_length=100)


class UserProfileUpdateMe(BaseModel):
    profile: ProfileDetailsUpdate | None = None
    address: AddressUpdate | None = None
    emergency_contact: EmergencyContactUpdate | None = None
    roster_preferences: RosterPreferencesUpdate | None = None


class EmploymentUpdate(BaseModel):
    employee_number: str | None = Field(default=None, max_length=50)
    department_id: str | None = Field(default=None, max_length=100)
    position: str | None = Field(default=None, max_length=150)
    employment_type: EmploymentType | None = None
    start_date: date | None = None
    end_date: date | None = Field(
        default=None,
        description="Last day of employment; roles work through that day and end at midnight Grenada time. Send null to clear it.",
    )
    continuous_service_date: date | None = None
    probation_end_date: date | None = None
    probation_completed_date: date | None = None
    service_details_source: str | None = Field(default=None, max_length=500)
    supervisor_id: uuid.UUID | None = None
    work_location: str | None = Field(default=None, max_length=255)
    status: EmploymentStatus | None = None


class ApprovalAuthorityUpdate(BaseModel):
    """Accepted and ignored (#3244): the flags are no longer written."""

    can_approve_leave: bool | None = Field(default=None, deprecated=True)
    can_approve_shift_swap: bool | None = Field(default=None, deprecated=True)
    can_approve_timesheets: bool | None = Field(default=None, deprecated=True)
    can_approve_absentee_reports: bool | None = Field(default=None, deprecated=True)


class EmploymentAdminUpdate(BaseModel):
    employment: EmploymentUpdate | None = None
    approval_authority: ApprovalAuthorityUpdate | None = Field(
        default=None,
        deprecated=True,
        description=_APPROVAL_FLAG_DEPRECATION + " Accepted and ignored.",
    )
