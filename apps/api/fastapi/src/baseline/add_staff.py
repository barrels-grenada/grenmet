"""Add staff: find or create the account, save the department, grant roles, approve.

One action for what used to take three screens (employment, roles, approval), in
one transaction (#3237). Each step reuses its existing service; the caller must hold
the permissions of all three steps, and any role they cannot grant refuses the whole
action. Idempotent: a re-run updates the department and adds missing roles, and
never duplicates or re-emails when nothing changed.
"""

import uuid

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from src.audit.service import set_actor, stage_setup_entry
from src.auth import account_notices, app_service, assignments, staff_invitation
from src.auth.delegation import valid_delegated_assignments
from src.auth.models import Role, RoleAssignmentScope, User, UserRoleAssignment
from src.auth.organisation_scope import (
    DEPARTMENT_NOT_FOUND,
    require_organisation_permission,
)
from src.auth.policy import STAFF_ROLE, require_permission
from src.auth.schemas import UserRoleAssignmentCreate
from src.baseline import job_roles, role_scope, service, setup_hooks
from src.baseline.console_guard import ConsoleCheck
from src.baseline.schemas import StaffAddInput, StaffAddResult, StaffInput
from src.exceptions import AppException, NotFoundError
from src.feature_flags import service as flags
from src.feature_flags.releases import JOB_ROLES
from src.staff.models import (
    Department,
    EmploymentRecord,
    EmploymentStatus,
    Grade,
    Organisation,
)
from src.staff.service import employment_for
from src.utils.datetime import utc_now

#: The permission of each old step. Reused, never added to: employment write
#: (Users, "Assign to department"), account creation and role grant (the keys split
#: from user.manage, #3424) and staff approval. The first three are checked in the
#: department's organisation too.
REQUIRED_KEYS = (
    "hr.employment.manage",
    "user.accounts.create",
    "user.roles.assign",
    service.HR_SETUP_KEY,
    service.HR_APPROVE_REGISTRATION_KEY,
)


async def require_add_staff_permissions(
    session: AsyncSession, actor: User, organisation_id: str, department_id: str
) -> None:
    for key in REQUIRED_KEYS:
        require_permission(current_user=actor, permission_key=key)
    await service.require_setup_organisation(session, actor, organisation_id)
    await service.require_setup_organisation(
        session, actor, organisation_id, key=service.HR_APPROVE_REGISTRATION_KEY
    )
    for key in REQUIRED_KEYS[:3]:
        await require_organisation_permission(
            session, actor, organisation_id, key, department_id
        )


async def _roles(session: AsyncSession, role_ids: list[uuid.UUID]) -> list[Role]:
    unique = list(dict.fromkeys(role_ids))
    found = {
        role.id: role
        for role in (
            await session.scalars(
                select(Role)
                .where(Role.id.in_(unique))
                .options(selectinload(Role.permissions))
            )
        )
    }
    if len(found) != len(unique):
        raise AppException("Role not found", 404)
    return [found[role_id] for role_id in unique]


async def _find_or_create(
    session: AsyncSession, actor: User, body: StaffAddInput
) -> tuple[User, bool]:
    email = str(body.email).strip().lower()
    user = (
        await session.scalars(
            select(User)
            .where(func.lower(User.email) == email.lower())
            .with_for_update()
        )
    ).first()
    if body.expected_user_id is not None and (
        user is None or user.id != body.expected_user_id
    ):
        # The person's address changed since the list loaded: another account (or
        # none) sits at this email. Refuse before any write.
        raise AppException(
            "This person's details have changed since the page loaded. "
            "Reload and try again.",
            409,
        )
    if user is None:
        user = await app_service._create_member(
            session, email=email, first_name=body.first_name, last_name=body.last_name
        )
        return user, True
    if user.is_superuser or not user.is_active:
        raise AppException(
            "This account cannot be added as staff here: it is a platform or inactive account",
            409,
        )
    if (
        not actor.is_superuser
        and await service.staff_organisation_id(session, user.id) is None
    ):
        # Placing an account that has no organisation stays superuser-only: the
        # staff-access request names no organisation, so it cannot vouch for this one.
        raise AppException(
            "This person already has a Barrels account that is not placed in an "
            "organisation. Ask a platform administrator to place it.",
            409,
        )
    return user, False


