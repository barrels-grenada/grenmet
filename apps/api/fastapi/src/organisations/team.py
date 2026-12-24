"""Team-management service for membership grants (ADR-0044, S3).

Reads and writes behind the ``/organisations/org/...`` grant routes. The rules
(self-grant refusal, expiry cap, the grantor holding the bundle and the product's
``team.manage``, retired-role revoke) live in ``grants.py`` and are not repeated
here. This module adds the read models (display names only, never emails),
conflict mapping, and the issued-grants review list. Functions flush; the router
commits and rolls back on error.
"""

import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from datetime import datetime

from sqlalchemy import func, select
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from src.auth.models import User
from src.exceptions import AppException
from src.organisations import grants, role_bundles
from src.organisations.dependencies import OrgContext
from src.organisations.exceptions import (
    GrantConflictError,
    MembershipNotFoundError,
)
from src.organisations.models import (
    GrantInactiveReason,
    Membership,
    MembershipGrant,
    MembershipRole,
    MembershipStatus,
)
from src.organisations.schemas import (
    GrantRevokePublic,
    MembershipGrantPublic,
    RoleBundlePublic,
    TeamCapabilitiesPublic,
    TeamMemberGrantPublic,
    TeamMemberListPublic,
    TeamMemberPublic,
)
from src.pagination import PaginationParams

logger = logging.getLogger(__name__)

# Postgres: unique_violation, deadlock_detected, serialization_failure. Any other
# integrity error is a bug, not a lost race: it surfaces as a 500.
_CONFLICT_SQLSTATES = frozenset({"23505", "40P01", "40001"})


def _sqlstate(exc: DBAPIError) -> str | None:
    orig = exc.orig
    for candidate in (orig, getattr(orig, "__cause__", None)):
        for attr in ("sqlstate", "pgcode"):
            code = getattr(candidate, attr, None)
            if isinstance(code, str):
                return code
    return None


@asynccontextmanager
async def conflicts_as_409(
    conflict: Callable[[], AppException] = GrantConflictError,
) -> AsyncIterator[None]:
    """Map lost races (unique violation, deadlock, serialization failure) to 409.
    ``conflict`` is the error raised, so a removal does not talk about roles."""
    try:
        yield
    except DBAPIError as exc:  # IntegrityError is a subclass
        state = _sqlstate(exc)
        if state in _CONFLICT_SQLSTATES:
            raise conflict() from None
        logger.error("Unexpected database error", extra={"sqlstate": state})
        raise


async def run_and_commit[T](
    session: AsyncSession,
    work: Awaitable[T],
    *,
    conflict: Callable[[], AppException] = GrantConflictError,
) -> T:
    """Await ``work`` and commit; lost races become 409 (``conflict``) and any
    ``AppException`` rolls the transaction back before it propagates."""
    try:
        async with conflicts_as_409(conflict):
            result = await work
            await session.commit()
    except AppException:
        await session.rollback()
        raise
    return result


def _name(user: User | None) -> str | None:
    if user is None:
        return None
    return user.full_name.strip() or "Member"


def _inactive_reason(inactive: bool) -> GrantInactiveReason | None:
    return GrantInactiveReason.GRANTER_INACTIVE if inactive else None


def _public(
    grant: MembershipGrant, member: User, granter: User | None, *, inactive: bool
) -> MembershipGrantPublic:
    return MembershipGrantPublic(
        id=grant.id,
        membership_id=grant.membership_id,
        member_name=_name(member) or "Member",
        role_key=grant.role_key,
        granted_by_name=_name(granter),
        granted_at=grant.granted_at,
        expires_at=grant.expires_at,
        revoked_at=grant.revoked_at,
        active=not inactive,
        inactive_reason=_inactive_reason(inactive),
    )


