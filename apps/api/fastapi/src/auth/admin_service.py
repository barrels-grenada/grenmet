"""Admin-zone logic for roles, plain role grants and the people list (ADR-0070).

Routers stay thin: admission, SQL listing and audit rows live here. Superuser-only
writes keep ``require_superuser_mfa`` in the router dependency.
"""

import re
import unicodedata
import uuid
from collections.abc import Sequence

from sqlalchemy import (
    DateTime,
    Select,
    String,
    Uuid,
    func,
    literal,
    or_,
    select,
    union_all,
)
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from src.audit import service as audit_service
from src.auth import assignments
from src.auth.admin_schemas import (
    AdminOrganisationOption,
    AdminPersonAssignment,
    AdminPersonDetail,
    AdminPersonOrganisation,
    AdminPersonPublic,
    AdminPersonRoleLink,
    AdminRoleHolder,
    AdminRolePublic,
    PersonStatus,
)
from src.auth.constants import (
    ERROR_INSUFFICIENT_PRIVILEGES,
    ERROR_ROLE_ASSIGNMENT_NOT_FOUND,
    ERROR_ROLE_NAME_RESERVED,
    ERROR_ROLE_NOT_FOUND,
    ERROR_USER_NOT_FOUND,
)
from src.auth.email_verification import require_verified_or_admin_activated
from src.auth.models import (
    Role,
    RoleAssignmentScope,
    User,
    UserRoleAssignment,
    UserRoleLink,
)
from src.auth.policy import (
    active_assignments_of,
    assignment_in_effect_clause,
    require_permission,
)
from src.auth.roles import ensure_role_deletable, new_permission
from src.auth.schemas import (
    PermissionCreate,
    RoleCreate,
    RoleUpdate,
    UserRoleAssignmentCreate,
)
from src.exceptions import AppException, AuthorizationError, NotFoundError
from src.feature_flags import service as flag_service
from src.feature_flags.keys import ADMIN_CONSOLE_ROLES
from src.organisations.models import (
    Membership,
    MembershipStatus,
    OrganisationStatus,
    PlatformOrganisation,
)
from src.utils.datetime import utc_now

PEOPLE_READ_PERMISSION = "user.read.all"
ROLE_HOLDERS_READ_PERMISSION = "auth.role_holders.read"
ROLE_ASSIGNMENTS_READ_PERMISSION = "auth.role_assignments.read"
#: Audit entity for admin console reads and writes; ids and counts only.
AUDIT_ENTITY = "admin_console"
#: What ``acting_role`` writes when the actor used no role. No role may have these names.
SUPERUSER_LABEL = "superuser"
NO_ROLE_LABEL = "none"
AUDIT_LABELS = frozenset({SUPERUSER_LABEL, NO_ROLE_LABEL})
_ACTING_AS_LENGTH = 100


async def console_roles_enabled(
    session: AsyncSession, user: User | None = None
) -> bool:
    """Whether the console-roles flag is on, for ``user`` when given, so a rollout by
    user list admits the same people here as ``AppDefinition.admits`` does."""
    return await flag_service.is_enabled(
        session, ADMIN_CONSOLE_ROLES, user_id=user.id if user is not None else None
    )


async def require_people_reader(session: AsyncSession, user: User) -> None:
    """Flag off: superusers only. Flag on: holders of ``user.read.all`` (a superuser
    holds every global key)."""
    if not await console_roles_enabled(session, user):
        if not user.is_superuser:
            raise AuthorizationError(ERROR_INSUFFICIENT_PRIVILEGES)
        return
    require_permission(current_user=user, permission_key=PEOPLE_READ_PERMISSION)


def acting_role(actor: User, key: str | None = None) -> str:
    """Who the actor was: ``superuser``, or the console roles that carry ``key``."""
    if actor.is_superuser:
        return SUPERUSER_LABEL
    names = sorted(
        role.name
        for role in actor.roles
        if key is None or any(p.key == key for p in role.permissions)
    )
    label = ",".join(names) or NO_ROLE_LABEL
    if len(label) <= _ACTING_AS_LENGTH:
        return label
    # Marked, so a name cut short never reads as a whole one.
    return label[: _ACTING_AS_LENGTH - 1] + "…"


