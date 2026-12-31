"""Parking access given by a Barrels administrator, on the organisation's page.

A superuser sets what one member of an organisation may do in Barrels Parking: nothing,
attendant (``carpark-attendant``) or manager (``carpark-manager``). The same change gives
or takes away ``carpark-member``, without which only a superuser can sign in to the app.
Same rules as Ticketing's onboarding (ADR-0060):

* The grant names no granter: a superuser who is not a member could not support it
  (``grants._granter_is_active``). The history still names the administrator.
* Owners and admins hold every parking key through their role, so they take no grant;
  they only get the sign-in role.
* The new level replaces every parking role of theirs, ``carpark-team`` too. Less access,
  or the end of ``carpark-team``, also ends the parking roles this person gave to others,
  and the sign-in role of those who have no parking access left.
* ``carpark-member`` goes when no organisation gives the person parking access any more.

Functions flush; the router commits.
"""

import uuid
from collections.abc import Collection
from enum import StrEnum
from typing import NamedTuple

from sqlalchemy import exists, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.auth import app_connections, eligibility
from src.auth.email_verification import require_verified_or_admin_activated
from src.auth.models import Role, User, UserRoleLink
from src.auth.superuser_mfa import require_superuser_mfa
from src.exceptions import AppException, NotFoundError
from src.organisations import admin_members, grants
from src.organisations.exceptions import MembershipNotFoundError
from src.organisations.models import (
    Membership,
    MembershipGrant,
    MembershipRole,
    MembershipStatus,
    OrganisationApp,
    OrganisationStatus,
    PlatformOrganisation,
    new_grant_id,
)
from src.utils.datetime import utc_now

from .exceptions import CarparkConflictError

APP_KEY = "carpark"
APP_ROLE = "carpark-member"
TEAM_ROLE = "carpark-team"
POWER_ROLES = (MembershipRole.OWNER.value, MembershipRole.ADMIN.value)


class CarparkAccess(StrEnum):
    NONE = "none"
    ATTENDANT = "attendant"
    MANAGER = "manager"


class Held(NamedTuple):
    """What a member's own live parking roles give."""

    access: CarparkAccess
    #: ``carpark-team``: may give parking roles to others.
    gives_roles: bool


#: From more to less: the first one held counts.
_ROLE_OF = {
    CarparkAccess.MANAGER: "carpark-manager",
    CarparkAccess.ATTENDANT: "carpark-attendant",
}
_LEVELS = [CarparkAccess.NONE, CarparkAccess.ATTENDANT, CarparkAccess.MANAGER]
_PARKING_ROLES = MembershipGrant.role_key.startswith(f"{APP_KEY}-", autoescape=True)


async def has_parking(session: AsyncSession, organisation_id: str) -> bool:
    """Whether the organisation has the product; 404 when it does not exist."""
    if await session.get(PlatformOrganisation, organisation_id) is None:
        raise NotFoundError("Organisation not found")
    return APP_KEY in await grants.entitled_products(session, organisation_id)


async def _require_open(session: AsyncSession, organisation_id: str) -> None:
    """Access is given only in an active organisation that has the product."""
    if not await has_parking(session, organisation_id):
        raise CarparkConflictError(
            "Turn on Parking for this organisation first (App access on its page)."
        )
    organisation = await session.get(PlatformOrganisation, organisation_id)
    if (
        organisation is not None
        and organisation.status != OrganisationStatus.ACTIVE.value
    ):
        raise CarparkConflictError(
            "This organisation is suspended. Reactivate it first."
        )