async def _active_membership(
    session: AsyncSession, organisation_id: str, membership_id: str
) -> Membership:
    membership = await session.scalar(
        select(Membership).where(
            Membership.id == membership_id,
            Membership.organisation_id == organisation_id,
            Membership.status == MembershipStatus.ACTIVE.value,
        )
    )
    if membership is None:
        raise MembershipNotFoundError()
    return membership


async def list_bundles(
    session: AsyncSession, context: OrgContext
) -> list[RoleBundlePublic]:
    """Bundles of the products the organisation is entitled to."""
    entitled = await grants.entitled_products(session, context.organisation_id)
    held = await grants.effective_keys(session, membership=context.membership)
    result: list[RoleBundlePublic] = []
    for role_key, keys in sorted(role_bundles.ROLE_BUNDLES.items()):
        products = {role_bundles.product_of_key(k) for k in keys}
        if not products <= entitled:
            continue
        label, description = role_bundles.bundle_copy(role_key)
        result.append(
            RoleBundlePublic(
                role_key=role_key,
                label=label,
                description=description,
                product=sorted(products)[0],
                permissions=sorted(keys),
                grantable=grants.may_change_bundle(context, keys, held),
                needs_two_step=role_key in grants.GRANT_ONLY_ROLES,
            )
        )
    return result


async def managed_products(session: AsyncSession, context: OrgContext) -> set[str]:
    """Products whose team-manage key the caller holds (owner and admin: every
    entitled product); a lead never reads another product's roles."""
    held = await grants.effective_keys(session, membership=context.membership)
    return {role_bundles.product_of_key(k) for k in held if k.endswith(".team.manage")}


async def my_capabilities(
    session: AsyncSession, context: OrgContext
) -> TeamCapabilitiesPublic:
    role = MembershipRole(context.membership.role)
    return TeamCapabilitiesPublic(
        role=role,
        managed_products=sorted(await managed_products(session, context)),
        is_admin_or_owner=role in (MembershipRole.OWNER, MembershipRole.ADMIN),
        can_scan_doors=await grants.has_org_permission(
            session, membership=context.membership, permission_key="events.door.scan"
        ),
    )


async def _giver_names(
    session: AsyncSession, grant_ids: list[str]
) -> dict[str, str | None]:
    """Display name of who gave each grant, in one query. A giver who no longer
    exists yields None; a removed member still resolves through their account."""
    if not grant_ids:
        return {}
    giver = aliased(User)
    rows = await session.execute(
        select(MembershipGrant.id, giver)
        .select_from(MembershipGrant)
        .outerjoin(giver, giver.id == MembershipGrant.granted_by)
        .where(MembershipGrant.id.in_(grant_ids))
    )
    return {gid: _name(by) for gid, by in rows.all()}


async def list_roster(
    session: AsyncSession, context: OrgContext, page: PaginationParams
) -> TeamMemberListPublic:
    """Active members with their live grants for the caller's managed products.

    Paginated in SQL; grants for the page come from one query. Display names
    only: no emails or other personal data."""
    products = await managed_products(session, context)
    where = (
        Membership.organisation_id == context.organisation_id,
        Membership.status == MembershipStatus.ACTIVE.value,
        User.is_active.is_(True),
    )
    total = await session.scalar(
        select(func.count())
        .select_from(Membership)
        .join(User, User.id == Membership.user_id)
        .where(*where)
    )
    rows = (
        await session.execute(
            select(Membership, User)
            .join(User, User.id == Membership.user_id)
            .where(*where)
            .order_by(User.first_name, User.last_name, Membership.id)
            .offset(page.skip)
            .limit(page.limit)
        )
    ).all()
    live = await grants.list_grants_for_memberships(
        session,
        organisation_id=context.organisation_id,
        membership_ids=[m.id for m, _ in rows],
        products=products,
    )
    live_ids = [g.id for page_grants in live.values() for g in page_grants]
    giver_names = await _giver_names(session, live_ids)
    inactive = await grants.inactive_grant_ids(
        session, organisation_id=context.organisation_id, grant_ids=live_ids
    )
    return TeamMemberListPublic(
        data=[
            TeamMemberPublic(
                membership_id=m.id,
                name=_name(u) or "Member",
                role=MembershipRole(m.role),
                is_self=u.id == context.user.id,
                grants=[
                    TeamMemberGrantPublic(
                        id=g.id,
                        role_key=g.role_key,
                        granted_by_name=giver_names.get(g.id),
                        granted_at=g.granted_at,
                        expires_at=g.expires_at,
                        active=g.id not in inactive,
                        inactive_reason=_inactive_reason(g.id in inactive),
                    )
                    for g in live[m.id]
                ],
            )
            for m, u in rows
        ],
        count=total or 0,
        page=page.page,
        size=page.size,
    )


