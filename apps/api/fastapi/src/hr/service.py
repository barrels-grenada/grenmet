import uuid

from sqlalchemy import and_, delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from src.auth import access as auth_access
from src.auth import policy as auth_policy
from src.auth.assignments import (
    end_assignments_for_employment,
    has_organisation_wide_hr_authority,
    holds_live_organisation_wide_assignment,
    legacy_link_role_ids_ended_by_employment_end,
)
from src.auth.models import (
    RoleAssignmentScope,
    User,
    UserImage,
)
from src.auth.policy import can_act_on_user, require_permission
from src.baseline.console_guard import TRUSTED, ConsoleCheck, check_console_roles
from src.baseline.employment_status import (
    roles_ended_by_employment_change,
    set_employment_status,
)
from src.baseline.staff_validation import validate_service_facts, validate_supervisor
from src.config import settings
from src.hr.leave import ledger
from src.hr.leave.models import NOTE_REQUIRED_LEAVE_TYPES
from src.hr.organisations import (
    department_for,
    permitted_departments,
    require_organisation_permission,
    resolve_organisation,
)
from src.staff.models import Organisation
from src.utils.datetime import utc_now
from src.utils.phone import grenada_local_phone, normalise_phone
from src.utils.timezones import local_today

from . import constants as hr_constants
from .exceptions import (
    DepartmentNotFoundError,
    EmploymentNotFoundError,
    HRPermissionDeniedError,
    HRProfileNotFoundError,
    HRValidationError,
)
from .models import (
    Department,
    EmploymentRecord,
    EmploymentStatus,
    Grade,
    LeaveCarryOver,
    RosterPreference,
    RosterPreferredShift,
    RosterRestrictedShift,
    UserAddress,
    UserProfile,
    UserStatus,
    live_employment_clause,
)
from .schemas import (
    AddressPublic,
    DepartmentCreate,
    DepartmentPublic,
    DepartmentUpdate,
    EmergencyContactPublic,
    EmploymentCreate,
    EmploymentPublic,
    EmploymentUpdate,
    HrMeEmploymentPublic,
    HrMeLeaveBalancePublic,
    HrMyWorkPublic,
    HrRolePublic,
    LeavePublic,
    ProfileAuditPublic,
    ProfileDetailsPublic,
    ProfileIdentityPublic,
    RosterPreferencesPublic,
    UserProfilePublic,
)


async def create_department(
    *, session: AsyncSession, current_user: User, payload: DepartmentCreate
) -> Department:
    require_permission(
        current_user=current_user, permission_key="hr.departments.manage"
    )
    existing = await session.get(Department, payload.id)
    if existing:
        raise HRValidationError(hr_constants.ERROR_DEPARTMENT_ALREADY_EXISTS)
    organisation_id = await resolve_organisation(
        session, current_user, payload.organisation_id
    )
    await require_organisation_permission(
        session, current_user, organisation_id, "hr.departments.manage"
    )
    department = Department(
        id=payload.id,
        name=payload.name,
        code=payload.code or payload.id,
        organisation_id=organisation_id,
    )
    session.add(department)
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        raise HRValidationError(hr_constants.ERROR_DEPARTMENT_ALREADY_EXISTS)
    await session.refresh(department)
    return department


async def update_department(
    *,
    session: AsyncSession,
    current_user: User,
    department_id: str,
    payload: DepartmentUpdate,
) -> Department:
    require_permission(
        current_user=current_user, permission_key="hr.departments.manage"
    )
    department = await session.get(Department, department_id)
    if not department:
        raise DepartmentNotFoundError()
    await require_organisation_permission(
        session,
        current_user,
        department.organisation_id,
        "hr.departments.manage",
        department.id,
    )
    department.name = payload.name
    department.updated_at = utc_now()
    session.add(department)
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        raise HRValidationError(hr_constants.ERROR_DEPARTMENT_ALREADY_EXISTS)
    await session.refresh(department)
    return department


async def create_employment_for_user(
    *,
    session: AsyncSession,
    current_user: User,
    target_user_id: uuid.UUID,
    payload: EmploymentCreate,
) -> EmploymentRecord:
    target_user = await session.get(User, target_user_id)
    if not target_user:
        raise HRProfileNotFoundError()
    destination = await department_for(session, payload.department_id)
    await require_organisation_permission(
        session,
        current_user,
        destination.organisation_id,
        "hr.employment.manage",
        destination.id,
    )
    existing = await _get_employment_record(session=session, user_id=target_user_id)
    if existing:
        raise HRValidationError(hr_constants.ERROR_EMPLOYMENT_ALREADY_EXISTS)
    department = await session.get(Department, payload.department_id)
    if not department:
        raise DepartmentNotFoundError()
    if payload.supervisor_id == target_user_id:
        raise HRValidationError("An employee cannot supervise themselves")
    await validate_supervisor(
        session, payload.supervisor_id, department.organisation_id, target_user_id
    )
    await validate_service_facts(payload.model_dump(), None)
    record = EmploymentRecord(
        user_id=target_user_id,
        organisation_id=department.organisation_id,
        **payload.model_dump(exclude_unset=True),
    )
    session.add(record)
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        raise HRValidationError(hr_constants.ERROR_EMPLOYMENT_ALREADY_EXISTS)
    await session.refresh(record)
    return record