async def access_of_members(
    session: AsyncSession, organisation_id: str, membership_ids: Collection[str]
) -> dict[str, Held]:
    """What each member's own roles give now. A role whose granter left gives nothing."""
    held = await grants.list_grants_for_memberships(
        session,
        organisation_id=organisation_id,
        membership_ids=membership_ids,
        products=[APP_KEY],
    )
    dead = await grants.inactive_grant_ids(
        session,
        organisation_id=organisation_id,
        grant_ids=[grant.id for rows in held.values() for grant in rows],
    )
    live = {
        membership_id: {g.role_key for g in rows if g.id not in dead}
        for membership_id, rows in held.items()
    }
    return {
        membership_id: Held(
            access=next(
                (access for access, key in _ROLE_OF.items() if key in roles),
                CarparkAccess.NONE,
            ),
            gives_roles=TEAM_ROLE in roles,
        )
        for membership_id, roles in live.items()
    }


async def set_access(
    session: AsyncSession,
    admin: User,
    organisation_id: str,
    membership_id: str,
    access: CarparkAccess,
    *,
    reason: str,
) -> tuple[Membership, User, CarparkAccess]:
    """Set what a member may do in Parking. Returns what their own role gives now."""
    require_superuser_mfa(admin)
    gives = access is not CarparkAccess.NONE
    if gives:
        await _require_open(session, organisation_id)
    else:
        await has_parking(session, organisation_id)  # 404 for no such organisation
    audit_service.set_actor(session, admin.id)
    await grants.lock_roster(session, organisation_id)
    membership = await session.scalar(
        select(Membership)
        .where(
            Membership.id == membership_id,
            Membership.organisation_id == organisation_id,
            Membership.status == MembershipStatus.ACTIVE.value,
        )
        .execution_options(populate_existing=True)
    )
    if membership is None:
        raise MembershipNotFoundError()
    user = await session.get(User, membership.user_id)
    if user is None or (gives and not user.is_active):
        raise CarparkConflictError("Inactive accounts cannot be given access")
    if gives:
        await require_verified_or_admin_activated(
            session, user, "receive a parking role"
        )
    power = membership.role in POWER_ROLES
    if power and not gives:
        raise CarparkConflictError(
            "Owners and admins can do everything in Parking through their role. "
            "Change their role to take it away."
        )
    before, gave_roles = (
        await access_of_members(session, organisation_id, [membership.id])
    )[membership.id]
    others: list[User] = []
    if not power:
        # The clean-up below must not reach their own role, so that one is made new.
        keeps = gives and access is before and not gave_roles
        await _swap(session, membership, access, keeps=keeps)
        less = _LEVELS.index(access) < _LEVELS.index(before)
        if less or gave_roles or not gives:
            had = await _role_holders(session, organisation_id)
            await grants.end_issued_transitively(
                session,
                organisation_id=organisation_id,
                seed_membership_ids=[membership.id],
                actor_id=admin.id,
                trigger="access_reduced",
                root=membership.id,
                products=[APP_KEY],
            )
            lost = had - await _role_holders(session, organisation_id) - {user.id}
            others = await _users(session, lost)
    for other in others:
        await _sync_sign_in(session, other, gives=False)
    sign_in_changed = await _sync_sign_in(session, user, gives=gives)
    now = before if power else access
    await audit_service.record_change(
        session,
        entity_type="platform_organisation",
        entity_id=organisation_id,
        record_type=admin_members.RECORD_TYPE,
        record_id=membership.id,
        action="parking_access",
        changes={
            "reason": (None, reason),
            "target_user_id": (None, str(membership.user_id)),
            "parking_access": (before.value, now.value),
            "parking_sign_in_changed": (None, sign_in_changed),
        },
        organisation_id=organisation_id,
    )
    await session.flush()
    return membership, user, now


async def _swap(
    session: AsyncSession,
    membership: Membership,
    access: CarparkAccess,
    *,
    keeps: bool,
) -> None:
    """Leave the member exactly the role of ``access``. Runs under the roster lock."""
    now = utc_now()
    held = await session.scalars(
        select(MembershipGrant).where(
            MembershipGrant.membership_id == membership.id,
            MembershipGrant.revoked_at.is_(None),
            _PARKING_ROLES,
        )
    )
    for grant in held.all():
        if keeps and grant.role_key == _ROLE_OF[access]:
            continue
        # A lapsed one still holds the unique slot; it ended at its own time.
        lapsed = grant.expires_at is not None and grant.expires_at <= now
        grant.revoked_at = grant.expires_at if lapsed else now
    await session.flush()
    if access is not CarparkAccess.NONE and not keeps:
        session.add(
            MembershipGrant(
                id=new_grant_id(),
                membership_id=membership.id,
                organisation_id=membership.organisation_id,
                role_key=_ROLE_OF[access],
                granted_by=None,
                granted_at=now,
                expires_at=None,
            )
        )
        await session.flush()


