"""Live effective access and audited reviews. Reviews do not infer grants from titles."""

import logging
import uuid
from collections.abc import Collection

from fastapi.encoders import jsonable_encoder
from sqlalchemy import delete, exists, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from src.auth import app_connections
from src.auth.models import (
    AccessReview,
    Permission,
    Role,
    RoleAssignmentScope,
    RolePermissionLink,
    User,
    UserRoleAssignment,
    UserRoleLink,
)
from src.auth.policy import ACCOUNT_APP_ROLE, _active_assignments, require_permission
from src.auth.schemas import AccessReviewData as AccessReviewData
from src.auth.schemas import EffectiveAccess as EffectiveAccess
from src.auth.schemas import ReviewAssignment as ReviewAssignment
from src.auth.schemas import ReviewInput as ReviewInput
from src.auth.schemas import ReviewPublic as ReviewPublic
from src.exceptions import AppException

REVIEW_DECIDE_KEY = "auth.access_reviews.decide"
REVIEW_READ_KEY = "auth.access_reviews.read"


def require_admin(user: User) -> None:
    if not user.is_superuser:
        raise AppException("Administrator access required", 403)


def require_review_decider(user: User) -> None:
    """A superuser, or a holder of ``auth.access_reviews.decide`` (#3424 B3)."""
    require_permission(current_user=user, permission_key=REVIEW_DECIDE_KEY)


async def effective_roles(session: AsyncSession, user: User) -> list[Role]:
    from src.auth.delegation import DEPARTMENT_AUTHORITY_ROLES
    from src.staff.models import EmploymentRecord, live_employment_clause
    from src.utils.timezones import local_today

    active = await _active_assignments(session=session, user_id=user.id)
    ids = {a.role_id for a in active}
    # Preserve legacy grants only where there has never been a scoped assignment.
    legacy = await session.execute(
        select(UserRoleLink.role_id, Role.name)
        .join(Role, Role.id == UserRoleLink.role_id)
        .where(
            UserRoleLink.user_id == user.id,
            Role.name.not_in(DEPARTMENT_AUTHORITY_ROLES),
            ~exists(
                select(UserRoleAssignment.id).where(
                    UserRoleAssignment.user_id == user.id,
                    UserRoleAssignment.role_id == UserRoleLink.role_id,
                )
            ),
        )
    )
    # Ended employment (records exist, none ACTIVE) also ends old plain links (#789),
    # except the account app's role: every person keeps their own account (#2361).
    has_record = await session.scalar(
        select(EmploymentRecord.id).where(EmploymentRecord.user_id == user.id)
    )
    has_active = await session.scalar(
        select(EmploymentRecord.id).where(
            EmploymentRecord.user_id == user.id,
            live_employment_clause(local_today()),
        )
    )
    ended = bool(has_record and not has_active)
    ids.update(
        role_id
        for role_id, name in legacy.all()
        if not ended or name == ACCOUNT_APP_ROLE
    )
    if not ids:
        return []
    return list(
        (
            await session.execute(
                select(Role)
                .where(Role.id.in_(ids))
                .options(selectinload(Role.permissions))
            )
        )
        .scalars()
        .all()
    )


async def _scoped_only_role_ids(session: AsyncSession, user: User) -> set[uuid.UUID]:
    """Roles the user holds only through scoped (DEPARTMENT/SELF) live assignments,
    or whose ALL assignment is not live while a scoped history exists."""
    all_ids = {
        grant.role_id
        for grant in await _active_assignments(session=session, user_id=user.id)
        if grant.scope == RoleAssignmentScope.ALL
    }
    ever_assigned = set(
        await session.scalars(
            select(UserRoleAssignment.role_id).where(
                UserRoleAssignment.user_id == user.id
            )
        )
    )
    return ever_assigned - all_ids


async def org_wide_roles(session: AsyncSession, user: User) -> list[Role]:
    """Effective roles that may satisfy an organisation-wide key (#4255)."""
    excluded = await _scoped_only_role_ids(session, user)
    return [r for r in await effective_roles(session, user) if r.id not in excluded]


async def org_wide_permission_keys(session: AsyncSession, user: User) -> set[str]:
    """Lower-case keys the user holds organisation-wide (#4255): every key of the
    ALL or never-scoped roles, plus the scope-bounded keys of any effective role."""
    from src.auth.permissions import SCOPE_BOUNDED_KEYS

    keys = {
        p.key.lower()
        for role in await org_wide_roles(session, user)
        for p in role.permissions
    }
    keys |= {
        p.key.lower()
        for role in await effective_roles(session, user)
        for p in role.permissions
        if p.key.lower() in SCOPE_BOUNDED_KEYS
    }
    return keys