async def get_employment_for_user(
    *,
    session: AsyncSession,
    current_user: User,
    target_user_id: uuid.UUID,
) -> EmploymentRecord:
    """Read a user's employment record for the admin employment editor.

    Returns the record when the caller may manage the target's employment;
    raises ``EmploymentNotFoundError`` (404) when the user has no record yet so
    the UI can decide to POST (create) rather than PATCH (update).
    """
    target_user = await session.get(User, target_user_id)
    if not target_user:
        raise HRProfileNotFoundError()
    if not await _can_manage_employment(
        session=session, current_user=current_user, target_user_id=target_user_id
    ):
        raise HRPermissionDeniedError(hr_constants.ERROR_ONLY_SUPERVISOR_OR_ADMIN)
    employment = await _get_employment_record(session=session, user_id=target_user_id)
    if not employment:
        raise EmploymentNotFoundError()
    return employment


async def my_employment(
    *, session: AsyncSession, current_user: User, organisation_id: str
) -> HrMeEmploymentPublic:
    """The caller's own live employment in one organisation, with leave balances.

    Reads only the caller's record: there is no user parameter and no superuser
    shortcut. An organisation with no live employment for the caller, including
    an unknown one, raises the same 404.
    """
    row = (
        await session.execute(
            select(EmploymentRecord, Department.name)
            .join(Department, Department.id == EmploymentRecord.department_id)
            .where(
                EmploymentRecord.user_id == current_user.id,
                EmploymentRecord.organisation_id == organisation_id,
                live_employment_clause(local_today()),
            )
        )
    ).first()
    if row is None:
        raise EmploymentNotFoundError()
    employment, department_name = row
    balances = await ledger.balances(session, current_user.id)
    return HrMeEmploymentPublic(
        organisation_id=employment.organisation_id,
        status=employment.status,
        position=employment.position,
        department_id=employment.department_id,
        department_name=department_name,
        employment_type=employment.employment_type,
        start_date=employment.start_date,
        end_date=employment.end_date,
        leave_balances=[
            HrMeLeaveBalancePublic(leave_type=leave_type, balance_days=balance)
            for leave_type, balance in sorted(balances.items())
        ],
        leave_note_required_types=sorted(
            NOTE_REQUIRED_LEAVE_TYPES, key=lambda leave_type: leave_type.value
        ),
    )


async def my_work(*, session: AsyncSession, current_user: User) -> list[HrMyWorkPublic]:
    """The caller's own live employment as names; a role alone is not a workplace."""
    supervisor = aliased(User)
    rows = await session.execute(
        select(
            EmploymentRecord,
            Organisation.name,
            Department.name,
            Grade.label,
            supervisor,
        )
        .join(Organisation, Organisation.id == EmploymentRecord.organisation_id)
        .join(Department, Department.id == EmploymentRecord.department_id)
        .outerjoin(Grade, Grade.id == EmploymentRecord.grade_id)
        .outerjoin(
            supervisor,
            and_(supervisor.id == EmploymentRecord.supervisor_id, supervisor.is_active),
        )
        .where(
            EmploymentRecord.user_id == current_user.id,
            live_employment_clause(local_today()),
        )
        .order_by(Organisation.name)
    )
    return [
        HrMyWorkPublic(
            organisation_id=employment.organisation_id,
            organisation_name=organisation,
            department_name=department,
            position=employment.position,
            grade_label=grade,
            supervisor_name=(boss.full_name or None) if boss else None,
        )
        for employment, organisation, department, grade, boss in rows
    ]


async def list_departments(
    *, session: AsyncSession, current_user: User, organisation_id: str | None = None
) -> list[Department]:
    require_permission(current_user=current_user, permission_key="roster.view")
    organisation_id = await resolve_organisation(session, current_user, organisation_id)
    allowed = await permitted_departments(
        session, current_user, organisation_id, "roster.view"
    )
    result = await session.execute(
        select(Department)
        .where(Department.id.in_(allowed))
        .order_by(Department.name)
        .limit(200)
    )
    return list(result.scalars().all())