async def _audit(
    session: AsyncSession,
    actor: User,
    *,
    action: str,
    entity_id: str,
    changes: dict[str, tuple[object, object]],
    acting_as: str | None = None,
) -> None:
    """Add one audit row to the open transaction; the caller commits once, so a
    failed audit write rolls the change back."""
    audit_service.set_actor(session, actor.id)
    changes = {"acting_as": (None, acting_as or acting_role(actor)), **changes}
    await audit_service.record_change(
        session,
        entity_type=AUDIT_ENTITY,
        entity_id=entity_id,
        record_type=AUDIT_ENTITY,
        record_id=entity_id,
        action=action,
        changes=changes,
    )


async def audit_people_read(
    session: AsyncSession,
    actor: User,
    *,
    key: str,
    entity_id: str,
    changes: dict[str, tuple[object, object]],
) -> None:
    """One ``people_read`` entry for a read that shows who has access (ids and counts
    only, never a person), then commit. ``key`` names the roles the actor used."""
    await _audit(
        session,
        actor,
        action="people_read",
        entity_id=entity_id,
        acting_as=acting_role(actor, key),
        changes=changes,
    )
    # commit: a read changes nothing else, so this saves only its audit entry
    await session.commit()


# Roles ----------------------------------------------------------------------


async def _role_public(
    session: AsyncSession, roles: Sequence[Role]
) -> list[AdminRolePublic]:
    """Holder count = plain links + assignments in effect: the same total the
    holders list returns (#2335). Deleting the role is stricter and also counts
    assignments that are not in effect."""
    ids = [role.id for role in roles]
    holders: dict[uuid.UUID, int] = {}
    if ids:
        now = utc_now()
        counts = (
            select(UserRoleLink.role_id.label("role_id"))
            .where(UserRoleLink.role_id.in_(ids))
            .union_all(
                select(UserRoleAssignment.role_id).where(
                    UserRoleAssignment.role_id.in_(ids),
                    UserRoleAssignment.effective_from <= now,
                    UserRoleAssignment.effective_to.is_(None)
                    | (UserRoleAssignment.effective_to > now),
                    assignment_in_effect_clause(),
                )
            )
            .subquery()
        )
        rows = await session.execute(
            select(counts.c.role_id, func.count()).group_by(counts.c.role_id)
        )
        holders = {row[0]: row[1] for row in rows.all()}
    return [
        AdminRolePublic(
            id=role.id,
            name=role.name,
            description=role.description,
            created_at=role.created_at,
            updated_at=role.updated_at,
            permission_keys=sorted(p.key for p in role.permissions),
            holder_count=holders.get(role.id, 0),
        )
        for role in roles
    ]


async def list_roles(
    session: AsyncSession, *, skip: int, limit: int
) -> tuple[list[AdminRolePublic], int]:
    total = await session.scalar(select(func.count()).select_from(Role)) or 0
    roles = (
        await session.scalars(
            select(Role)
            .options(selectinload(Role.permissions))
            .order_by(Role.name)
            .offset(skip)
            .limit(limit)
        )
    ).all()
    return await _role_public(session, roles), total


async def get_role(session: AsyncSession, role_id: uuid.UUID) -> AdminRolePublic:
    role = await session.scalar(
        select(Role).where(Role.id == role_id).options(selectinload(Role.permissions))
    )
    if role is None:
        raise NotFoundError(ERROR_ROLE_NOT_FOUND)
    return (await _role_public(session, [role]))[0]