async def users_holding_org_wide_key(
    session: AsyncSession, user_ids: Collection[uuid.UUID], permission_key: str
) -> set[uuid.UUID]:
    """Which of ``user_ids`` ``has_permission`` accepts for a global key, in a few queries.

    The batched form of ``load_effective_roles`` plus ``has_permission`` for one key,
    for recipient lists: a live ALL assignment (or any live assignment for a
    scope-bounded key) of a role carrying the key, or an old role link with no
    assignment history, unless the employment ended; active accounts only. A superuser is not added here
    (``has_permission`` passes them without a role); the caller decides.
    """
    from src.auth.delegation import DEPARTMENT_AUTHORITY_ROLES
    from src.auth.permissions import ORGANISATION_BOUND_KEYS, SCOPE_BOUNDED_KEYS
    from src.auth.policy import active_assignments_of
    from src.staff.models import EmploymentRecord, live_employment_clause
    from src.utils.timezones import local_today

    wanted = permission_key.strip().lower()
    ids = list(user_ids)
    if not ids or wanted in ORGANISATION_BOUND_KEYS:
        return set()
    role_rows = await session.execute(
        select(Role.id, Role.name)
        .join(RolePermissionLink, RolePermissionLink.role_id == Role.id)
        .join(Permission, Permission.id == RolePermissionLink.permission_id)
        .where(func.lower(Permission.key) == wanted)
    )
    roles: dict[uuid.UUID, str] = {row[0]: row[1] for row in role_rows.all()}
    if not roles:
        return set()
    bounded = wanted in SCOPE_BOUNDED_KEYS
    holders = {
        grant.user_id
        for grant in await active_assignments_of(session=session, user_ids=ids)
        if grant.role_id in roles
        and (bounded or grant.scope == RoleAssignmentScope.ALL)
    }
    # Old links count only for a role the person never had an assignment for.
    links = await session.execute(
        select(UserRoleLink.user_id, UserRoleLink.role_id).where(
            UserRoleLink.user_id.in_(ids),
            UserRoleLink.role_id.in_(list(roles)),
            ~exists(
                select(UserRoleAssignment.id).where(
                    UserRoleAssignment.user_id == UserRoleLink.user_id,
                    UserRoleAssignment.role_id == UserRoleLink.role_id,
                )
            ),
        )
    )
    legacy = [
        (user_id, role_id)
        for user_id, role_id in links.all()
        if roles[role_id] not in DEPARTMENT_AUTHORITY_ROLES
    ]
    if legacy:
        legacy_ids = {user_id for user_id, _ in legacy}
        with_record = set(
            await session.scalars(
                select(EmploymentRecord.user_id).where(
                    EmploymentRecord.user_id.in_(legacy_ids)
                )
            )
        )
        with_live = set(
            await session.scalars(
                select(EmploymentRecord.user_id).where(
                    EmploymentRecord.user_id.in_(legacy_ids),
                    live_employment_clause(local_today()),
                )
            )
        )
        ended = with_record - with_live
        holders |= {
            user_id
            for user_id, role_id in legacy
            if user_id not in ended or roles[role_id] == ACCOUNT_APP_ROLE
        }
    if not holders:
        return set()
    # An inactive account cannot sign in, so it holds nothing.
    active = await session.scalars(
        select(User.id).where(User.id.in_(holders), User.is_active.is_(True))
    )
    return set(active)


async def load_effective_roles(session: AsyncSession, user: User) -> list[Role]:
    """Put the effective roles on ``user.roles`` and remember which are scoped-only,
    so ``has_permission`` refuses them for organisation-wide keys (#4255)."""
    from sqlalchemy.orm.attributes import set_committed_value

    from src.auth.policy import note_scoped_only_roles

    roles = await effective_roles(session, user)
    set_committed_value(user, "roles", roles)
    note_scoped_only_roles(user, await _scoped_only_role_ids(session, user))
    return roles


async def all_scope_permission_keys(session: AsyncSession, user: User) -> list[str]:
    """Project live ALL grants and unchanged, never-scoped legacy authority.

    Organisation-owned endpoints must still enforce their organisation boundary.
    """
    roles = await effective_roles(session, user)
    all_ids = {
        grant.role_id
        for grant in await _active_assignments(session=session, user_id=user.id)
        if grant.scope == RoleAssignmentScope.ALL
    }
    scoped_ids = set(
        await session.scalars(
            select(UserRoleAssignment.role_id).where(
                UserRoleAssignment.user_id == user.id
            )
        )
    )
    return sorted(
        {
            permission.key
            for role in roles
            if role.id in all_ids or role.id not in scoped_ids
            for permission in role.permissions
        }
    )