async def _role_holders(session: AsyncSession, organisation_id: str) -> set[uuid.UUID]:
    """The accounts that hold a parking role in the organisation."""
    held = await session.scalars(
        select(Membership.user_id)
        .join(MembershipGrant, MembershipGrant.membership_id == Membership.id)
        .where(
            Membership.organisation_id == organisation_id,
            MembershipGrant.revoked_at.is_(None),
            _PARKING_ROLES,
        )
    )
    return set(held)


async def _users(session: AsyncSession, ids: Collection[uuid.UUID]) -> list[User]:
    """In the order of their ids, so that two changes lock them in the same order."""
    if not ids:
        return []
    rows = await session.scalars(select(User).where(User.id.in_(ids)).order_by(User.id))
    return list(rows)


async def _has_access_anywhere(session: AsyncSession, user_id: uuid.UUID) -> bool:
    live_role = exists().where(
        MembershipGrant.membership_id == Membership.id,
        _PARKING_ROLES,
        MembershipGrant.revoked_at.is_(None),
        or_(
            MembershipGrant.expires_at.is_(None), MembershipGrant.expires_at > utc_now()
        ),
    )
    product = exists().where(
        OrganisationApp.organisation_id == Membership.organisation_id,
        OrganisationApp.app_key == APP_KEY,
        OrganisationApp.enabled.is_(True),
    )
    return bool(
        await session.scalar(
            select(
                exists().where(
                    Membership.user_id == user_id,
                    Membership.status == MembershipStatus.ACTIVE.value,
                    product,
                    or_(Membership.role.in_(POWER_ROLES), live_role),
                )
            )
        )
    )


async def _sync_sign_in(session: AsyncSession, user: User, *, gives: bool) -> bool:
    """Give the sign-in role, or take it when nothing is left to sign in for."""
    role_id = await session.scalar(select(Role.id).where(Role.name == APP_ROLE))
    if role_id is None:
        raise AppException("App roles are not seeded yet", 503)
    # One change of a person's role links at a time, across organisations.
    await session.execute(select(User.id).where(User.id == user.id).with_for_update())
    link = await session.get(UserRoleLink, (user.id, role_id), populate_existing=True)
    if gives:
        if link is not None:
            return False
        session.add(UserRoleLink(user_id=user.id, role_id=role_id))
        await session.flush()
        return True
    if link is None or await _has_access_anywhere(session, user.id):
        return False
    await session.delete(link)
    await session.flush()
    if not await can_sign_in(session, [user]):
        await app_connections.close_for_role(session, user_id=user.id, role_id=role_id)
    return True


async def add_member(
    session: AsyncSession,
    admin: User,
    organisation_id: str,
    *,
    user_id: uuid.UUID | None,
    email: str | None,
    access: CarparkAccess,
    reason: str,
) -> tuple[Membership, User, CarparkAccess]:
    """Add an existing account as a plain member and give it access, or do neither."""
    await _require_open(session, organisation_id)
    membership, _ = await admin_members.add(
        session,
        admin,
        organisation_id,
        user_id=user_id,
        email=email,
        role=MembershipRole.MEMBER,
        reason=reason,
    )
    return await set_access(
        session, admin, organisation_id, membership.id, access, reason=reason
    )


async def can_sign_in(session: AsyncSession, users: list[User]) -> set[uuid.UUID]:
    return await eligibility.eligible_user_ids_for_app(
        session=session, users=users, app_key=APP_KEY
    )
