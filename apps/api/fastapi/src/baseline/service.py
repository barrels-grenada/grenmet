import uuid

from sqlalchemy import delete, false, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import ColumnElement

from src.audit.service import stage_setup_entry
from src.auth import assignments as auth_assignments
from src.auth import service as auth_service
from src.auth.exceptions import LastSuperuserError
from src.auth.models import Role, User, UserImage, UserRoleAssignment
from src.auth.models import Session as LoginSession
from src.auth.organisation_scope import department_for, require_organisation_permission
from src.baseline import employment_status
from src.baseline.console_guard import TRUSTED, ConsoleCheck, check_console_roles
from src.baseline.models import ApprovalPolicy
from src.baseline.schemas import (
    GradeInput,
    OrganisationStaffRow,
    PolicyInput,
    StaffCard,
    StaffInput,
)
from src.baseline.staff_validation import validate_service_facts, validate_supervisor
from src.baseline.staff_version import STALE_MESSAGE, staff_version
from src.exceptions import AppException
from src.staff.models import (
    Department,
    EmploymentRecord,
    EmploymentStatus,
    Grade,
    Organisation,
    StaffCredential,
)
from src.staff.service import employment_complete, employment_for
from src.utils.datetime import utc_now
from src.utils.timezones import local_today

HR_SETUP_KEY = "hr.setup.manage"
# Actions split out of ``hr.setup.manage`` (#3424); each needs its own key.
HR_OFFBOARD_KEY = "hr.staff.offboard"
HR_APPROVE_REGISTRATION_KEY = "hr.staff.approve_registration"
HR_CATALOGUE_APPLY_KEY = "hr.catalogue.apply"
# A same-department grade change on an existing record (#4134).
HR_GRADE_KEY = "hr.employment.grade"


async def setup_organisation_ids(
    session: AsyncSession, actor: User, key: str = HR_SETUP_KEY
) -> set[str]:
    """Organisations where ``actor`` holds ``key`` organisation-wide.

    HR setup acts on anyone in the organisation, so only an ``ALL`` scope assignment
    counts; a department or self grant never reaches these routes.
    """
    from src.auth.access import effective_roles
    from src.auth.models import RoleAssignmentScope
    from src.auth.policy import _active_assignments

    held = {
        role.id
        for role in await effective_roles(session, actor)
        if any(permission.key == key for permission in role.permissions)
    }
    if not held:
        return set()
    return {
        grant.organisation_id
        for grant in await _active_assignments(session=session, user_id=actor.id)
        if grant.role_id in held and grant.scope == RoleAssignmentScope.ALL
    }


async def require_setup_organisation(
    session: AsyncSession,
    actor: User,
    *organisation_ids: str | None,
    key: str = HR_SETUP_KEY,
) -> None:
    """Refuse HR setup unless ``actor`` may act in every organisation it touches.

    Superusers keep every organisation. Anyone else needs a live assignment in each
    one (issue #1080). An action that names no organisation, such as the unassigned
    accounts list, is superuser only. Another organisation gets the same 404 as an
    unknown one, so existence does not leak.
    """
    if actor.is_superuser:
        return
    touched = [item for item in organisation_ids if item is not None]
    allowed = await setup_organisation_ids(session, actor, key)
    if not touched or not allowed:
        # No organisation to administer at all: plain refusal, no organisation hint.
        raise AppException("Administrator access required", 403)
    if any(item not in allowed for item in touched):
        raise AppException("Organisation not found", 404)


async def staff_organisation_id(
    session: AsyncSession, user_id: uuid.UUID
) -> str | None:
    """The organisation a staff member belongs to: employment first, then credential."""
    employment = await employment_for(session, user_id)
    if employment is not None:
        return employment.organisation_id
    credential = await session.get(StaffCredential, user_id)
    if credential is None:
        return None
    department = await session.get(Department, credential.department_id)
    return department.organisation_id if department else None


async def _policy_organisation_id(session: AsyncSession, key: str) -> str | None:
    """Approval policies keyed ``hr:<department>:<kind>`` belong to that department's organisation."""
    if not key.startswith("hr:"):
        return None
    department = await session.get(Department, key.split(":")[1])
    return department.organisation_id if department else None