async def global_permission_keys(session: AsyncSession, user: User) -> list[str]:
    """Project preserved never-scoped legacy authority over shared definitions.

    An ALL assignment covers its organisation, not every employer's catalogue.
    effective_roles excludes canonical department authority without live grants.
    """
    roles = await effective_roles(session, user)
    scoped_ids = set(
        await session.scalars(
            select(UserRoleAssignment.role_id).where(
                UserRoleAssignment.user_id == user.id
            )
        )
    )
    return sorted(
        {
            permission.key
            for role in roles
            if role.id not in scoped_ids
            for permission in role.permissions
        }
    )


async def current(session: AsyncSession, user: User) -> EffectiveAccess:
    roles = await effective_roles(session, user)
    return EffectiveAccess(
        is_superuser=user.is_superuser,
        role_names=sorted(r.name for r in roles),
        permission_keys=sorted({p.key for r in roles for p in r.permissions}),
        all_scope_permission_keys=await all_scope_permission_keys(session, user),
        global_permission_keys=await global_permission_keys(session, user),
    )


async def read_reviews(session: AsyncSession, actor: User) -> AccessReviewData:
    """Every assignment, legacy link and past decision, for a superuser or a holder of
    ``auth.access_reviews.read`` (#3424 slice 3). Each read is audited as people_read,
    counts only, because it names people of every organisation (ADR-0070)."""
    from src.auth import admin_service

    require_permission(current_user=actor, permission_key=REVIEW_READ_KEY)
    rows = (
        await session.execute(
            select(UserRoleAssignment, User, Role)
            .join(User, User.id == UserRoleAssignment.user_id)
            .join(Role, Role.id == UserRoleAssignment.role_id)
            .options(selectinload(Role.permissions))
            .order_by(User.last_name, Role.name)
        )
    ).all()
    reviews = (
        (
            await session.execute(
                select(AccessReview).order_by(AccessReview.created_at.desc())
            )
        )
        .scalars()
        .all()
    )
    admins = (
        (await session.execute(select(User).where(User.is_superuser.is_(True))))
        .scalars()
        .all()
    )
    assignments = [
        ReviewAssignment(
            id=a.id,
            user_id=u.id,
            name=u.full_name,
            role=r.name,
            scope=a.scope.value,
            department_id=a.department_id,
            effective_from=a.effective_from,
            effective_to=a.effective_to,
            is_superuser=u.is_superuser,
            permissions=sorted(p.key for p in r.permissions),
        )
        for a, u, r in rows
    ]
    legacy_rows = (
        await session.execute(
            select(UserRoleLink, User, Role)
            .join(User, User.id == UserRoleLink.user_id)
            .join(Role, Role.id == UserRoleLink.role_id)
            .where(
                ~exists(
                    select(UserRoleAssignment.id).where(
                        UserRoleAssignment.user_id == UserRoleLink.user_id,
                        UserRoleAssignment.role_id == UserRoleLink.role_id,
                    )
                )
            )
            .options(selectinload(Role.permissions))
        )
    ).all()
    for link, user, role in legacy_rows:
        assignments.append(
            ReviewAssignment(
                id=uuid.uuid5(
                    uuid.NAMESPACE_URL, f"gaa-legacy:{link.user_id}:{link.role_id}"
                ),
                user_id=user.id,
                name=user.full_name,
                role=role.name,
                scope="LEGACY (unscoped)",
                department_id=None,
                effective_from=user.created_at,
                effective_to=None,
                is_superuser=user.is_superuser,
                permissions=sorted(p.key for p in role.permissions),
            )
        )
    data = AccessReviewData(
        assignments=assignments,
        reviews=[ReviewPublic.model_validate(r, from_attributes=True) for r in reviews],
        superusers=[u.username for u in admins],
    )
    await admin_service.audit_people_read(
        session,
        actor,
        key=REVIEW_READ_KEY,
        entity_id="access-reviews",
        changes={
            "returned": (None, len(assignments)),
            "decisions": (None, len(data.reviews)),
            "superusers": (None, len(data.superusers)),
        },
    )
    return data


async def _require_revoke_step_up(
    session: AsyncSession,
    actor: User,
    token: str,
    body: ReviewInput,
) -> None:
    """Revoking access needs a recent step-up (ADR-0070 section 3); retaining does not.

    No session is exempt: the GMS portal's access-review screen moved to the admin
    console (#2274), so a portal session cannot revoke here at all."""
    if body.decision != "REVOKE":
        return
    from src.auth import step_up

    if not actor.is_superuser:
        # ``require_step_up_on_console`` skips anyone who is not a superuser, so a
        # holder of the decide key would revoke with no step-up at all (#3424 B3).
        await step_up.require_step_up(session, actor, token)
    await step_up.require_step_up_on_console(session, actor, token, console_only=True)