def _reserved_role_names() -> frozenset[str]:
    """Names the code looks roles up by: seeded roles, app default roles, staff,
    department authority. A role with one of these names carries their meaning."""
    from src.auth.apps import all_apps
    from src.auth.delegation import DEPARTMENT_AUTHORITY_ROLES
    from src.auth.permissions import DEFAULT_ROLES
    from src.auth.policy import STAFF_ROLE

    names = {*DEFAULT_ROLES, STAFF_ROLE, *DEPARTMENT_AUTHORITY_ROLES}
    names.update(app.default_role for app in all_apps() if app.default_role)
    return frozenset(n.lower() for n in names)


def _is_reserved_role_name(name: str) -> bool:
    lowered = name.strip().lower()
    return lowered in _reserved_role_names() or lowered.startswith("console-")


def _require_not_an_audit_label(name: str) -> None:
    """Refuse, for superusers too, a role name the audit log writes as a label of its own.
    ``acting_as`` lists role names separated by commas, so each part is checked. Only
    ASCII letters and digits are compared, so case, spacing and invisible characters make no
    difference."""
    for part in unicodedata.normalize("NFKC", name).casefold().split(","):
        if re.sub(r"[^a-z0-9]", "", part) in AUDIT_LABELS:
            raise AppException(ERROR_ROLE_NAME_RESERVED, 400)


def _require_unreserved_name(actor: User, name: str | None) -> None:
    """A role name is a privilege: renaming a role to a name the code grants by
    (an app's default role, staff) would hand its keys to everyone who gets that name.
    Superusers define roles as before; key holders may not use a reserved name."""
    if not actor.is_superuser and name is not None and _is_reserved_role_name(name):
        raise AuthorizationError(ERROR_INSUFFICIENT_PRIVILEGES)


async def _require_not_notification_recipient(
    session: AsyncSession, actor: User, *names: str | None
) -> None:
    """Notification settings name their recipient roles, so a role name is also an
    address: creating, renaming or deleting a role with a name any setting lists would
    redirect or drop those notifications. Superusers define roles as before; key holders
    may not touch such a name (#3424 B3)."""
    wanted = {n.strip().lower() for n in names if n}
    if actor.is_superuser or not wanted:
        return
    from src.notifications.models import NotificationSetting

    rows = (
        await session.execute(select(NotificationSetting.recipient_roles))
    ).scalars()
    used = {str(r).strip().lower() for roles in rows for r in (roles or [])}
    if wanted & used:
        raise AuthorizationError(ERROR_INSUFFICIENT_PRIVILEGES)


async def create_role(
    session: AsyncSession, actor: User, role_in: RoleCreate
) -> uuid.UUID:
    _require_not_an_audit_label(role_in.name)
    _require_unreserved_name(actor, role_in.name)
    await _require_not_notification_recipient(session, actor, role_in.name)
    role = Role(**role_in.model_dump())
    session.add(role)
    await session.flush()
    await _audit(
        session,
        actor,
        action="role_create",
        entity_id=str(role.id),
        changes={"name": (None, role.name), "description": (None, role.description)},
    )
    role_id = role.id
    await session.commit()
    return role_id


async def update_role(
    session: AsyncSession, actor: User, role_id: uuid.UUID, role_in: RoleUpdate
) -> None:
    # Row lock and a fresh read: the old values in the entry are the stored ones, and
    # an edit queued behind a delete of the same role answers 404 (#2699).
    role = await session.get(
        Role, role_id, with_for_update=True, populate_existing=True
    )
    if role is None:
        raise NotFoundError(ERROR_ROLE_NOT_FOUND)
    if not actor.is_superuser and _is_reserved_role_name(role.name):
        raise AuthorizationError(ERROR_INSUFFICIENT_PRIVILEGES)
    # An unchanged name passes, so a role that already has such a name can be edited. The
    # console sends the name trimmed.
    if role_in.name is not None and role_in.name.strip() != role.name.strip():
        _require_not_an_audit_label(role_in.name)
    _require_unreserved_name(actor, role_in.name)
    await _require_not_notification_recipient(session, actor, role.name, role_in.name)
    changes: dict[str, tuple[object, object]] = {}
    for field, value in role_in.model_dump(exclude_unset=True).items():
        old = getattr(role, field)
        if value != old:
            changes[field] = (old, value)
            setattr(role, field, value)
    role.updated_at = utc_now()
    await session.flush()
    await _audit(
        session, actor, action="role_update", entity_id=str(role_id), changes=changes
    )
    await session.commit()