async def list_department_members(
    *, session: AsyncSession, current_user: User, department_id: str
) -> list[tuple[EmploymentRecord, User, Grade | None]]:
    """Active members of a department with their auth user and grade band.

    Ordered by seniority (grade rank) then surname, so the roster grid and the
    staff directory group people the way the printed roster does. Members with
    no grade assigned sort last rather than dropping out — the join is outer.
    """
    require_permission(current_user=current_user, permission_key="roster.view")
    department = await session.get(Department, department_id)
    if not department:
        raise DepartmentNotFoundError()
    await resolve_organisation(session, current_user, department.organisation_id)
    if department_id not in await permitted_departments(
        session, current_user, department.organisation_id, "roster.view"
    ):
        raise HRPermissionDeniedError("Department access denied")
    result = await session.execute(
        select(EmploymentRecord, User, Grade)
        .join(User, EmploymentRecord.user_id == User.id)
        .outerjoin(Grade, EmploymentRecord.grade_id == Grade.id)
        .where(
            EmploymentRecord.department_id == department_id,
            EmploymentRecord.status == EmploymentStatus.ACTIVE,
        )
        .order_by(
            Grade.rank.nulls_last(),
            User.last_name,
            User.first_name,
        )
    )
    return [(employment, user, grade) for employment, user, grade in result.all()]


def _normalize_shift_codes(codes: list[str]) -> list[str]:
    unique_codes: set[str] = set()
    normalized_codes: list[str] = []
    for code in codes:
        normalized = code.strip().upper()
        if not normalized or normalized in unique_codes:
            continue
        unique_codes.add(normalized)
        normalized_codes.append(normalized)
    return normalized_codes


def _permissions_for_user(user: User) -> list[str]:
    permissions: set[str] = set()
    for role in user.roles:
        for permission in role.permissions:
            permissions.add(permission.key.lower())
    return sorted(permissions)


async def _active_role_assignment_scope_by_role(
    *, session: AsyncSession, user_id: uuid.UUID
) -> dict[uuid.UUID, RoleAssignmentScope]:
    assignments = await auth_policy._active_assignments(
        session=session, user_id=user_id
    )
    precedence = {
        RoleAssignmentScope.SELF: 1,
        RoleAssignmentScope.DEPARTMENT: 2,
        RoleAssignmentScope.ALL: 3,
    }
    scope_by_role: dict[uuid.UUID, RoleAssignmentScope] = {}
    for assignment in assignments:
        current_scope = scope_by_role.get(assignment.role_id)
        if (
            current_scope is None
            or precedence[assignment.scope] > precedence[current_scope]
        ):
            scope_by_role[assignment.role_id] = assignment.scope
    return scope_by_role


async def _get_or_create_profile(session: AsyncSession, user: User) -> UserProfile:
    user_id = user.id
    result = await session.execute(
        select(UserProfile).where(UserProfile.user_id == user_id)
    )
    profile = result.scalars().first()
    if profile:
        return profile
    try:
        # A concurrent first read can create this row after our SELECT. Roll back
        # only that INSERT, preserving the user and earlier profile records.
        async with session.begin_nested():
            profile = UserProfile(user_id=user_id, created_by=user_id)
            session.add(profile)
            await session.flush()
    except IntegrityError:
        result = await session.execute(
            select(UserProfile).where(UserProfile.user_id == user_id)
        )
        profile = result.scalars().first()
        if profile is None:
            raise
        return profile
    await session.commit()
    await session.refresh(profile)
    return profile


async def _get_or_create_address(
    session: AsyncSession, user_id: uuid.UUID
) -> UserAddress:
    result = await session.execute(
        select(UserAddress).where(UserAddress.user_id == user_id)
    )
    address = result.scalars().first()
    if address:
        return address
    try:
        async with session.begin_nested():
            address = UserAddress(user_id=user_id)
            session.add(address)
            await session.flush()
    except IntegrityError:
        result = await session.execute(
            select(UserAddress).where(UserAddress.user_id == user_id)
        )
        address = result.scalars().first()
        if address is None:
            raise
        return address
    await session.commit()
    await session.refresh(address)
    return address


async def _get_or_create_roster_preference(
    session: AsyncSession, user_id: uuid.UUID
) -> RosterPreference:
    result = await session.execute(
        select(RosterPreference).where(RosterPreference.user_id == user_id)
    )
    preference = result.scalars().first()
    if preference:
        return preference
    try:
        async with session.begin_nested():
            preference = RosterPreference(user_id=user_id)
            session.add(preference)
            await session.flush()
    except IntegrityError:
        result = await session.execute(
            select(RosterPreference).where(RosterPreference.user_id == user_id)
        )
        preference = result.scalars().first()
        if preference is None:
            raise
        return preference
    await session.commit()
    await session.refresh(preference)
    return preference