async def review(
    session: AsyncSession,
    actor: User,
    assignment_id: uuid.UUID,
    body: ReviewInput,
    *,
    token: str,
) -> ReviewPublic:
    require_review_decider(actor)
    assignment = (
        (
            await session.execute(
                select(UserRoleAssignment)
                .where(UserRoleAssignment.id == assignment_id)
                .with_for_update()
            )
        )
        .scalars()
        .first()
    )
    if assignment is None:
        return await review_legacy(session, actor, assignment_id, body, token=token)
    if assignment.user_id == actor.id:
        raise AppException("Another administrator must review your access", 403)
    await _require_revoke_step_up(session, actor, token, body)
    reason = body.reason.strip()
    if len(reason) < 5:
        raise AppException("Provide a meaningful review reason", 422)
    role = (
        (
            await session.execute(
                select(Role)
                .where(Role.id == assignment.role_id)
                .options(selectinload(Role.permissions))
            )
        )
        .scalars()
        .first()
    )
    assignment_snapshot = {
        **{
            key: value
            for key, value in vars(assignment).items()
            if not key.startswith("_")
        },
        "role_name": role.name if role else None,
        "permission_keys": sorted(p.key for p in role.permissions) if role else [],
    }
    record = AccessReview(
        assignment_id=assignment.id,
        subject_id=assignment.user_id,
        reviewer_id=actor.id,
        decision=body.decision,
        reason=reason,
        snapshot=jsonable_encoder(assignment_snapshot),
    )
    session.add(record)
    if body.decision == "REVOKE":
        await session.delete(assignment)
        await session.flush()
        remaining = (
            await session.execute(
                select(UserRoleAssignment.id).where(
                    UserRoleAssignment.user_id == assignment.user_id,
                    UserRoleAssignment.role_id == assignment.role_id,
                )
            )
        ).first()
        if remaining is None:
            await session.execute(
                delete(UserRoleLink).where(
                    UserRoleLink.user_id == assignment.user_id,
                    UserRoleLink.role_id == assignment.role_id,
                )
            )
            await app_connections.close_for_role(
                session, user_id=assignment.user_id, role_id=assignment.role_id
            )
    await session.commit()
    logging.getLogger(__name__).info("access.review", extra={"actor_id": str(actor.id)})
    await session.refresh(record)
    return ReviewPublic.model_validate(record, from_attributes=True)


async def review_legacy(
    session: AsyncSession,
    actor: User,
    assignment_id: uuid.UUID,
    body: ReviewInput,
    *,
    token: str,
) -> ReviewPublic:
    require_review_decider(actor)
    links = (
        (
            await session.execute(
                select(UserRoleLink)
                .where(
                    ~exists(
                        select(UserRoleAssignment.id).where(
                            UserRoleAssignment.user_id == UserRoleLink.user_id,
                            UserRoleAssignment.role_id == UserRoleLink.role_id,
                        )
                    )
                )
                .with_for_update()
            )
        )
        .scalars()
        .all()
    )
    link = next(
        (
            item
            for item in links
            if uuid.uuid5(
                uuid.NAMESPACE_URL, f"gaa-legacy:{item.user_id}:{item.role_id}"
            )
            == assignment_id
        ),
        None,
    )
    if link is None:
        raise AppException("Assignment no longer exists; refresh the review", 409)
    if link.user_id == actor.id:
        raise AppException("Another administrator must review your access", 403)
    await _require_revoke_step_up(session, actor, token, body)
    if len(body.reason.strip()) < 5:
        raise AppException("Provide a meaningful review reason", 422)
    role = (
        (
            await session.execute(
                select(Role)
                .where(Role.id == link.role_id)
                .options(selectinload(Role.permissions))
            )
        )
        .scalars()
        .first()
    )
    record = AccessReview(
        assignment_id=assignment_id,
        subject_id=link.user_id,
        reviewer_id=actor.id,
        decision=body.decision,
        reason=body.reason.strip(),
        snapshot={
            "legacy": True,
            "role_id": str(link.role_id),
            "role_name": role.name if role else None,
            "permission_keys": sorted(p.key for p in role.permissions) if role else [],
            "user_id": str(link.user_id),
        },
    )
    session.add(record)
    if body.decision == "REVOKE":
        await session.delete(link)
    await session.commit()
    await session.refresh(record)
    logging.getLogger(__name__).info(
        "access.review.legacy",
        extra={"actor_id": str(actor.id), "subject_id": str(record.subject_id)},
    )
    return ReviewPublic.model_validate(record, from_attributes=True)