async def delete_role(session: AsyncSession, actor: User, role_id: uuid.UUID) -> None:
    # Row lock and a fresh read, held to the commit: a concurrent ``update_role``
    # waits, so the entry records the name and description that were deleted (#2699).
    role = await session.get(
        Role,
        role_id,
        options=[selectinload(Role.permissions)],
        with_for_update=True,
        populate_existing=True,
    )
    if role is None:
        raise NotFoundError(ERROR_ROLE_NOT_FOUND)
    if not actor.is_superuser and _is_reserved_role_name(role.name):
        raise AuthorizationError(ERROR_INSUFFICIENT_PRIVILEGES)
    await _require_not_notification_recipient(session, actor, role.name)
    await ensure_role_deletable(session, role_id)
    # Enough to rebuild the role definition from the entry (#2580); no holders,
    # because a role that anyone still holds is refused above.
    removed: dict[str, tuple[object, object]] = {
        "name": (role.name, None),
        "description": (role.description, None),
        "permission_keys": (sorted(p.key for p in role.permissions), None),
    }
    role.permissions.clear()
    await session.flush()
    await session.delete(role)
    await session.flush()
    await _audit(
        session,
        actor,
        action="role_delete",
        entity_id=str(role_id),
        changes=removed,
    )
    await session.commit()


# Permission catalogue ---------------------------------------------------------


async def create_permission(
    session: AsyncSession, actor: User, permission_in: PermissionCreate
) -> uuid.UUID:
    """Define a permission key and record it, in one transaction (#2699). The key is
    attached to no role here."""
    permission = new_permission(permission_in)
    session.add(permission)
    await session.flush()
    await _audit(
        session,
        actor,
        action="permission_create",
        entity_id=str(permission.id),
        changes={
            field: (None, getattr(permission, field))
            for field in ("key", "description", "action", "entity", "access")
        },
    )
    permission_id = permission.id
    await session.commit()
    return permission_id


# Plain role links -------------------------------------------------------------


async def _user_and_role(
    session: AsyncSession, user_id: uuid.UUID, role_id: uuid.UUID
) -> tuple[User, Role]:
    user = await session.get(User, user_id)
    if user is None:
        raise NotFoundError(ERROR_USER_NOT_FOUND)
    role = await session.get(Role, role_id)
    if role is None:
        raise NotFoundError(ERROR_ROLE_NOT_FOUND)
    return user, role


async def grant_role_link(
    session: AsyncSession, actor: User, *, user_id: uuid.UUID, role_id: uuid.UUID
) -> None:
    """Idempotent plain ``user_role`` link: no employment record or organisation
    needed (ADR-0070 section 1)."""
    target, role = await _user_and_role(session, user_id, role_id)
    if role.name == "hr-admin":
        raise AuthorizationError(
            "Use First HR administrator or give roles in Barrels HR."
        )
    if not target.is_active:
        raise AppException("The account is inactive", 400)
    await require_verified_or_admin_activated(session, target, "receive a console role")
    existing = await session.get(UserRoleLink, (user_id, role_id))
    if existing is None:
        session.add(UserRoleLink(user_id=user_id, role_id=role_id))
        await _audit(
            session,
            actor,
            action="role_grant",
            entity_id=str(user_id),
            changes={"role": (None, role.name)},
        )
        await session.commit()


async def revoke_role_link(
    session: AsyncSession, actor: User, *, user_id: uuid.UUID, role_id: uuid.UUID
) -> None:
    _, role = await _user_and_role(session, user_id, role_id)
    existing = await session.get(UserRoleLink, (user_id, role_id))
    if existing is not None:
        await session.delete(existing)
        await _audit(
            session,
            actor,
            action="role_revoke",
            entity_id=str(user_id),
            changes={"role": (role.name, None)},
        )
        await session.commit()