async def _holds_live(
    session: AsyncSession,
    user_id: uuid.UUID,
    role_name: str,
    organisation_id: str,
    *,
    scope: RoleAssignmentScope = RoleAssignmentScope.SELF,
    department_id: str | None = None,
) -> bool:
    """Does the person hold this role in this scope right now? An assignment that
    has ended (or not yet begun), or is delegated from a source that no longer
    stands, does not count: a department move ends them."""
    now = utc_now()
    rows = (
        await session.scalars(
            select(UserRoleAssignment)
            .join(Role, Role.id == UserRoleAssignment.role_id)
            .where(
                UserRoleAssignment.user_id == user_id,
                Role.name == role_name,
                UserRoleAssignment.organisation_id == organisation_id,
                UserRoleAssignment.scope == scope,
                UserRoleAssignment.department_id == department_id
                if department_id is not None
                else UserRoleAssignment.department_id.is_(None),
                UserRoleAssignment.effective_from <= now,
                UserRoleAssignment.effective_to.is_(None)
                | (UserRoleAssignment.effective_to > now),
            )
        )
    ).all()
    # A delegated grant whose source is gone is not access: the resolver drops it.
    return bool(await valid_delegated_assignments(session, list(rows)))


async def _kept_supervisor(
    session: AsyncSession, before: EmploymentRecord | None, department_id: str
) -> uuid.UUID | None:
    """The existing supervisor, kept when the person stays in the department and the
    supervisor is still an active employee there; Add staff never clears it."""
    if (
        before is None
        or before.supervisor_id is None
        or before.department_id != department_id
    ):
        return None
    supervisor = await employment_for(session, before.supervisor_id)
    if (
        supervisor is None
        or supervisor.department_id != department_id
        or supervisor.status != EmploymentStatus.ACTIVE
    ):
        return None
    return before.supervisor_id


async def add_staff(
    session: AsyncSession,
    actor: User,
    body: StaffAddInput,
    *,
    console_guard: ConsoleCheck,
) -> StaffAddResult:
    department = await session.get(Department, body.department_id)
    # A missing department and one in another organisation answer the same.
    if department is None or (
        not actor.is_superuser
        and department.organisation_id
        not in await service.setup_organisation_ids(session, actor)
    ):
        raise NotFoundError(DEPARTMENT_NOT_FOUND)
    organisation_id = department.organisation_id
    if body.organisation_id is not None and body.organisation_id != organisation_id:
        raise AppException("Department is outside the selected organisation", 400)
    await require_add_staff_permissions(session, actor, organisation_id, department.id)
    job_roles_on = await flags.is_enabled(session, JOB_ROLES.key)
    try:
        job_lines: dict[uuid.UUID, uuid.UUID] = {}
        if body.suggestions_revision is not None or body.suggested_role_ids:
            if not job_roles_on:
                raise AppException(job_roles.STALE, 409)
            job_lines = await job_roles.reviewed_staff_lines(session, actor, body)
        roles = [
            role
            for role in await _roles(session, body.role_ids)
            if role.name != STAFF_ROLE  # approval grants the ordinary staff role
        ]
        if body.organisation_wide_role_ids:
            await _require_organisation_wide(session, actor, body)
            if body.suggested_role_ids is not None and not set(
                body.organisation_wide_role_ids
            ) <= set(body.suggested_role_ids):
                raise AppException(job_roles.STALE, 409)
        result = await _add(
            session, actor, body, department.name, roles, console_guard, job_lines
        )
        await session.commit()
    except IntegrityError as error:
        await session.rollback()
        raise AppException(
            "This person was added by someone else; retry", 409
        ) from error
    except BaseException:
        await session.rollback()
        raise
    return result


async def _invite(
    session: AsyncSession,
    actor: User,
    user: User,
    employment: EmploymentRecord,
    department_name: str,
    roles: list[str],
) -> None:
    """The invitation email, for somebody who is new in this organisation."""
    organisation = await session.get(Organisation, employment.organisation_id)
    grade = (
        await session.get(Grade, employment.grade_id) if employment.grade_id else None
    )
    assert organisation is not None  # the department belongs to it
    account_notices.notify_staff_invited(
        session,
        email=user.email,
        organisation=organisation.name,
        department=department_name,
        job=grade.label if grade else None,
        invited_by=actor.full_name or None,
        roles=tuple(roles),
        url=await staff_invitation.issue(
            session, user=user, actor=actor, organisation_id=organisation.id
        ),
    )


async def _require_organisation_wide(
    session: AsyncSession, actor: User, body: StaffAddInput
) -> None:
    """Only a superuser may give a role for the whole organisation, and only one that
    the ready-made list of this job marks that way (ADR-0055)."""
    asked = set(body.organisation_wide_role_ids)
    if not (
        actor.is_superuser
        and asked <= set(body.role_ids)
        and await flags.is_enabled(session, JOB_ROLES.key)
        and asked <= await job_roles.organisation_wide_role_ids(session, body.grade_id)
    ):
        raise AppException(
            "This job does not suggest these roles for the whole organisation. "
            "Reload and check again.",
            409,
        )