async def _get_employment_record(
    session: AsyncSession, user_id: uuid.UUID, *, for_update: bool = False
) -> EmploymentRecord | None:
    stmt = select(EmploymentRecord).where(EmploymentRecord.user_id == user_id)
    if for_update:
        stmt = stmt.with_for_update()
    result = await session.execute(stmt)
    return result.scalars().first()


async def _build_profile_response(
    session: AsyncSession,
    user: User,
    profile: UserProfile,
    address: UserAddress,
    roster_preference: RosterPreference,
) -> UserProfilePublic:
    employment_record = await _get_employment_record(session=session, user_id=user.id)
    department = (
        await session.get(Department, employment_record.department_id)
        if employment_record and employment_record.department_id
        else None
    )
    pref_result = await session.execute(
        select(RosterPreferredShift).where(RosterPreferredShift.user_id == user.id)
    )
    preferred_shifts = list(pref_result.scalars().all())
    restr_result = await session.execute(
        select(RosterRestrictedShift).where(RosterRestrictedShift.user_id == user.id)
    )
    restricted_shifts = list(restr_result.scalars().all())
    leave_balances = await ledger.balances(session, user.id)
    carry_result = await session.execute(
        select(LeaveCarryOver).where(LeaveCarryOver.user_id == user.id)
    )
    carry_over = list(carry_result.scalars().all())
    await auth_access.load_effective_roles(session, user)
    scope_by_role = await _active_role_assignment_scope_by_role(
        session=session, user_id=user.id
    )

    roles = [
        HrRolePublic(
            name=role.name,
            scope=scope_by_role.get(role.id, RoleAssignmentScope.SELF),
        )
        for role in user.roles
    ]

    photo_key = await session.scalar(
        select(UserImage.object_key).where(UserImage.user_id == user.id)
    )
    # A same-origin link the web app proxies; the version refreshes caches.
    avatar_url = (
        f"{settings.API_V1_STR}/profile-images/org/{user.id}"
        f"?size=256&v={photo_key.rsplit('/', 1)[-1]}"
        if photo_key
        else None
    )

    from src.staff.service import employment_complete

    supervisor = (
        await session.get(User, employment_record.supervisor_id)
        if employment_record and employment_record.supervisor_id
        else None
    )
    grade = (
        await session.get(Grade, employment_record.grade_id)
        if employment_record and employment_record.grade_id
        else None
    )
    from src.hr.schemas import GradePublic

    employment = EmploymentPublic(
        organisation_id=employment_record.organisation_id
        if employment_record
        else None,
        grade=GradePublic.model_validate(grade, from_attributes=True)
        if grade
        else None,
        supervisor_name=supervisor.full_name if supervisor else None,
        details_complete=employment_complete(employment_record),
        employee_number=(
            employment_record.employee_number if employment_record else None
        ),
        department=(
            DepartmentPublic.model_validate(department, from_attributes=True)
            if department
            else None
        ),
        position=employment_record.position if employment_record else None,
        employment_type=(
            employment_record.employment_type if employment_record else None
        ),
        start_date=employment_record.start_date if employment_record else None,
        end_date=employment_record.end_date if employment_record else None,
        continuous_service_date=employment_record.continuous_service_date
        if employment_record
        else None,
        probation_end_date=employment_record.probation_end_date
        if employment_record
        else None,
        probation_completed_date=employment_record.probation_completed_date
        if employment_record
        else None,
        service_details_source=employment_record.service_details_source
        if employment_record
        else None,
        supervisor_id=employment_record.supervisor_id if employment_record else None,
        work_location=employment_record.work_location if employment_record else None,
        status=employment_record.status if employment_record else None,
    )

    return UserProfilePublic(
        id=user.id,
        identity=ProfileIdentityPublic(
            username=user.username,
            email=user.email,
            # The Account number (#2732). The older free text in the legacy column
            # is shown only while the account has no number.
            phone=user.contact_phone or profile.phone,
            avatar_url=avatar_url,
            status=UserStatus.ACTIVE if user.is_active else UserStatus.INACTIVE,
        ),
        profile=ProfileDetailsPublic(
            title=user.title,
            first_name=user.first_name,
            middle_name=user.middle_name,
            last_name=user.last_name,
            display_name=user.full_name,
            date_of_birth=profile.date_of_birth,
            nationality=profile.nationality,
            gender=profile.gender,
        ),
        address=AddressPublic(
            line_1=address.line_1,
            line_2=address.line_2,
            city=address.city,
            parish=address.parish,
            postal_code=address.postal_code,
            country=address.country,
        ),
        emergency_contact=EmergencyContactPublic(
            name=profile.emergency_contact_name,
            phone=profile.emergency_contact_phone,
            relationship=profile.emergency_contact_relationship,
        ),
        employment=employment,
        roles=roles,
        permissions=_permissions_for_user(user=user),
        roster_preferences=RosterPreferencesPublic(
            default_shift_pattern=roster_preference.default_shift_pattern,
            preferred_shifts=[row.shift_code for row in preferred_shifts],
            restricted_shifts=[row.shift_code for row in restricted_shifts],
            max_night_shifts_per_month=roster_preference.max_night_shifts_per_month,
        ),
        leave=LeavePublic(
            balances=leave_balances,
            unverified_carry_over={row.leave_type: row.days for row in carry_over},
        ),
        audit=ProfileAuditPublic(
            created_at=profile.created_at,
            created_by=profile.created_by,
            updated_at=profile.updated_at,
        ),
    )