async def _hr_admins(session: AsyncSession, org_ids: list[str]) -> set[str]:
    """The organisations that have an HR administrator for the whole organisation."""
    from src.auth.delegation import valid_delegated_assignments

    now = utc_now()
    rows = await session.scalars(
        select(UserRoleAssignment).where(
            UserRoleAssignment.organisation_id.in_(org_ids),
            UserRoleAssignment.role_id.in_(
                select(Role.id).where(Role.name == "hr-admin")
            ),
            UserRoleAssignment.scope == RoleAssignmentScope.ALL,
            UserRoleAssignment.effective_from <= now,
            UserRoleAssignment.effective_to.is_(None)
            | (UserRoleAssignment.effective_to > now),
            assignment_in_effect_clause(),
        )
    )
    return {
        a.organisation_id
        for a in await valid_delegated_assignments(session, list(rows))
    }


async def appoint_first_hr_admin(
    session: AsyncSession, actor: User, organisation_id: str, user_id: uuid.UUID
) -> UserRoleAssignment:
    from src.auth.eligibility import is_staff_eligible
    from src.auth.email_verification import EmailNotVerifiedError
    from src.organisations import grants
    from src.staff.models import Organisation

    if actor.id == user_id:
        raise AuthorizationError("You cannot appoint yourself.")
    # The account first, as closing an account does, then the organisation.
    target = await grants.lock_user(session, user_id)
    # Serialize appointments before reading holders. NO KEY UPDATE leaves
    # foreign key checks by ordinary role writers free to take KEY SHARE.
    org = await session.get(
        PlatformOrganisation,
        organisation_id,
        with_for_update={"key_share": True},
        populate_existing=True,
    )
    if org is None:
        raise NotFoundError("Organisation not found")
    if org.status != OrganisationStatus.ACTIVE:
        raise AppException("This organisation is inactive.", 400)
    if await session.get(Organisation, organisation_id) is None:
        raise AppException("This organisation does not have HR.", 400)
    if await _hr_admins(session, [organisation_id]):
        conflict = AppException(
            "This organisation already has an HR administrator. Give roles in Barrels HR.",
            409,
        )
        conflict.extra = {"code": "hr_admin_exists"}
        raise conflict
    if not target.is_active:
        raise AppException("This account is closed or inactive.", 400)
    try:
        await require_verified_or_admin_activated(
            session, target, "receive a staff role"
        )
    except EmailNotVerifiedError as exc:
        exc.extra = {"code": exc.code}
        raise
    if not is_staff_eligible(target):
        raise AuthorizationError("This account is not ready for staff sign-in.")
    role_id = await session.scalar(select(Role.id).where(Role.name == "hr-admin"))
    if role_id is None:
        raise NotFoundError(ERROR_ROLE_NOT_FOUND)
    return await grant_assignment(
        session,
        actor,
        UserRoleAssignmentCreate(
            user_id=user_id,
            role_id=role_id,
            organisation_id=organisation_id,
            scope=RoleAssignmentScope.ALL,
        ),
        first=True,
    )


async def grant_assignment(
    session: AsyncSession,
    actor: User,
    assignment_in: UserRoleAssignmentCreate,
    *,
    first: bool = False,
) -> UserRoleAssignment:
    """Organisation assignment in any organisation, with its audit row, in one
    transaction (the service call only flushes)."""
    if (
        not first
        and await session.scalar(
            select(Role.name).where(Role.id == assignment_in.role_id)
        )
        == "hr-admin"
    ):
        raise AuthorizationError(
            "Use First HR administrator or give roles in Barrels HR."
        )
    audit_service.set_actor(session, actor.id)
    assignment = await assignments.create_user_role_assignment(
        session=session, assignment_in=assignment_in, current_user=None, commit=False
    )
    if first and assignment.id not in await active_assignment_ids(
        session, [assignment.user_id]
    ):
        raise AppException(
            "This person's employment has ended in this organisation.", 400
        )
    await _audit(
        session,
        actor,
        action="role_grant",
        entity_id=str(assignment.user_id),
        changes={
            "role_id": (None, str(assignment.role_id)),
            "organisation_id": (None, assignment.organisation_id),
        },
    )
    await session.commit()
    await session.refresh(assignment)
    return assignment


