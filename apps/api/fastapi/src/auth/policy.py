import logging
import uuid
import weakref
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Literal

from sqlalchemy import ColumnElement, exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import (
    Role,
    RoleAssignmentScope,
    User,
    UserRoleAssignment,
)
from src.auth.permissions import ORGANISATION_BOUND_KEYS, SCOPE_BOUNDED_KEYS
from src.exceptions import AuthorizationError
from src.utils.datetime import utc_now
from src.utils.timezones import local_today

logger = logging.getLogger(__name__)

# Baseline self-service role (leave, timesheets, own records); survives ended employment.
STAFF_ROLE = "staff"
# The account app's default role (ADR-0057): every person's own account, not a staff
# role, so ending employment never ends it, at any scope or as a plain link (#2361).
ACCOUNT_APP_ROLE = "account-member"

ERROR_PERMISSION_DENIED = "Insufficient permission for this operation"


async def _active_assignments(
    *, session: AsyncSession, user_id: uuid.UUID
) -> list[UserRoleAssignment]:
    return await active_assignments_of(session=session, user_ids=[user_id])


def assignment_in_effect_clause() -> ColumnElement[bool]:
    """SQL predicate: the employment and account gate for a role assignment.
    Shared by ``active_assignments_of`` and the role-holder listing (#2335)."""
    from src.auth.delegation import DEPARTMENT_AUTHORITY_ROLES
    from src.staff.models import EmploymentRecord, live_employment_clause

    # An employment record past its end date counts as ended, like a non-ACTIVE
    # status, so access stops on that date before the daily job runs (#797).
    today = local_today()
    live_appointment = exists(
        select(EmploymentRecord.id).where(
            EmploymentRecord.user_id == UserRoleAssignment.user_id,
            EmploymentRecord.organisation_id == UserRoleAssignment.organisation_id,
            EmploymentRecord.department_id == UserRoleAssignment.department_id,
            live_employment_clause(today),
            UserRoleAssignment.scope == RoleAssignmentScope.DEPARTMENT,
            UserRoleAssignment.user_id.in_(
                select(User.id).where(User.is_active.is_(True))
            ),
        )
    )
    # Ending employment ends every role scoped to that organisation (owner
    # decision 2026-10-28, #789). No employment record at all (organisation
    # administrators, platform staff) keeps the assignment; an ended record, or a
    # deactivated account, drops it. Every scope is gated, SELF included (SELF
    # approver roles are common); only the SELF-scope baseline staff role and the
    # account app's role stay (#2361), the latter only while the account is active.
    active_holder = UserRoleAssignment.user_id.in_(
        select(User.id).where(User.is_active.is_(True))
    )
    live_holder = (
        ~exists(
            select(EmploymentRecord.id).where(
                EmploymentRecord.user_id == UserRoleAssignment.user_id,
                EmploymentRecord.organisation_id == UserRoleAssignment.organisation_id,
            )
        )
        | exists(
            select(EmploymentRecord.id).where(
                EmploymentRecord.user_id == UserRoleAssignment.user_id,
                EmploymentRecord.organisation_id == UserRoleAssignment.organisation_id,
                live_employment_clause(today),
            )
        )
    ) & active_holder
    return (
        (
            UserRoleAssignment.role_id.in_(
                select(Role.id).where(Role.name == STAFF_ROLE)
            )
            & (UserRoleAssignment.scope == RoleAssignmentScope.SELF)
        )
        | (
            UserRoleAssignment.role_id.in_(
                select(Role.id).where(Role.name == ACCOUNT_APP_ROLE)
            )
            & active_holder
        )
        | live_holder
    ) & (
        ~UserRoleAssignment.role_id.in_(
            select(Role.id).where(Role.name.in_(DEPARTMENT_AUTHORITY_ROLES))
        )
        | live_appointment
    )


async def active_assignments_of(
    *, session: AsyncSession, user_ids: list[uuid.UUID]
) -> list[UserRoleAssignment]:
    """Live assignments of several accounts in one query (same gate as
    ``_active_assignments``, which is the one-account form)."""
    now = utc_now()
    result = await session.execute(
        select(UserRoleAssignment).where(
            UserRoleAssignment.user_id.in_(user_ids),
            assignment_in_effect_clause(),
            UserRoleAssignment.effective_from <= now,
            UserRoleAssignment.effective_to.is_(None)
            | (UserRoleAssignment.effective_to > now),
        )
    )
    from src.auth.delegation import valid_delegated_assignments

    return await valid_delegated_assignments(session, list(result.scalars().all()))


