import uuid
from datetime import date
from decimal import Decimal
from typing import Annotated, Self

from pydantic import AfterValidator, Field, field_validator, model_validator

from src.auth.models import RoleAssignmentScope, Title
from src.auth.schemas import clean_name
from src.hr.leave.models import LeaveType
from src.models import BaseModel, UtcDateTime
from src.utils.text import refuse_nul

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


class HrMyWorkPublic(BaseModel):
    """Where the caller works and whom to ask; read by the account app too.

    Names only: no dates, leave, pay or contact details.
    """

    organisation_id: str
    organisation_name: str
    department_name: str
    position: str | None = None
    grade_label: str | None = None
    #: The caller's supervisor, while that person is active.
    supervisor_name: str | None = None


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
    audit: ProfileAuditPublic


# ``hr.roster_*_shift.shift_code`` is String(10); a list is capped so one save cannot
# insert an unbounded number of rows. The validator keeps the OpenAPI schema as it was.
SHIFT_CODE_MAX_LENGTH = 10
MAX_SHIFT_CODES = 50


def _normalised_shift_code(value: str) -> str:
    """The code as it is stored (``strip().upper()``, as ``hr.service`` does), checked
    at that length: upper-casing can lengthen text (``ß`` to ``SS``)."""
    code = refuse_nul(value).strip().upper()
    if len(code) > SHIFT_CODE_MAX_LENGTH:
        raise ValueError(f"Text must be at most {SHIFT_CODE_MAX_LENGTH} characters")
    return code


ShiftCode = Annotated[str, AfterValidator(_normalised_shift_code)]


def _cap_shift_codes(codes: list[str]) -> list[str]:
    if len(codes) > MAX_SHIFT_CODES:
        raise ValueError(f"At most {MAX_SHIFT_CODES} shift codes")
    return codes


ShiftCodes = Annotated[list[ShiftCode], AfterValidator(_cap_shift_codes)]


def _refuse_nul_in_text(value: object) -> object:
    """PostgreSQL text columns cannot store NUL: refuse it with a 422, not a 500."""
    return refuse_nul(value) if isinstance(value, str) else value


class ProfileDetailsUpdate(BaseModel):
    title: Title | None = None
    first_name: str | None = Field(default=None, min_length=1, max_length=100)
    middle_name: str | None = Field(default=None, max_length=100)
    last_name: str | None = Field(default=None, min_length=1, max_length=100)
    date_of_birth: date | None = None
    nationality: str | None = Field(default=None, max_length=100)
    gender: Gender | None = None
    #: A Grenadian local form or a valid E.164 number is saved as the Account number;
    #: any other text is kept as typed in the legacy profile column and shown only
    #: while the account has no number. Blank removes both. No new refusal (#2732).
    phone: str | None = Field(default=None, max_length=30)

    @field_validator("middle_name", mode="before")
    @classmethod
    def _middle_name(cls, value: object) -> object:
        if value is None:
            return None
        if not isinstance(value, str):
            return value
        return clean_name(value) or None

    @field_validator("*", mode="after")
    @classmethod
    def _no_nul(cls, value: object) -> object:
        return _refuse_nul_in_text(value)

    @model_validator(mode="after")
    def _null_name_means_unchanged(self) -> Self:
        # ``user.first_name`` and ``user.last_name`` are NOT NULL: an explicit null
        # leaves the stored name as it is (#4405).
        for name in ("first_name", "last_name"):
            if name in self.model_fields_set and getattr(self, name) is None:
                self.model_fields_set.discard(name)
        return self


class AddressUpdate(BaseModel):
    line_1: str | None = Field(default=None, max_length=255)
    line_2: str | None = Field(default=None, max_length=255)
    city: str | None = Field(default=None, max_length=100)
    parish: Parish | None = None
    postal_code: str | None = Field(default=None, max_length=20)
    country: str | None = Field(default=None, max_length=100)

    @field_validator("*", mode="after")
    @classmethod
    def _no_nul(cls, value: object) -> object:
        return _refuse_nul_in_text(value)


class RosterPreferencesUpdate(BaseModel):
    default_shift_pattern: ShiftPattern | None = None
    preferred_shifts: ShiftCodes | None = None
    restricted_shifts: ShiftCodes | None = None
    max_night_shifts_per_month: int | None = Field(default=None, ge=0, le=31)

    @model_validator(mode="after")
    def _null_means_unchanged(self) -> Self:
        # Both columns are NOT NULL: an explicit null leaves the stored value as it is.
        for name in ("default_shift_pattern", "max_night_shifts_per_month"):
            if name in self.model_fields_set and getattr(self, name) is None:
                self.model_fields_set.discard(name)
        return self


class EmergencyContactUpdate(BaseModel):
    name: str | None = Field(default=None, max_length=255)
    phone: str | None = Field(default=None, max_length=30)
    relationship: str | None = Field(default=None, max_length=100)

    @field_validator("*", mode="after")
    @classmethod
    def _no_nul(cls, value: object) -> object:
        return _refuse_nul_in_text(value)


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


class EmploymentAdminUpdate(BaseModel):
    employment: EmploymentUpdate | None = None