async def revoke_assignment(
    session: AsyncSession, actor: User, assignment_id: uuid.UUID
) -> None:
    assignment = await assignments.get_user_role_assignment(
        session=session, assignment_id=assignment_id
    )
    if assignment is None:
        raise NotFoundError(ERROR_ROLE_ASSIGNMENT_NOT_FOUND)
    user_id, role_id, org_id = (
        assignment.user_id,
        assignment.role_id,
        assignment.organisation_id,
    )
    await assignments.delete_user_role_assignment(
        session=session, db_assignment=assignment, commit=False
    )
    await _audit(
        session,
        actor,
        action="role_revoke",
        entity_id=str(user_id),
        changes={
            "role_id": (str(role_id), None),
            "organisation_id": (org_id, None),
        },
    )
    await session.commit()


async def active_assignment_ids(
    session: AsyncSession, user_ids: list[uuid.UUID]
) -> set[uuid.UUID]:
    """Ids of live assignments of these users, in one query."""
    if not user_ids:
        return set()
    live = await active_assignments_of(session=session, user_ids=user_ids)
    return {a.id for a in live}


# People ---------------------------------------------------------------------


def _escape_like(term: str) -> str:
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _people_statement(
    search: str | None, status: PersonStatus | None
) -> Select[tuple[User]]:
    statement = select(User)
    if search:
        pattern = f"%{_escape_like(search.strip().lower())}%"
        statement = statement.where(
            or_(
                func.lower(User.email).like(pattern, escape="\\"),
                func.lower(User.username).like(pattern, escape="\\"),
                func.lower(User.first_name).like(pattern, escape="\\"),
                func.lower(User.last_name).like(pattern, escape="\\"),
                func.lower(User.first_name + " " + User.last_name).like(
                    pattern, escape="\\"
                ),
            )
        )
    if status == "inactive":
        statement = statement.where(User.is_active.is_(False))
    elif status == "pending":
        statement = statement.where(
            User.is_active.is_(True), User.registration_pending.is_(True)
        )
    elif status == "active":
        statement = statement.where(
            User.is_active.is_(True), User.registration_pending.is_(False)
        )
    return statement


def _status(user: User) -> PersonStatus:
    if not user.is_active:
        return "inactive"
    return "pending" if user.registration_pending else "active"


async def _person_rows(
    session: AsyncSession, users: Sequence[User]
) -> list[AdminPersonPublic]:
    """Public rows for these users; organisations and roles come from batched queries."""
    ids = [user.id for user in users]
    organisations: dict[uuid.UUID, list[AdminPersonOrganisation]] = {}
    role_names: dict[uuid.UUID, set[str]] = {}
    if ids:
        member_rows = await session.execute(
            select(Membership, PlatformOrganisation.name)
            .join(
                PlatformOrganisation,
                PlatformOrganisation.id == Membership.organisation_id,
            )
            .where(
                Membership.user_id.in_(ids),
                Membership.status != MembershipStatus.REMOVED.value,
            )
            .order_by(PlatformOrganisation.name)
        )
        for membership, name in member_rows.all():
            organisations.setdefault(membership.user_id, []).append(
                AdminPersonOrganisation(
                    organisation_id=membership.organisation_id,
                    name=name,
                    membership_role=membership.role,
                    membership_status=membership.status,
                )
            )
        link_rows = await session.execute(
            select(UserRoleLink.user_id, Role.name)
            .join(Role, Role.id == UserRoleLink.role_id)
            .where(UserRoleLink.user_id.in_(ids))
        )
        live = await active_assignments_of(session=session, user_ids=ids)
        live_names: dict[uuid.UUID, str] = {}
        if live:
            for role_id, role_name in (
                await session.execute(
                    select(Role.id, Role.name).where(
                        Role.id.in_({a.role_id for a in live})
                    )
                )
            ).all():
                live_names[role_id] = role_name
        for user_id, name in link_rows.all():
            role_names.setdefault(user_id, set()).add(name)
        for assignment in live:
            role_names.setdefault(assignment.user_id, set()).add(
                live_names[assignment.role_id]
            )
    return [
        AdminPersonPublic(
            id=user.id,
            full_name=user.full_name,
            email=user.email,
            status=_status(user),
            is_superuser=user.is_superuser,
            organisations=organisations.get(user.id, []),
            role_names=sorted(role_names.get(user.id, set())),
            created_at=user.created_at,
            last_login_at=user.last_login_at,
        )
        for user in users
    ]