async def has_role_permission(
    *, session: AsyncSession, user: User, permission_key: str
) -> bool:
    """True when a role the user holds right now carries ``permission_key`` (ADR-0050).

    Resolved through ``access.all_scope_permission_keys``, never through
    ``user.roles`` or ``has_permission``: only live ALL-scope assignments count
    (``effective_from`` <= now < ``effective_to``, open-ended when null; an expired
    or not-yet-started one gives nothing), plus plain role links for roles the user
    never had an assignment for (a plain link cannot expire). SELF- and
    DEPARTMENT-scoped assignments give no staff key. A superuser has no implicit
    key: staff keys must be granted through a role. Organisation-bound keys are
    always False.
    """
    wanted = permission_key.strip().lower()
    if not user.is_active or wanted in ORGANISATION_BOUND_KEYS:
        return False
    from src.auth.access import all_scope_permission_keys

    return wanted in {
        key.lower() for key in await all_scope_permission_keys(session, user)
    }


def is_organisation_bound(*, user: User, permission_key: str) -> bool:
    """True (and logged) when the key is organisation-bound (ADR-0044).

    Organisation keys are resolved only through OrgContext and the organisation
    resolver, never by the global checks: those give superusers every key and
    let a staff role pass outside any organisation. The one place for the rule.
    """
    if permission_key.strip().lower() not in ORGANISATION_BOUND_KEYS:
        return False
    logger.warning(
        "Organisation-bound permission asked of a global check",
        extra={"user_id": str(user.id), "permission_key": permission_key},
    )
    return True


def _short_circuit(*, user: User, permission_key: str) -> bool | None:
    """The answers that need no role lookup: an organisation-bound key is denied, a
    superuser holds every global key. ``None`` means "look at the roles"."""
    if is_organisation_bound(user=user, permission_key=permission_key):
        return False
    if user.is_superuser:
        return True
    return None


# Roles a loaded user holds only through DEPARTMENT or SELF assignments (#4255), by
# ``id(user)``. They stay on ``user.roles`` for the scoped checks (HR, payroll,
# workflow read the assignment scope themselves) but never satisfy an
# organisation-wide key check. Filled by ``access.load_effective_roles``.
_SCOPED_ONLY_ROLE_IDS: dict[int, frozenset[uuid.UUID]] = {}


def note_scoped_only_roles(user: User, role_ids: Iterable[uuid.UUID]) -> None:
    ids = frozenset(role_ids)
    key = id(user)
    if not ids:
        _SCOPED_ONLY_ROLE_IDS.pop(key, None)
        return
    if key not in _SCOPED_ONLY_ROLE_IDS:
        weakref.finalize(user, _SCOPED_ONLY_ROLE_IDS.pop, key, None)
    _SCOPED_ONLY_ROLE_IDS[key] = ids


def _roles_grant(
    roles: Iterable[Role],
    permission_key: str,
    excluded_role_ids: frozenset[uuid.UUID] = frozenset(),
) -> bool:
    wanted = permission_key.strip().lower()
    return any(
        permission.key.lower() == wanted
        for role in roles
        if role.id not in excluded_role_ids
        for permission in role.permissions
    )


def _org_wide_grant(user: User, permission_key: str) -> bool:
    if permission_key.strip().lower() in SCOPE_BOUNDED_KEYS:
        return _roles_grant(user.roles, permission_key)
    return _roles_grant(
        user.roles,
        permission_key,
        _SCOPED_ONLY_ROLE_IDS.get(id(user), frozenset()),
    )


def has_permission(*, current_user: User, permission_key: str) -> bool:
    """Whether the user holds a global key through the roles loaded on the user.

    The synchronous form of ``can`` (no session, so no scope); the same decision.
    A role held only through DEPARTMENT or SELF assignments grants nothing here
    (#4255): scoped holders pass the scoped checks, never an organisation-wide key."""
    decided = _short_circuit(user=current_user, permission_key=permission_key)
    if decided is not None:
        return decided
    return _org_wide_grant(current_user, permission_key)