async def read_profile_for_user(
    *, session: AsyncSession, current_user: User
) -> UserProfilePublic:
    profile = await _get_or_create_profile(session=session, user=current_user)
    address = await _get_or_create_address(session=session, user_id=current_user.id)
    roster_preference = await _get_or_create_roster_preference(
        session=session, user_id=current_user.id
    )
    return await _build_profile_response(
        session=session,
        user=current_user,
        profile=profile,
        address=address,
        roster_preference=roster_preference,
    )


def _e164_or_none(text: str) -> str | None:
    try:
        return normalise_phone(text)
    except ValueError:
        return None


def _save_hr_phone(*, user: User, profile: UserProfile, phone: object) -> None:
    """Save the HR phone (#2732). Never raises.

    A recognised Grenadian local form, or any valid E.164 number, is the Account
    number: it goes to ``user.contact_phone`` and ``profile.phone`` is cleared. Any
    other text is kept as typed in ``profile.phone`` and the Account number is left
    alone (it may drive reminders), so it is still the one shown. Blank clears both.
    """
    if not isinstance(phone, str) or not phone.strip():
        user.contact_phone = None
        profile.phone = None
        return
    number = grenada_local_phone(phone) or _e164_or_none(phone)
    if number is not None:
        user.contact_phone = number
        profile.phone = None
        return
    profile.phone = phone


async def update_profile_details(
    *,
    session: AsyncSession,
    user: User,
    profile_data: dict[str, object],
) -> UserProfile:
    profile = await _get_or_create_profile(session=session, user=user)
    if "phone" in profile_data:
        _save_hr_phone(user=user, profile=profile, phone=profile_data["phone"])
        session.add(user)
    safe_profile_data = {
        key: value
        for key, value in profile_data.items()
        if key
        not in {
            "title",
            "first_name",
            "middle_name",
            "last_name",
            "display_name",
            "phone",
        }
    }
    for key, value in safe_profile_data.items():
        setattr(profile, key, value)
    profile.updated_at = utc_now()
    session.add(profile)
    return profile


async def update_emergency_contact(
    *,
    session: AsyncSession,
    user: User,
    emergency_data: dict[str, object],
) -> UserProfile:
    profile = await _get_or_create_profile(session=session, user=user)
    field_map = {
        "name": "emergency_contact_name",
        "phone": "emergency_contact_phone",
        "relationship": "emergency_contact_relationship",
    }
    mapped = {
        field_map[key]: value
        for key, value in emergency_data.items()
        if key in field_map
    }
    for key, value in mapped.items():
        setattr(profile, key, value)
    profile.updated_at = utc_now()
    session.add(profile)
    return profile


async def update_address(
    *,
    session: AsyncSession,
    user_id: uuid.UUID,
    address_data: dict[str, object],
) -> UserAddress:
    address = await _get_or_create_address(session=session, user_id=user_id)
    for key, value in address_data.items():
        setattr(address, key, value)
    address.updated_at = utc_now()
    session.add(address)
    return address


async def update_roster_preferences(
    *,
    session: AsyncSession,
    user_id: uuid.UUID,
    roster_data: dict[str, object],
) -> RosterPreference:
    roster_preference = await _get_or_create_roster_preference(
        session=session, user_id=user_id
    )
    preferred_shifts = roster_data.pop("preferred_shifts", None)
    restricted_shifts = roster_data.pop("restricted_shifts", None)
    for key, value in roster_data.items():
        setattr(roster_preference, key, value)
    roster_preference.updated_at = utc_now()
    session.add(roster_preference)

    if isinstance(preferred_shifts, list):
        await session.execute(
            delete(RosterPreferredShift).where(RosterPreferredShift.user_id == user_id)
        )
        for shift_code in _normalize_shift_codes(preferred_shifts):
            session.add(RosterPreferredShift(user_id=user_id, shift_code=shift_code))

    if isinstance(restricted_shifts, list):
        await session.execute(
            delete(RosterRestrictedShift).where(
                RosterRestrictedShift.user_id == user_id
            )
        )
        for shift_code in _normalize_shift_codes(restricted_shifts):
            session.add(RosterRestrictedShift(user_id=user_id, shift_code=shift_code))

    return roster_preference