async def card_for(session: AsyncSession, user: User) -> StaffCard:
    credential = await session.get(StaffCredential, user.id)
    if credential is None:
        raise AppException("No staff credential has been issued", 404)
    employment = await employment_for(session, user.id)
    department = await session.get(
        Department, employment.department_id if employment else credential.department_id
    )
    grade = await session.get(
        Grade,
        employment.grade_id
        if employment and employment.grade_id
        else credential.grade_id,
    )
    photo = (
        (await session.execute(select(UserImage).where(UserImage.user_id == user.id)))
        .scalars()
        .first()
    )
    photo_url = None
    if photo:
        if photo.object_key.startswith("/"):
            photo_url = photo.object_key
        else:
            from src.storage.service import StorageNotConfiguredError, storage_service

            try:
                photo_url = storage_service.presigned_download_url(photo.object_key)
            except StorageNotConfiguredError:
                photo_url = None
    status = "pending"
    if credential.revoked_at or (
        employment and employment.status != EmploymentStatus.ACTIVE
    ):
        status = "inactive"
    elif (
        user.is_active
        and auth_service.is_staff_eligible(user)
        and not user.registration_pending
        and employment
        and employment.status == EmploymentStatus.ACTIVE
        and department
        and grade
    ):
        status = "active"
    return StaffCard(
        email_verified=user.email_verified_at is not None,
        account_approved=not user.registration_pending,
        employment_ready=employment_complete(employment),
        issued_at=credential.created_at,
        user_id=user.id,
        number=credential.number,
        name=" ".join(
            filter(None, [user.first_name, user.middle_name, user.last_name])
        ),
        department=department.name if department else "",
        grade=grade.label if grade else "",
        photo=photo_url,
        status=status,
    )