@dataclass(frozen=True)
class AccessScope:
    """Where a ``can`` question applies, below the organisation (ADR-0080 decision 5).

    ``department_id``: a department of ``organisation`` (HR assignment scope).
    ``target_user_id``: the person acted on; ``allow_self`` admits acting on oneself
    without an assignment. The kinds are exclusive: ``target_user_id`` names its own
    organisation through the target's employment record.
    """

    department_id: str | None = None
    target_user_id: uuid.UUID | None = None
    allow_self: bool = False


async def can(
    session: AsyncSession,
    user: User,
    key: str,
    *,
    organisation: str | None = None,
    scope: AccessScope | None = None,
    role_source: Literal["loaded", "effective"] = "loaded",
) -> bool:
    """The one internal access question: may ``user`` use staff key ``key`` here?

    Internal API of ``src.auth`` (ADR-0080, S1; plumbing for slice S3). The existing
    checks delegate to it where their answer is identical; routes keep using
    ``require_permission``, ``require_org_permission`` and friends. It decides:

    * no ``organisation``, no ``scope``: the user holds the global key
      (``has_permission``, ``has_effective_permission``). An organisation-bound key
      is always False and a superuser holds every global key. ``role_source`` says
      where the roles come from: ``loaded`` is ``user.roles``; ``effective`` is the
      live assignments plus plain links (``access.effective_roles``), for app-scoped
      users whose roles are not preloaded. The two sources are today's debt: S3
      leaves one.
    * ``scope.target_user_id``: the holder may act on that person (``can_act_on_user``):
      the key through a live assignment whose scope covers the target's employment.
    * ``organisation`` (a staff-directory organisation id): the key through a live
      assignment in that organisation that is organisation-wide, or department-scoped
      to ``scope.department_id`` (``require_organisation_permission``). Like that
      check it has never applied the organisation-bound guard; a superuser passes.

    Organisation-bound keys of membership grants are not decided here: they are
    resolved only by ``organisations.grants.effective_keys`` (ADR-0044).
    """
    if organisation is not None and scope is not None and scope.target_user_id:
        raise ValueError("organisation and scope.target_user_id are exclusive")
    if organisation is None and scope is not None and scope.department_id:
        raise ValueError("scope.department_id needs an organisation")
    if role_source == "effective" and (organisation is not None or scope is not None):
        raise ValueError(
            "role_source='effective' answers only the plain global question"
        )
    if organisation is None and scope is not None and scope.target_user_id is None:
        # A scope that names neither an organisation nor a target is a caller that
        # meant an organisation question and lost its organisation. Falling through
        # to the global key check would widen access, so it is refused (fail closed).
        return False

    if organisation is not None:
        if user.is_superuser:
            return True
        return await _organisation_assignment_grants(
            session=session,
            user=user,
            key=key,
            organisation_id=organisation,
            department_id=scope.department_id if scope else None,
        )

    decided = _short_circuit(user=user, permission_key=key)
    if decided is not None:
        return decided
    if role_source == "effective":
        from src.auth.access import effective_roles, org_wide_roles

        if key.strip().lower() in SCOPE_BOUNDED_KEYS:
            return _roles_grant(await effective_roles(session, user), key)
        return _roles_grant(await org_wide_roles(session, user), key)
    if scope is None or scope.target_user_id is None:
        return _org_wide_grant(user, key)
    # Acting on a person is the scoped question: the assignment's own scope decides
    # (``_may_act_on_target``), so a DEPARTMENT or SELF holder is still admitted here.
    if not _roles_grant(user.roles, key):
        return False
    return await _may_act_on_target(
        session=session,
        user=user,
        key=key,
        target_user_id=scope.target_user_id,
        allow_self=scope.allow_self,
    )


async def _organisation_assignment_grants(
    *,
    session: AsyncSession,
    user: User,
    key: str,
    organisation_id: str,
    department_id: str | None,
) -> bool:
    role_ids = {
        role.id
        for role in user.roles
        if any(p.key.lower() == key.lower() for p in role.permissions)
    }
    for assignment in await _active_assignments(session=session, user_id=user.id):
        if (
            assignment.organisation_id != organisation_id
            or assignment.role_id not in role_ids
        ):
            continue
        if assignment.scope == RoleAssignmentScope.ALL:
            return True
        if (
            department_id
            and assignment.scope == RoleAssignmentScope.DEPARTMENT
            and assignment.department_id == department_id
        ):
            return True
    return False