async def update_profile_for_current_user(
    *,
    session: AsyncSession,
    current_user: User,
    payload: dict[str, object],
) -> UserProfilePublic:
    # Lock the account row first, even when no name is sent, so every save is
    # serialised with account deletion and an anonymised account is refused (409)
    # before any HR table is written (#3457).
    from src.auth.service import lock_account_for_edit

    # First-time row creation commits (the get-or-create helpers), which would end
    # the lock, so create what this save writes before taking it: once the lock is
    # held nothing below commits until the final commit (#3457).
    user_id = current_user.id
    if isinstance(payload.get("profile"), dict) or isinstance(
        payload.get("emergency_contact"), dict
    ):
        await _get_or_create_profile(session=session, user=current_user)
    if isinstance(payload.get("address"), dict):
        await _get_or_create_address(session=session, user_id=user_id)
    if isinstance(payload.get("roster_preferences"), dict):
        await _get_or_create_roster_preference(session=session, user_id=user_id)
    await lock_account_for_edit(session, current_user)
    profile_updates = payload.get("profile")
    if isinstance(profile_updates, dict):
        await update_profile_details(
            session=session, user=current_user, profile_data=profile_updates
        )

    address_updates = payload.get("address")
    if isinstance(address_updates, dict):
        await update_address(
            session=session,
            user_id=current_user.id,
            address_data=address_updates,
        )

    emergency_updates = payload.get("emergency_contact")
    if isinstance(emergency_updates, dict):
        await update_emergency_contact(
            session=session,
            user=current_user,
            emergency_data=emergency_updates,
        )

    roster_updates = payload.get("roster_preferences")
    if isinstance(roster_updates, dict):
        await update_roster_preferences(
            session=session,
            user_id=current_user.id,
            roster_data=roster_updates,
        )

    if isinstance(profile_updates, dict):
        # Auth user names are canonical identity fields.
        auth_updates = {
            key: value
            for key, value in profile_updates.items()
            if key in {"title", "first_name", "middle_name", "last_name"}
        }
        if auth_updates:
            # Same lock, deletion refusal and audit row as the account's own edit
            # (#2906); it joins this transaction and the commit below.
            from src.auth.service import update_profile_names

            await update_profile_names(
                session=session, user=current_user, values=auth_updates
            )

    await session.commit()
    await session.refresh(current_user)
    await auth_access.load_effective_roles(session, current_user)
    return await read_profile_for_user(session=session, current_user=current_user)


async def _can_manage_employment(
    *,
    session: AsyncSession,
    current_user: User,
    target_user_id: uuid.UUID,
    permission_key: str = "hr.employment.manage",
) -> bool:
    return await can_act_on_user(
        session=session,
        current_user=current_user,
        target_user_id=target_user_id,
        permission_key=permission_key,
    )


async def _require_employment_action_key(
    *,
    session: AsyncSession,
    current_user: User,
    target_user_id: uuid.UUID,
    permission_key: str,
) -> None:
    """A transfer or an end needs its own key as well as ``hr.employment.manage``
    (#3424, D3), over the same person."""
    if not await _can_manage_employment(
        session=session,
        current_user=current_user,
        target_user_id=target_user_id,
        permission_key=permission_key,
    ):
        raise HRPermissionDeniedError(
            hr_constants.ERROR_SUPERVISOR_CAN_ONLY_MANAGE_DEPARTMENT
        )


def _apply_employment_update(
    employment: EmploymentRecord, updates: EmploymentUpdate
) -> EmploymentRecord:
    employment_data = updates.model_dump(exclude_unset=True)
    if employment_data:
        for key, value in employment_data.items():
            setattr(employment, key, value)
        employment.updated_at = utc_now()
    return employment