async def list_member_grants(
    session: AsyncSession, context: OrgContext, *, membership_id: str
) -> list[MembershipGrantPublic]:
    await _active_membership(session, context.organisation_id, membership_id)
    products = await managed_products(session, context)
    live = await grants.list_grants(
        session,
        organisation_id=context.organisation_id,
        membership_id=membership_id,
        products=products,
    )
    return await _to_public(session, live, organisation_id=context.organisation_id)


async def _to_public(
    session: AsyncSession, rows: list[MembershipGrant], *, organisation_id: str
) -> list[MembershipGrantPublic]:
    """Attach display names (one query) and whether each granter still counts as an
    active member (one more query, #1501)."""
    if not rows:
        return []
    granter = aliased(User)
    names = await session.execute(
        select(MembershipGrant.id, User, granter)
        .join(Membership, Membership.id == MembershipGrant.membership_id)
        .join(User, User.id == Membership.user_id)
        .outerjoin(granter, granter.id == MembershipGrant.granted_by)
        .where(MembershipGrant.id.in_([r.id for r in rows]))
    )
    by_id = {gid: (member, by) for gid, member, by in names.all()}
    inactive = await grants.inactive_grant_ids(
        session, organisation_id=organisation_id, grant_ids=[r.id for r in rows]
    )
    return [_public(r, *by_id[r.id], inactive=r.id in inactive) for r in rows]


async def list_issued(
    session: AsyncSession, context: OrgContext, *, membership_id: str
) -> list[MembershipGrantPublic]:
    """Live grants issued by the person behind ``membership_id`` (any status), for
    admins reviewing a demoted member's handouts. Direct grants only: grants made
    by the people they granted to are not followed."""
    membership = await session.scalar(
        select(Membership).where(
            Membership.id == membership_id,
            Membership.organisation_id == context.organisation_id,
        )
    )
    if membership is None:
        raise MembershipNotFoundError()
    rows = await grants.list_issued_by(
        session, organisation_id=context.organisation_id, user_id=membership.user_id
    )
    return await _to_public(session, rows, organisation_id=context.organisation_id)


async def grant(
    session: AsyncSession,
    context: OrgContext,
    *,
    membership_id: str,
    role_key: str,
    expires_at: datetime | None,
    token: str | None = None,
) -> MembershipGrantPublic:
    async with conflicts_as_409():
        row = await grants.grant_role(
            session,
            context,
            membership_id=membership_id,
            role_key=role_key,
            expires_at=expires_at,
            token=token,
        )
    return (await _to_public(session, [row], organisation_id=context.organisation_id))[
        0
    ]


async def revoke(
    session: AsyncSession,
    context: OrgContext,
    *,
    grant_id: str,
    token: str | None = None,
) -> GrantRevokePublic:
    async with conflicts_as_409():
        result = await grants.revoke_grant_detailed(
            session, context, grant_id=grant_id, token=token
        )
    public = (
        await _to_public(
            session, [result.grant], organisation_id=context.organisation_id
        )
    )[0]
    return GrantRevokePublic(
        **public.model_dump(), cascaded_revocations=result.cascaded
    )