async def list_people(
    session: AsyncSession,
    actor: User,
    *,
    search: str | None,
    status: PersonStatus | None,
    skip: int,
    limit: int,
) -> tuple[list[AdminPersonPublic], int]:
    """People across every organisation. Search, count and paging run in SQL; the
    organisations and roles of the page are fetched in two batched queries."""
    base = _people_statement(search, status)
    total = await session.scalar(select(func.count()).select_from(base.subquery())) or 0
    users = (
        await session.scalars(
            base.order_by(User.created_at.desc(), User.id).offset(skip).limit(limit)
        )
    ).all()
    people = await _person_rows(session, users)
    # One entry per read: ids and counts only, never the search text or any person.
    await _audit(
        session,
        actor,
        action="people_read",
        entity_id="people",
        acting_as=acting_role(actor, PEOPLE_READ_PERMISSION),
        changes={
            "returned": (None, len(people)),
            "searched": (None, bool(search)),
        },
    )
    await session.commit()
    return people, total


async def get_person(
    session: AsyncSession, actor: User, user_id: uuid.UUID
) -> AdminPersonDetail:
    """One person: the list fields plus plain role links and live assignments.
    Audited as people_read with the person id (ids only)."""
    user = await session.get(User, user_id)
    if user is None:
        raise NotFoundError(ERROR_USER_NOT_FOUND)
    (row,) = await _person_rows(session, [user])
    links = (
        await session.execute(
            select(Role.id, Role.name)
            .join(UserRoleLink, UserRoleLink.role_id == Role.id)
            .where(UserRoleLink.user_id == user_id)
            .order_by(Role.name)
        )
    ).all()
    live = await active_assignments_of(session=session, user_ids=[user_id])
    role_names: dict[uuid.UUID, str] = {}
    org_names: dict[str, str] = {}
    if live:
        role_names = dict(
            (
                await session.execute(
                    select(Role.id, Role.name).where(
                        Role.id.in_({a.role_id for a in live})
                    )
                )
            )
            .tuples()
            .all()
        )
        org_names = dict(
            (
                await session.execute(
                    select(PlatformOrganisation.id, PlatformOrganisation.name).where(
                        PlatformOrganisation.id.in_({a.organisation_id for a in live})
                    )
                )
            )
            .tuples()
            .all()
        )
    detail = AdminPersonDetail(
        **row.model_dump(),
        role_links=[AdminPersonRoleLink(role_id=i, role_name=n) for i, n in links],
        assignments=[
            AdminPersonAssignment(
                id=a.id,
                role_id=a.role_id,
                role_name=role_names[a.role_id],
                organisation_id=a.organisation_id,
                organisation_name=org_names.get(a.organisation_id),
                since=a.effective_from,
            )
            for a in sorted(live, key=lambda a: a.effective_from)
        ],
    )
    await _audit(
        session,
        actor,
        action="people_read",
        entity_id=str(user_id),
        acting_as=acting_role(actor, PEOPLE_READ_PERMISSION),
        changes={"returned": (None, 1)},
    )
    await session.commit()
    return detail