async def list_staff(
    session: AsyncSession,
    organisation_id: str | None = None,
    *,
    unassigned: bool = False,
    user_id: uuid.UUID | None = None,
    limit: int | None = None,
    offset: int = 0,
) -> list[OrganisationStaffRow]:
    if unassigned and organisation_id is not None:
        raise AppException(
            "Unassigned accounts do not have an organisation context", 400
        )
    if (
        organisation_id is not None
        and await session.get(Organisation, organisation_id) is None
    ):
        raise AppException("Organisation not found", 404)
    ownership = select(EmploymentRecord.user_id).where(
        EmploymentRecord.organisation_id == organisation_id
    )
    credential_ownership = (
        select(StaffCredential.user_id)
        .join(Department, Department.id == StaffCredential.department_id)
        .where(Department.organisation_id == organisation_id)
    )
    filters: list[ColumnElement[bool]] = []
    if user_id is not None:
        filters.append(User.id == user_id)
    if unassigned:
        filters.append(~User.id.in_(select(EmploymentRecord.user_id)))
        filters.append(~User.id.in_(select(StaffCredential.user_id)))
    elif organisation_id is not None:
        filters.append(
            or_(
                User.id.in_(ownership),
                ~User.id.in_(select(EmploymentRecord.user_id))
                & User.id.in_(credential_ownership),
            )
        )
    page = (
        select(StaffCredential, User)
        .select_from(User)
        .outerjoin(StaffCredential, StaffCredential.user_id == User.id)
        .where(
            *filters,
            User.username != "admin",
            # Public accounts appear only once they ask for staff access.
            or_(
                User.registration_pending.is_(False),
                User.staff_access_requested_at.is_not(None),
            ),
        )
        .order_by(User.id)
        .offset(offset)
    )
    if limit is not None:
        page = page.limit(limit)
    rows = (await session.execute(page)).all()
    # Two batched lookups for the whole page instead of one pair per row.
    employments: dict[uuid.UUID, EmploymentRecord] = {}
    if rows:
        for record in (
            await session.execute(
                select(EmploymentRecord).where(
                    EmploymentRecord.user_id.in_([user.id for _, user in rows])
                )
            )
        ).scalars():
            employments.setdefault(record.user_id, record)
    department_ids = {
        credential.department_id
        for credential, user in rows
        if credential and user.id not in employments
    }
    departments: dict[str, Department] = {}
    if department_ids:
        departments = {
            d.id: d
            for d in (
                await session.execute(
                    select(Department).where(Department.id.in_(department_ids))
                )
            ).scalars()
        }
    # A grade counts only in its own department (the rule of require_ready): one
    # batched lookup of the department each stored grade belongs to.
    grade_ids = {
        grade_id
        for credential, user in rows
        for grade_id in (
            credential.grade_id if credential else None,
            employments[user.id].grade_id if user.id in employments else None,
        )
        if grade_id
    }
    grade_departments: dict[str, str] = {}
    if grade_ids:
        grade_departments = dict(
            (
                await session.execute(
                    select(Grade.id, Grade.department_id).where(Grade.id.in_(grade_ids))
                )
            )
            .tuples()
            .all()
        )
    result = []
    for credential, user in rows:
        employment = employments.get(user.id)
        own_department_id = (
            employment.department_id
            if employment
            else credential.department_id
            if credential
            else ""
        )
        shown_grade_id = next(
            (
                candidate
                for candidate in (
                    employment.grade_id if employment else None,
                    credential.grade_id if credential else None,
                )
                if candidate and grade_departments.get(candidate) == own_department_id
            ),
            "",
        )
        department = (
            departments.get(credential.department_id)
            or await department_for(session, credential.department_id)
            if credential and not employment
            else None
        )
        result.append(
            OrganisationStaffRow(
                organisation_id=employment.organisation_id
                if employment
                else department.organisation_id
                if department
                else None,
                registration_pending=user.registration_pending,
                user_id=user.id,
                email=user.email,
                name=user.full_name,
                number=credential.number if credential else "",
                department_id=employment.department_id
                if employment
                else credential.department_id
                if credential
                else "",
                grade_id=shown_grade_id,
                mailbox_ready=credential.mailbox_ready if credential else False,
                account_active=user.is_active,
                staff_approval_ready=identity_ready_for_approval(user),
                email_verified=user.email_verified_at is not None,
                employment_ready=employment_complete(employment),
                employment_status=employment.status if employment else None,
                employee_number=employment.employee_number if employment else None,
                employment_type=employment.employment_type if employment else None,
                start_date=employment.start_date if employment else None,
                continuous_service_date=employment.continuous_service_date
                if employment
                else None,
                probation_end_date=employment.probation_end_date
                if employment
                else None,
                probation_completed_date=employment.probation_completed_date
                if employment
                else None,
                service_details_source=employment.service_details_source
                if employment
                else None,
                supervisor_id=employment.supervisor_id if employment else None,
                status="inactive"
                if credential and credential.revoked_at
                else "ready"
                if employment_complete(employment)
                else "draft",
                version=staff_version(employment, credential),
            )
        )
    return result


async def roles_ended_by_transfer(
    session: AsyncSession, user_id: uuid.UUID, department_id: str
) -> list[uuid.UUID]:
    """Roles a department transfer would end for this person (#3307), for the console step-up check before the write. Empty when there is no transfer."""
    employment = await employment_for(session, user_id)
    if (
        employment is None
        or employment.department_id is None
        or employment.department_id == department_id
    ):
        return []
    return await auth_assignments.role_ids_ended_by_employment_end(
        session, user_id=user_id, organisation_id=employment.organisation_id
    )


async def role_ids_ended_by_offboarding(
    session: AsyncSession, user_id: uuid.UUID
) -> list[uuid.UUID]:
    """Every role an offboarding removes: all assignments of every organisation, and the legacy ``user_role`` links (#3344)."""
    from src.orm import Base

    link = Base.metadata.tables["user_role"]
    assigned = await session.scalars(
        select(UserRoleAssignment.role_id)
        .where(UserRoleAssignment.user_id == user_id)
        .distinct()
    )
    linked = await session.scalars(
        select(link.c.role_id).where(link.c.user_id == user_id)
    )
    return list({*assigned.all(), *linked.all()})