async def _may_act_on_target(
    *,
    session: AsyncSession,
    user: User,
    key: str,
    target_user_id: uuid.UUID,
    allow_self: bool,
) -> bool:
    if allow_self and user.id == target_user_id:
        return True
    role_ids_with_permission = {
        role.id
        for role in user.roles
        if any(permission.key.lower() == key.lower() for permission in role.permissions)
    }
    if not role_ids_with_permission:
        return False
    assignments = [
        assignment
        for assignment in await _active_assignments(session=session, user_id=user.id)
        if assignment.role_id in role_ids_with_permission
    ]
    return await _assignment_allows_target(
        session=session,
        assignments=assignments,
        current_user_id=user.id,
        target_user_id=target_user_id,
    )


def require_permission(*, current_user: User, permission_key: str) -> None:
    if not has_permission(current_user=current_user, permission_key=permission_key):
        logger.warning(
            "Permission denied",
            extra={"user_id": str(current_user.id), "permission_key": permission_key},
        )
        raise AuthorizationError(ERROR_PERMISSION_DENIED)


def require_any_permission(
    *, current_user: User, permission_keys: tuple[str, ...]
) -> None:
    """Allow the action when the user holds at least one of ``permission_keys``.

    Used where two areas of the staff desk share one read-only resource, such as the
    CAP and wxproducts areas sharing the GMS warning catalogue.
    """
    if any(
        has_permission(current_user=current_user, permission_key=key)
        for key in permission_keys
    ):
        return
    logger.warning(
        "Permission denied",
        extra={
            "user_id": str(current_user.id),
            "permission_key": ",".join(permission_keys),
        },
    )
    raise AuthorizationError(ERROR_PERMISSION_DENIED)


async def can_act_on_user(
    *,
    session: AsyncSession,
    current_user: User,
    target_user_id: uuid.UUID,
    permission_key: str,
    allow_self: bool = False,
) -> bool:
    return await can(
        session,
        current_user,
        permission_key,
        scope=AccessScope(target_user_id=target_user_id, allow_self=allow_self),
    )


async def approval_role_ids(
    session: AsyncSession, role_ids: set[uuid.UUID]
) -> set[uuid.UUID]:
    """Expand only the two equal departmental authority templates."""
    from src.auth.delegation import DEPARTMENT_AUTHORITY_ROLES

    result = await session.execute(
        select(Role.id).where(Role.name.in_(DEPARTMENT_AUTHORITY_ROLES))
    )
    equivalent_ids = set(result.scalars().all())
    if role_ids & equivalent_ids:
        return role_ids | equivalent_ids
    return role_ids


async def can_act_on_user_for_role(
    *,
    session: AsyncSession,
    current_user: User,
    target_user_id: uuid.UUID,
    required_role_id: uuid.UUID,
    allow_self: bool = False,
) -> bool:
    if current_user.is_superuser:
        return True
    if allow_self and current_user.id == target_user_id:
        return True
    required_role_ids = await approval_role_ids(session, {required_role_id})
    assignments = [
        assignment
        for assignment in await _active_assignments(
            session=session, user_id=current_user.id
        )
        if assignment.role_id in required_role_ids
    ]
    return await _assignment_allows_target(
        session=session,
        assignments=assignments,
        current_user_id=current_user.id,
        target_user_id=target_user_id,
    )


async def _assignment_allows_target(
    *,
    session: AsyncSession,
    assignments: list[UserRoleAssignment],
    current_user_id: uuid.UUID,
    target_user_id: uuid.UUID,
) -> bool:
    if not assignments:
        return False

    # Local import to avoid hard coupling auth package import graph.
    from src.staff.models import EmploymentRecord

    # Columns, not the loaded record: a check that is repeated under a lock must see a
    # transfer saved since this session first read the person.
    target_employment = (
        await session.execute(
            select(
                EmploymentRecord.organisation_id, EmploymentRecord.department_id
            ).where(EmploymentRecord.user_id == target_user_id)
        )
    ).first()
    if target_employment is None:
        return False
    for assignment in assignments:
        if assignment.organisation_id != target_employment.organisation_id:
            continue
        if assignment.scope == RoleAssignmentScope.ALL:
            return True
        if (
            assignment.scope == RoleAssignmentScope.SELF
            and current_user_id == target_user_id
        ):
            return True
        if (
            assignment.scope == RoleAssignmentScope.DEPARTMENT
            and assignment.department_id == target_employment.department_id
        ):
            return True
    return False