async def update_employment_for_user(
    *,
    session: AsyncSession,
    current_user: User,
    target_user_id: uuid.UUID,
    employment_update: EmploymentUpdate | None,
    console_guard: ConsoleCheck,
) -> EmploymentRecord:
    """Change a person's employment and return that record, as the read does: the
    right to manage employment is not a right to the person's own profile."""
    # Lock order: user row, then employment row (below). save_staff and offboard take
    # them the same way, so two writers on one person cannot deadlock (#3344).
    target_id = await session.scalar(
        select(User.id).where(User.id == target_user_id).with_for_update(of=User)
    )
    if target_id is None:
        raise HRProfileNotFoundError()

    if not await _can_manage_employment(
        session=session, current_user=current_user, target_user_id=target_user_id
    ):
        raise HRPermissionDeniedError(
            hr_constants.ERROR_SUPERVISOR_CAN_ONLY_MANAGE_DEPARTMENT
        )

    # Row lock: two concurrent status edits must not both read the old status.
    employment = await _get_employment_record(
        session=session, user_id=target_user_id, for_update=True
    )
    if not employment:
        raise EmploymentNotFoundError()

    if employment_update:
        if (
            "status" in employment_update.model_fields_set
            and employment_update.status is None
        ):
            raise HRValidationError("Employment status cannot be empty")
        if (
            target_user_id == current_user.id
            and employment_update.status is not None
            and employment_update.status != employment.status
        ):
            raise HRValidationError("You cannot change your own employment status")
        end_date_changed = (
            "end_date" in employment_update.model_fields_set
            and employment_update.end_date != employment.end_date
        )
        if target_user_id == current_user.id and end_date_changed:
            raise HRValidationError("You cannot change your own last day of employment")
        # Any change of status ends the person's roles there, INACTIVE to
        # TERMINATED included (#796), via set_employment_status below.
        status_changed = (
            employment_update.status is not None
            and employment_update.status != employment.status
        )
        # Reinstating ends the organisation-wide roles still live (ended roles
        # stay ended, an admin re-grants what is needed). A department admin is
        # refused before this point when the person holds any (#3352).
        reinstated_employment = (
            employment.status != EmploymentStatus.ACTIVE
            and employment_update.status == EmploymentStatus.ACTIVE
        )
        # A reinstated record whose last day has passed would be ended again by
        # the next daily run, so the end date must be cleared or moved first (#797).
        resulting_end_date = (
            employment_update.end_date
            if "end_date" in employment_update.model_fields_set
            else employment.end_date
        )
        if (
            reinstated_employment
            and resulting_end_date is not None
            and resulting_end_date < local_today()
        ):
            raise HRValidationError(hr_constants.ERROR_REINSTATE_PAST_END_DATE)
        await validate_service_facts(
            employment_update.model_dump(exclude_unset=True), employment
        )
        if employment_update.supervisor_id == target_user_id:
            raise HRValidationError("An employee cannot supervise themselves")
        await validate_supervisor(
            session,
            employment_update.supervisor_id,
            employment.organisation_id,
            target_user_id,
        )
        # A transfer re-assigns everything: the person's live roles in this
        # organisation end and an administrator re-grants at the destination (#797).
        transfer = (
            employment_update.department_id is not None
            and employment_update.department_id != employment.department_id
        )
        if transfer:
            await _require_employment_action_key(
                session=session,
                current_user=current_user,
                target_user_id=target_user_id,
                permission_key="hr.employment.transfer",
            )
        if status_changed or end_date_changed:
            await _require_employment_action_key(
                session=session,
                current_user=current_user,
                target_user_id=target_user_id,
                permission_key="hr.employment.end",
            )
        if employment_update.department_id:
            destination = await department_for(session, employment_update.department_id)
            if destination.organisation_id != employment.organisation_id:
                raise HRValidationError(
                    "Cross-organisation employment transfers are not supported"
                )
            await require_organisation_permission(
                session,
                current_user,
                destination.organisation_id,
                "hr.employment.manage",
                destination.id,
            )
            if transfer:
                await require_organisation_permission(
                    session,
                    current_user,
                    destination.organisation_id,
                    "hr.employment.transfer",
                    destination.id,
                )
        # Ending organisation-wide (ALL-scope) roles needs organisation-wide HR
        # authority (#794). Decided before anything changes, so a refusal leaves
        # the record and its roles exactly as they were.
        organisation_wide = current_user.is_superuser or (
            await has_organisation_wide_hr_authority(
                session, current_user, employment.organisation_id
            )
        )
        if (
            transfer
            and not organisation_wide
            and await holds_live_organisation_wide_assignment(
                session,
                user_id=target_user_id,
                organisation_id=employment.organisation_id,
            )
        ):
            raise HRPermissionDeniedError(
                hr_constants.ERROR_TRANSFER_NEEDS_ORGANISATION_AUTHORITY
            )
        # A status change pauses (INACTIVE) or ends (any change, reinstatement
        # included) the person's organisation-wide roles, so it needs the same
        # authority as a transfer (#3352).
        # Plain global ``user_role`` links are organisation-wide as well: they stop
        # working while the record is not live and work again on reinstatement, so a
        # change that flips liveness is refused to a department admin too (#3627).
        liveness_flips = status_changed and (
            (employment.status == EmploymentStatus.ACTIVE)
            != (employment_update.status == EmploymentStatus.ACTIVE)
        )
        if (
            status_changed
            and not organisation_wide
            and (
                await holds_live_organisation_wide_assignment(
                    session,
                    user_id=target_user_id,
                    organisation_id=employment.organisation_id,
                )
                or (
                    liveness_flips
                    and bool(
                        await legacy_link_role_ids_ended_by_employment_end(
                            session, user_id=target_user_id
                        )
                    )
                )
            )
        ):
            raise HRPermissionDeniedError(
                hr_constants.ERROR_STATUS_CHANGE_NEEDS_ORGANISATION_AUTHORITY
            )
        # Setting, moving or clearing an end date changes when the person's roles
        # end, so it needs the same authority as a transfer when they hold
        # organisation-wide roles (#794, #797). Clearing one is covered too.
        # Plain global links stop and return with liveness, so any end-date edit
        # (past, future or clearing) is refused the same way (#3627).
        if (
            end_date_changed
            and not organisation_wide
            and (
                await holds_live_organisation_wide_assignment(
                    session,
                    user_id=target_user_id,
                    organisation_id=employment.organisation_id,
                )
                or bool(
                    await legacy_link_role_ids_ended_by_employment_end(
                        session, user_id=target_user_id
                    )
                )
            )
        ):
            raise HRPermissionDeniedError(
                hr_constants.ERROR_END_DATE_NEEDS_ORGANISATION_AUTHORITY
            )
        # A transfer, a status change, or setting or moving an end date stops the
        # person's roles. A console role among them needs console step-up, checked
        # here under the locks and before the first write (#3344). Any end date
        # counts, whatever the day: the daily job ends the roles later with no actor.
        # Clearing or moving an end date back is checked below as a restore (#3347).
        end_date_set = end_date_changed and resulting_end_date is not None
        employment_stops = end_date_set or (
            status_changed and employment_update.status != EmploymentStatus.ACTIVE
        )
        # The reverse (#3347): a change that takes the record from not live (not
        # ACTIVE, or past its last day) to live puts the person's assignments and
        # plain role links back in effect (``assignment_in_effect_clause``), so a
        # console role among them needs the same step-up. Read with the widest
        # reach, as the gate does whoever acts.
        resulting_status = (
            employment_update.status
            if employment_update.status is not None
            else employment.status
        )
        today = local_today()
        resulting_live = resulting_status == EmploymentStatus.ACTIVE and (
            resulting_end_date is None or resulting_end_date >= today
        )
        restores_employment = resulting_live and not employment.is_live(today)
        if restores_employment:
            await check_console_roles(
                console_guard,
                await roles_ended_by_employment_change(
                    session,
                    user_id=target_user_id,
                    organisation_id=employment.organisation_id,
                    organisation_wide=True,
                    employment_stops=True,
                ),
            )
        if transfer or status_changed or end_date_set:
            await check_console_roles(
                console_guard,
                await roles_ended_by_employment_change(
                    session,
                    user_id=target_user_id,
                    organisation_id=employment.organisation_id,
                    # Employment that stops being live stops organisation-wide roles
                    # too (paused roles fail the read-time gate), whoever acts.
                    organisation_wide=organisation_wide
                    or reinstated_employment
                    or employment_stops,
                    employment_stops=employment_stops,
                ),
            )
        if status_changed and employment_update.status is not None:
            await set_employment_status(
                session=session,
                employment=employment,
                status=employment_update.status,
                organisation_wide=reinstated_employment or organisation_wide,
                # Checked above together with transfer and end date.
                console_guard=TRUSTED,
            )
        old_grade = (
            await session.get(Grade, employment.grade_id)
            if transfer and employment.grade_id
            else None
        )
        old_position = employment.position
        _apply_employment_update(employment, employment_update)
        if transfer:
            # A grade belongs to one department: the old one does not follow the
            # person. HR Setup writes the grade label into ``position`` and the
            # profile shows it as the grade, so that label goes too, unless this
            # request names a position (#2274).
            employment.grade_id = None
            if (
                "position" not in employment_update.model_fields_set
                and old_grade is not None
                and old_position == old_grade.label
            ):
                employment.position = None
        session.add(employment)
        if transfer:
            await end_assignments_for_employment(
                session=session,
                user_id=target_user_id,
                organisation_id=employment.organisation_id,
                organisation_wide=organisation_wide,
            )

    # Read back while the row is still locked: after the commit someone else may have
    # moved the person to a department this caller does not read.
    await session.flush()
    await session.refresh(employment)
    await session.commit()
    return employment