async def save_staff(
    session: AsyncSession,
    actor: User,
    user_id: uuid.UUID,
    body: StaffInput,
    *,
    commit: bool = True,
    claim_unassigned: bool = False,
    console_guard: ConsoleCheck,
) -> None:
    """Save the department, grade and credential.

    ``commit=False`` flushes only, so Add staff can commit once. ``claim_unassigned``
    lets an organisation's HR administrator place an account that has no
    organisation yet (the Add staff action, which also needs the other permissions);
    superuser accounts are never claimable.

    ``console_guard`` is called with the roles a department transfer would end,
    read under the user row lock and before any write (#3344)."""
    user = (
        (
            await session.execute(
                select(User).where(User.id == user_id).with_for_update()
            )
        )
        .scalars()
        .first()
    )
    if not user:
        raise AppException("User not found", 404)
    grade = await session.get(Grade, body.grade_id)
    if not grade or not grade.is_active or grade.department_id != body.department_id:
        raise AppException("Choose an active grade in this department", 400)
    department = await department_for(session, body.department_id)
    subject_organisation_id = await staff_organisation_id(session, user_id)
    if not actor.is_superuser and (
        (subject_organisation_id is None and not claim_unassigned) or user.is_superuser
    ):
        # An account with no organisation yet is only listed to platform
        # administrators (the unassigned list is superuser only), so claiming it
        # for an organisation stays theirs too; so does any superuser account.
        raise AppException("Administrator access required", 403)
    await require_setup_organisation(
        session, actor, department.organisation_id, subject_organisation_id
    )
    if (
        body.organisation_id is not None
        and department.organisation_id != body.organisation_id
    ):
        raise AppException("Department is outside the selected organisation", 400)
    credential = (
        await session.scalars(
            select(StaffCredential)
            .where(StaffCredential.user_id == user_id)
            .execution_options(populate_existing=True)
        )
    ).first()
    if credential and credential.revoked_at:
        raise AppException(
            "Offboarded credentials cannot be reactivated through onboarding", 409
        )
    await check_console_roles(
        console_guard,
        await roles_ended_by_transfer(session, user_id, body.department_id),
    )
    employment = (
        await session.scalars(
            select(EmploymentRecord)
            .where(EmploymentRecord.user_id == user_id)
            .execution_options(populate_existing=True)
        )
    ).first()
    # What is stored now, for the version check; a new record is not stored yet.
    stored_employment = employment
    # The last grade of somebody who is employed. A move on the Users page clears the
    # one of the employment; the credential still says that there was one, so the first
    # grade after a move needs the grade key like any other change of grade.
    last_grade_id = (
        employment.grade_id or (credential.grade_id if credential else None)
        if employment
        else None
    )
    department = await department_for(session, body.department_id)
    if employment and employment.organisation_id != department.organisation_id:
        raise AppException(
            "Cross-organisation employment transfers are not supported", 400
        )
    if employment is None:
        employment = EmploymentRecord(
            user_id=user_id,
            department_id=body.department_id,
            organisation_id=department.organisation_id,
        )
    # A department move re-assigns everything: the person's live roles in the
    # organisation end (the baseline SELF-scope staff role stays) and an
    # administrator re-grants at the destination. Same rule as the HR route
    # (#797). Organisation-wide roles end too (#1055), so a caller who is not a
    # superuser needs organisation-wide `hr.employment.manage` to move someone who
    # holds one, exactly as the HR employment route requires (#794, #3278).
    moved_department = (
        employment.department_id is not None
        and employment.department_id != body.department_id
    )
    if moved_department:
        # A department move has its own key (#3424, D3), at the destination.
        await require_organisation_permission(
            session,
            actor,
            employment.organisation_id,
            "hr.employment.transfer",
            body.department_id,
        )
        if (
            not actor.is_superuser
            and not await auth_assignments.has_organisation_wide_hr_authority(
                session, actor, employment.organisation_id
            )
            and await auth_assignments.holds_live_organisation_wide_assignment(
                session,
                user_id=user_id,
                organisation_id=employment.organisation_id,
            )
        ):
            raise AppException(
                "Moving someone who holds organisation-wide roles needs "
                "organisation-wide HR employment authority",
                403,
            )
    elif last_grade_id is not None and last_grade_id != body.grade_id:
        # Same department, another grade: its own key (#4134), at the department.
        await require_organisation_permission(
            session,
            actor,
            employment.organisation_id,
            HR_GRADE_KEY,
            body.department_id,
        )
    # After every permission check, so nobody without the right learns from a 409
    # that the person changed; on rows read fresh under the user lock, and before
    # the first write.
    if body.expected_version is not None and body.expected_version != staff_version(
        stored_employment, credential
    ):
        raise AppException(STALE_MESSAGE, 409)
    if not credential:
        credential = StaffCredential(
            user_id=user_id, department_id=body.department_id, grade_id=body.grade_id
        )
    credential.department_id, credential.grade_id = body.department_id, body.grade_id
    if body.mailbox_ready is not None:
        credential.mailbox_ready = body.mailbox_ready
    session.add(credential)
    if body.supervisor_id:
        supervisor = await employment_for(session, body.supervisor_id)
        if (
            body.supervisor_id == user_id
            or not supervisor
            or supervisor.department_id != body.department_id
            or supervisor.status != EmploymentStatus.ACTIVE
        ):
            raise AppException(
                "Supervisor must be another active employee in the department", 400
            )
    await validate_supervisor(
        session, body.supervisor_id, department.organisation_id, user_id
    )
    personnel_updates = body.model_dump(
        exclude_unset=True, exclude={"expected_version"}
    )
    # Existing onboarding blanks preserve verified commencement and identity fields.
    personnel_updates = {
        key: value
        for key, value in personnel_updates.items()
        if value is not None
        or key
        in {
            "continuous_service_date",
            "probation_end_date",
            "probation_completed_date",
            "service_details_source",
        }
    }
    await validate_service_facts(personnel_updates, employment)
    if moved_department:
        await auth_assignments.end_assignments_for_employment(
            session=session,
            user_id=user_id,
            organisation_id=employment.organisation_id,
            organisation_wide=True,
        )
    employment.department_id = body.department_id
    employment.grade_id = body.grade_id
    employment.position = grade.label
    employment.supervisor_id = body.supervisor_id
    employment.updated_at = utc_now()
    # Save verified fields independently; workflow readiness still requires all three.
    for field in ("employee_number", "employment_type", "start_date"):
        value = getattr(body, field)
        if value is not None:
            setattr(employment, field, value)
    for field in (
        "continuous_service_date",
        "probation_end_date",
        "probation_completed_date",
        "service_details_source",
    ):
        if field in body.model_fields_set:
            setattr(employment, field, getattr(body, field))
    session.add(employment)
    stage_setup_entry(
        session,
        actor_id=actor.id,
        subject_id=user_id,
        organisation_id=employment.organisation_id,
        action="staff.setup",
        details=body.model_dump(mode="json", exclude={"expected_version"}),
    )
    if commit:
        await session.commit()
    else:
        await session.flush()