async def _add(
    session: AsyncSession,
    actor: User,
    body: StaffAddInput,
    department_name: str,
    roles: list[Role],
    console_guard: ConsoleCheck,
    job_lines: dict[uuid.UUID, uuid.UUID],
) -> StaffAddResult:
    user, created = await _find_or_create(session, actor, body)
    before = await employment_for(session, user.id)
    changed = (
        created
        or before is None
        or before.department_id != body.department_id
        or before.grade_id != body.grade_id
    )
    await service.save_staff(
        session,
        actor,
        user.id,
        StaffInput(
            department_id=body.department_id,
            grade_id=body.grade_id,
            supervisor_id=await _kept_supervisor(session, before, body.department_id),
            expected_version=body.expected_version,
        ),
        commit=False,
        claim_unassigned=True,
        console_guard=console_guard,
    )
    approved = False
    if user.registration_pending:
        await service.approve_registration(session, actor, user.id, commit=False)
        approved = changed = True
    employment = await employment_for(session, user.id)
    assert employment is not None  # save_staff just wrote it
    access_restored = False
    if not approved and not await _holds_live(
        session, user.id, STAFF_ROLE, employment.organisation_id
    ):
        # An existing account that is not pending still needs ordinary staff access.
        await service.ensure_staff_access(
            session, actor, user.id, employment.organisation_id
        )
        changed = access_restored = True
    granted: list[str] = []
    held: list[str] = []
    # Approval and audience roles keep their scope; HR and notifications name them
    # through setup_hooks, so baseline imports neither (#4255, ADR-0077).
    workflow_role_ids = await setup_hooks.scope_bound_role_ids(session, roles)
    for role in roles:
        scope = (
            RoleAssignmentScope.ALL  # checked by ``_require_organisation_wide``
            if role.id in body.organisation_wide_role_ids
            else role_scope.scope_for(role, workflow_role_ids)
        )
        department_scoped = scope == RoleAssignmentScope.DEPARTMENT
        if await _holds_live(
            session,
            user.id,
            role.name,
            employment.organisation_id,
            scope=scope,
            department_id=body.department_id if department_scoped else None,
        ) or (
            # An organisation-wide grant from before #3284 already covers the department.
            department_scoped
            and await _holds_live(
                session,
                user.id,
                role.name,
                employment.organisation_id,
                scope=RoleAssignmentScope.ALL,
            )
        ):
            held.append(role.name)
            continue
        await assignments.create_user_role_assignment(
            session=session,
            assignment_in=UserRoleAssignmentCreate(
                user_id=user.id,
                role_id=role.id,
                scope=scope,
                department_id=body.department_id if department_scoped else None,
                organisation_id=employment.organisation_id,
            ),
            current_user=actor,
            commit=False,
            grade_template_id=job_lines.get(role.id),
        )
        granted.append(role.name)
        changed = True
    set_actor(session, actor.id)
    stage_setup_entry(
        session,
        actor_id=actor.id,
        subject_id=user.id,
        organisation_id=employment.organisation_id,
        action="staff.added",
        details={
            "department_id": body.department_id,
            "grade_id": body.grade_id,
            "account_created": created,
            "approved": approved,
            "staff_access_restored": access_restored,
            "roles_granted": granted,
            "roles_already_held": held,
            **(
                {
                    "organisation_wide": [
                        role.name
                        for role in roles
                        if role.id in body.organisation_wide_role_ids
                    ]
                }
                if body.organisation_wide_role_ids
                else {}
            ),
        },
    )
    new_here = created or before is None or approved
    if new_here:
        await _invite(session, actor, user, employment, department_name, granted)
    elif changed:
        account_notices.notify_staff_added(
            session,
            email=user.email,
            department=department_name,
            roles=tuple(granted),
        )
    done = ["account created" if created else "account found"]
    done.append(f"placed in {department_name}")
    if approved:
        done.append("approved")
    if granted:
        done.append("roles granted: " + ", ".join(granted))
    if new_here:
        done.append(
            f"invitation sent, it works for {staff_invitation.LIFETIME_DAYS} days"
        )
    return StaffAddResult(
        user_id=user.id,
        email=user.email,
        account_created=created,
        approved=approved,
        department_id=body.department_id,
        grade_id=body.grade_id,
        roles_granted=granted,
        roles_already_held=held,
        email_sent=changed,
        message=", ".join(done).capitalize() + ".",
    )