async def list_role_holders(
    session: AsyncSession,
    actor: User,
    role_id: uuid.UUID,
    *,
    skip: int,
    limit: int,
) -> tuple[list[AdminRoleHolder], int]:
    """Holders of a role: plain links plus assignments in their effective window.
    Union, count and paging run in SQL; the organisation name is one join."""
    if await session.scalar(select(Role.id).where(Role.id == role_id)) is None:
        raise NotFoundError(ERROR_ROLE_NOT_FOUND)
    now = utc_now()
    links = select(
        UserRoleLink.user_id.label("user_id"),
        literal(None, type_=String).label("organisation_id"),
        literal(None, type_=Uuid).label("assignment_id"),
        literal(None, type_=DateTime).label("since"),
    ).where(UserRoleLink.role_id == role_id)
    assigned = select(
        UserRoleAssignment.user_id,
        UserRoleAssignment.organisation_id,
        UserRoleAssignment.id,
        UserRoleAssignment.effective_from,
    ).where(
        UserRoleAssignment.role_id == role_id,
        UserRoleAssignment.effective_from <= now,
        UserRoleAssignment.effective_to.is_(None)
        | (UserRoleAssignment.effective_to > now),
        # Same rule as active_assignments_of: ended employment is not in effect.
        assignment_in_effect_clause(),
    )
    held = union_all(links, assigned).subquery()
    total = await session.scalar(select(func.count()).select_from(held)) or 0
    rows = (
        await session.execute(
            select(
                User.id,
                User.first_name,
                User.last_name,
                User.email,
                held.c.organisation_id,
                PlatformOrganisation.name,
                held.c.assignment_id,
                held.c.since,
            )
            .select_from(held)
            .join(User, User.id == held.c.user_id)
            .outerjoin(
                PlatformOrganisation, PlatformOrganisation.id == held.c.organisation_id
            )
            .order_by(User.last_name, User.first_name, User.id, held.c.since)
            .offset(skip)
            .limit(limit)
        )
    ).all()
    holders = [
        AdminRoleHolder(
            user_id=uid,
            full_name=" ".join(p for p in (first, last) if p),
            email=email,
            organisation_id=org_id,
            organisation_name=org_name,
            assignment_id=aid,
            since=since,
        )
        for uid, first, last, email, org_id, org_name, aid, since in rows
    ]
    await audit_people_read(
        session,
        actor,
        key=ROLE_HOLDERS_READ_PERMISSION,
        entity_id=str(role_id),
        changes={"returned": (None, len(holders)), "role_holders": (None, True)},
    )
    return holders, total


async def list_organisation_options(
    session: AsyncSession,
    *,
    search: str | None,
    skip: int,
    limit: int,
    appointment: bool = False,
) -> tuple[list[AdminOrganisationOption], int]:
    """Organisation id and name for the grant picker, filtered and paged in SQL.
    Only organisations that have an HR employer row can take an assignment."""
    from src.staff.models import Organisation as HrOrganisation

    statement = select(PlatformOrganisation.id, PlatformOrganisation.name).where(
        PlatformOrganisation.id.in_(select(HrOrganisation.id))
    )
    if appointment:
        statement = statement.where(
            PlatformOrganisation.status == OrganisationStatus.ACTIVE
        )
    if search:
        pattern = f"%{_escape_like(search.strip().lower())}%"
        statement = statement.where(
            func.lower(PlatformOrganisation.name).like(pattern, escape="\\")
        )
    total = await session.scalar(select(func.count()).select_from(statement.subquery()))
    rows = (
        await session.execute(
            statement.order_by(PlatformOrganisation.name, PlatformOrganisation.id)
            .offset(skip)
            .limit(limit)
        )
    ).all()
    held = await _hr_admins(session, [i for i, _ in rows]) if appointment else None
    return [
        AdminOrganisationOption(
            id=i, name=n, has_hr_admin=i in held if held is not None else None
        )
        for i, n in rows
    ], total or 0