async def save_grade(
    session: AsyncSession, actor: User, grade_id: str, body: GradeInput
) -> Grade:
    department = await session.get(Department, body.department_id)
    if department is None:
        raise AppException("Department not found", 404)
    await require_setup_organisation(session, actor, department.organisation_id)
    grade = await session.get(Grade, grade_id)
    if grade and grade.department_id != body.department_id:
        raise AppException("A grade cannot be moved between departments", 400)
    duplicate = await session.scalar(
        select(Grade.id).where(
            Grade.department_id == body.department_id,
            Grade.code == body.code,
            Grade.id != grade_id,
        )
    )
    if duplicate is not None:
        raise AppException("Grade code already exists in this department", 409)
    if grade is None:
        grade = Grade(id=grade_id, **body.model_dump())
    else:
        for key, value in body.model_dump().items():
            setattr(grade, key, value)
        grade.updated_at = utc_now()
    session.add(grade)
    stage_setup_entry(
        session,
        actor_id=actor.id,
        organisation_id=department.organisation_id,
        action="grade.update",
        details={"id": grade_id, **body.model_dump()},
    )
    try:
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        raise AppException(
            "Grade conflicts with the current department configuration", 409
        ) from exc
    await session.refresh(grade)
    return grade


STAFF_OFFBOARD_CLOSED = (
    "The owner deleted this account, and its staff access ended then. "
    "If the person was hired again since, give that employment an end date."
)

# Shown on the HR route instead of the auth route's last-superuser text (#1491): an HR
# manager must not learn that the target is the only superuser.
STAFF_OFFBOARD_CONFLICT = "Offboarding conflicts with the current account state. Ask an administrator to review it."


async def _left_to_end(session: AsyncSession, user_id: uuid.UUID) -> bool:
    """An employment that runs on after today, or that would keep the wipe waiting."""
    employment = await employment_for(session, user_id)
    return employment is not None and (
        employment.status != EmploymentStatus.TERMINATED
        or employment.end_date is None
        or employment.end_date > local_today()
    )


def _end_today(employment: EmploymentRecord) -> None:
    """Today is the last day, so a closed account can be wiped from tomorrow on: only a
    last day that has passed lets a deletion through (``require_no_live_employment``)."""
    last_day = max(local_today(), employment.start_date or local_today())
    if employment.end_date is None or employment.end_date > last_day:
        employment.end_date = last_day


async def offboard(
    session: AsyncSession,
    actor: User,
    user_id: uuid.UUID,
    *,
    token: str,
    console_guard: ConsoleCheck,
) -> None:
    if actor.id == user_id:
        raise AppException("Another administrator must offboard you", 400)
    # Existence and organisation scope first, without locks: a missing or out-of-scope
    # account is refused (404) before the caller waits on any superuser lock.
    if (
        await session.get(User, user_id) is None
        or await session.get(StaffCredential, user_id) is None
    ):
        raise AppException("Staff credential not found", 404)
    await require_setup_organisation(
        session,
        actor,
        await staff_organisation_id(session, user_id),
        key=HR_OFFBOARD_KEY,
    )
    # Row lock, user then employment: the same order as save_staff and the HR
    # employment PATCH, so two of them on one person cannot deadlock. The roles read
    # below are the ones this offboarding removes (#3344). The active superusers are
    # locked first, in id order, then the account row: the one global order, so two
    # offboardings of superusers cannot each hold their own row and wait for the other.
    from src.auth import superuser_invitation

    await superuser_invitation.lock_active_superusers(session)
    user = (
        await session.scalars(
            select(User)
            .where(User.id == user_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).first()
    credential = await session.get(StaffCredential, user_id, populate_existing=True)
    if not user or not credential:
        # Removed while this request waited for the locks.
        raise AppException("Staff credential not found", 404)
    # Employment second (after the user row), re-read from the database: the unlocked
    # pre-check cached a copy that HR may have changed while this request waited, and
    # every decision below must use the locked state.
    await session.execute(
        select(EmploymentRecord)
        .where(EmploymentRecord.user_id == user_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    await require_setup_organisation(
        session,
        actor,
        await staff_organisation_id(session, user_id),
        key=HR_OFFBOARD_KEY,
    )
    from src.auth import closures

    closed = await closures.pending(session, user_id) is not None
    if (
        closed
        and credential.revoked_at is not None
        and not await _left_to_end(session, user_id)
    ):
        # Not somebody hired again since: that access is still to be ended.
        raise AppException(STAFF_OFFBOARD_CLOSED, 409)
    if user.is_superuser:
        # Deactivating a superuser needs what PATCH /auth/users/{id} needs: a superuser
        # with an authenticator whose session passed two-step sign-in (#1491). Anyone
        # else gets the same generic 403.
        await superuser_invitation.require_superuser_session(
            session, actor, token=token
        )
    try:
        # The last active superuser cannot be offboarded (#1481).
        await superuser_invitation.guard_last_superuser(session, target=user)
    except LastSuperuserError as exc:
        raise AppException(STAFF_OFFBOARD_CONFLICT, 409) from exc
    await check_console_roles(
        console_guard, await role_ids_ended_by_offboarding(session, user_id)
    )
    user.is_active = False
    # Offboarding: the invitations this account sent stop working (ADR-0059).
    await superuser_invitation.close_for_inviter(session, user_id)
    credential.revoked_at = utc_now()
    employment = await employment_for(session, user_id)
    if employment:
        # Ends the person's roles in that organisation with audit entries, the
        # same as the HR route and the daily job (#797). The rows are deleted below.
        await employment_status.set_employment_status(
            session=session,
            employment=employment,
            status=EmploymentStatus.TERMINATED,
            organisation_wide=True,
            # Checked above: offboarding removes every role, a wider set than the
            # employment end alone.
            console_guard=TRUSTED,
        )
        if closed:
            _end_today(employment)
    await session.execute(delete(LoginSession).where(LoginSession.user_id == user_id))
    await session.execute(
        delete(UserRoleAssignment).where(UserRoleAssignment.user_id == user_id)
    )
    from src.orm import Base

    link = Base.metadata.tables["user_role"]
    await session.execute(delete(link).where(link.c.user_id == user_id))
    session.add(user)
    session.add(credential)
    stage_setup_entry(
        session,
        actor_id=actor.id,
        subject_id=user_id,
        organisation_id=employment.organisation_id if employment else None,
        action="staff.offboard",
        details={"external_accounts_require_verification": ["SURFACE", "wis2box"]},
    )
    await session.commit()


async def read_setup_grades(
    *, session: AsyncSession, current_user: User, organisation_id: str | None = None
) -> list[Grade]:
    await require_setup_organisation(session, current_user, organisation_id)
    statement = select(Grade).order_by(Grade.rank)
    if organisation_id is not None:
        if await session.get(Organisation, organisation_id) is None:
            raise AppException("Organisation not found", 404)
        statement = statement.join(
            Department, Department.id == Grade.department_id
        ).where(Department.organisation_id == organisation_id)
    return list((await session.execute(statement)).scalars().all())


async def read_setup_departments(
    *, session: AsyncSession, current_user: User, organisation_id: str | None = None
) -> list[Department]:
    """Department names for HR setup admins, without the roster.view filter.

    Needs ``hr.setup.manage`` for every organisation named, like the grades read.
    """
    await require_setup_organisation(session, current_user, organisation_id)
    statement = select(Department).order_by(Department.name)
    if organisation_id is not None:
        if await session.get(Organisation, organisation_id) is None:
            raise AppException("Organisation not found", 404)
        statement = statement.where(Department.organisation_id == organisation_id)
    return list((await session.execute(statement)).scalars().all())


async def read_setup_policies(
    *, session: AsyncSession, current_user: User, organisation_id: str | None = None
) -> list[ApprovalPolicy]:
    await require_setup_organisation(session, current_user, organisation_id)
    statement = select(ApprovalPolicy)
    if organisation_id is not None:
        if await session.get(Organisation, organisation_id) is None:
            raise AppException("Organisation not found", 404)
        departments = list(
            (
                await session.execute(
                    select(Department.id).where(
                        Department.organisation_id == organisation_id
                    )
                )
            )
            .scalars()
            .all()
        )
        statement = (
            statement.where(
                or_(
                    *(
                        ApprovalPolicy.key.startswith(
                            f"hr:{department_id}:", autoescape=True
                        )
                        for department_id in departments
                    )
                )
            )
            if departments
            else statement.where(false())
        )
    return list((await session.execute(statement)).scalars().all())


async def update_setup_policy(
    *,
    session: AsyncSession,
    current_user: User,
    key: str,
    body: PolicyInput,
    token: str,
) -> ApprovalPolicy:
    from src.baseline import policy_guard
    from src.exceptions import AppException

    organisation_id = await _policy_organisation_id(session, key)
    await require_setup_organisation(session, current_user, organisation_id)
    # Lock the row and read it fresh: a save running at the same moment must not
    # leave this one comparing against a value that is about to change (#4233).
    policy = (
        await session.execute(
            select(ApprovalPolicy)
            .where(ApprovalPolicy.key == key)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if policy is None:
        raise AppException("Policy not found", 404)
    flags = {
        "before_self": policy.allow_self_approval,
        "before_distinct": policy.require_distinct_approvers,
        "after_self": body.allow_self_approval,
        "after_distinct": body.require_distinct_approvers,
    }
    try:
        await policy_guard.require_to_weaken(
            session, current_user, token, organisation_id, **flags
        )
    except AppException as refused:
        # A refused attempt to weaken the policy is itself worth a record (#4233).
        # Commit it before the refusal goes out; nothing else was changed.
        stage_setup_entry(
            session,
            actor_id=current_user.id,
            organisation_id=organisation_id,
            action="approval.policy.refused",
            details={
                **policy_guard.audit_details(key, **flags),
                "refused_status": refused.status_code,
            },
        )
        await session.commit()
        raise
    for field, value in body.model_dump().items():
        setattr(policy, field, value)
    session.add(policy)
    stage_setup_entry(
        session,
        actor_id=current_user.id,
        organisation_id=organisation_id,
        action="approval.policy",
        details=policy_guard.audit_details(key, **flags),
    )
    await session.commit()
    await session.refresh(policy)
    return policy


def identity_ready_for_approval(user: User) -> bool:
    """Any active account can be approved; email verification is shown, not required."""
    return user.is_active


async def ensure_staff_access(
    session: AsyncSession, actor: User, user_id: uuid.UUID, organisation_id: str
) -> None:
    """Give the ordinary staff role (link and SELF assignment) in the organisation.

    Shared by approval and by Add staff for an account that is not pending. The
    person must be in live employment: a staff role an administrator deliberately
    ended is not restored for someone who has left (#3284)."""
    from src.auth.models import RoleAssignmentScope, UserRoleLink

    # Read the row fresh and locked: the object loaded earlier in this request may
    # predate a termination another administrator has since committed.
    employment = (
        (
            await session.execute(
                select(EmploymentRecord)
                .where(EmploymentRecord.user_id == user_id)
                .with_for_update()
                .execution_options(populate_existing=True)
            )
        )
        .scalars()
        .first()
    )
    if (
        employment is None
        or employment.status != EmploymentStatus.ACTIVE
        or employment.organisation_id != organisation_id
    ):
        raise AppException(
            "Staff access needs active employment in this organisation", 409
        )

    role = (
        (await session.execute(select(Role).where(Role.name == "staff")))
        .scalars()
        .first()
    )
    if role is None:
        raise AppException(
            "Configure the staff role before approving registrations", 409
        )
    if await session.get(UserRoleLink, (user_id, role.id)) is None:
        session.add(UserRoleLink(user_id=user_id, role_id=role.id))
    assignment = (
        (
            await session.execute(
                select(UserRoleAssignment).where(
                    UserRoleAssignment.user_id == user_id,
                    UserRoleAssignment.role_id == role.id,
                    UserRoleAssignment.organisation_id == organisation_id,
                    UserRoleAssignment.scope == RoleAssignmentScope.SELF,
                )
            )
        )
        .scalars()
        .first()
    )
    if assignment is None:
        assignment = UserRoleAssignment(
            user_id=user_id,
            role_id=role.id,
            scope=RoleAssignmentScope.SELF,
            organisation_id=organisation_id,
        )
        session.add(assignment)
        grant_action = "CREATE"
    else:
        grant_action = "UPDATE"
    # Explicit approval is independent of expired/revoked departmental grants.
    assignment.authority_assignment_id = None
    assignment.effective_from = utc_now()
    assignment.effective_to = None
    from src.audit import service as audit_service

    audit_service.set_actor(session, actor.id)
    await auth_service.audit_assignment(session, assignment, grant_action)


async def approve_registration(
    session: AsyncSession,
    actor: User,
    user_id: uuid.UUID,
    *,
    commit: bool = True,
) -> None:
    user = (
        (
            await session.execute(
                select(User).where(User.id == user_id).with_for_update()
            )
        )
        .scalars()
        .first()
    )
    if user is None:
        raise AppException("User not found", 404)
    await require_setup_organisation(
        session,
        actor,
        await staff_organisation_id(session, user_id),
        key=HR_APPROVE_REGISTRATION_KEY,
    )
    if not user.registration_pending:
        raise AppException("This registration has already been resolved", 409)
    employment = await employment_for(session, user_id)
    credential = await session.get(StaffCredential, user_id)
    if not identity_ready_for_approval(user):
        raise AppException(
            "The account must be active before approval",
            409,
        )
    grade = (
        await session.get(Grade, employment.grade_id)
        if employment and employment.grade_id
        else None
    )
    if (
        grade is None
        or not grade.is_active
        or not employment
        or grade.department_id != employment.department_id
        or employment.status != EmploymentStatus.ACTIVE
        or not credential
        or credential.revoked_at
    ):
        raise AppException(
            "Save an active department and grade in staff setup before approval", 409
        )
    await ensure_staff_access(session, actor, user_id, employment.organisation_id)
    user.registration_pending = False
    session.add(user)
    stage_setup_entry(
        session,
        actor_id=actor.id,
        subject_id=user_id,
        organisation_id=employment.organisation_id,
        action="registration.approved",
        details={
            "department_id": employment.department_id,
            "grade_id": employment.grade_id,
        },
    )
    if commit:
        await session.commit()
    else:
        await session.flush()
