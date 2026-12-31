"""Membership grants and the organisation-permission resolver (ADR-0044, S1).

``effective_keys`` is the only place organisation-bound permission keys are
resolved (``holds_key`` is the same rule as SQL, for a list of members; change both).
The global checks (``has_permission`` and friends) deny those keys on
purpose (``auth.policy.is_organisation_bound``); a member's keys come from:

* the implicit bundle of their ``MembershipRole`` (owner and admin hold every
  ordinary product key, excluding grant-only keys; member holds none),
* plus the bundles of their live ``org.membership_grant`` rows,
* intersected with the products the organisation is entitled to.

There is no superuser bypass: callers pass the member's own membership.

Lifecycle functions flush but never commit; the router owns the transaction. The
audit actor is the grantor, so grant history commits with the change.
"""

import logging
import uuid
from collections.abc import Collection, Iterable
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from typing import TYPE_CHECKING

from sqlalchemy import ColumnElement, and_, false, func, not_, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.auth.models import User
from src.auth.permissions import (
    ALL_PERMISSION_KEYS,
    DECLARED_PERMISSIONS,
    ORGANISATION_BOUND_KEYS,
)
from src.exceptions import AppException
from src.organisations import api_key_scopes, product_hooks, role_bundles
from src.organisations.exceptions import (
    GrantCascadeTooLargeError,
    GrantExpiryExceedsGrantorError,
    GrantExpiryInvalidError,
    GrantNotFoundError,
    GrantNotHeldError,
    MembershipNotFoundError,
    RoleAlreadyGrantedError,
    RoleBundleUnknownError,
    SelfGrantError,
)
from src.organisations.models import (
    Membership,
    MembershipGrant,
    MembershipRole,
    MembershipStatus,
    OrganisationApp,
    new_grant_id,
)
from src.utils.datetime import utc_now

if TYPE_CHECKING:
    from src.organisations.dependencies import OrgContext

logger = logging.getLogger(__name__)


#: Every organisation key a product owns: bound keys minus API-key scope aliases.
#: Scope aliases (``bookings.read`` ...) are bounded by the creator of an API key
#: (ADR-0029), not by a member's roles. Both sets are declared ones, so a
#: switched-off product's scopes never count as member grants (#2883).
_PRODUCT_KEYS: frozenset[str] = frozenset(
    ORGANISATION_BOUND_KEYS - set(api_key_scopes.declared_scopes())
)


GRANT_ONLY = frozenset(p.key for p in DECLARED_PERMISSIONS if p.grant_only)
#: Role bundles of grant-only keys. A bundle is wholly grant-only or wholly ordinary
#: (``test_grant_only_roles.py``): nobody could give a mixed one.
GRANT_ONLY_ROLES = frozenset(
    name for name, keys in role_bundles.ROLE_BUNDLES.items() if keys & GRANT_ONLY
)
_GRANT_ONLY_PRODUCTS = frozenset(role_bundles.product_of_key(k) for k in GRANT_ONLY)


def product_keys() -> frozenset[str]:
    return _PRODUCT_KEYS


def is_product_key(permission_key: str) -> bool:
    return permission_key in product_keys()


async def entitled_products(session: AsyncSession, organisation_id: str) -> set[str]:
    rows = await session.scalars(
        select(OrganisationApp.app_key).where(
            OrganisationApp.organisation_id == organisation_id,
            OrganisationApp.enabled.is_(True),
        )
    )
    return set(rows.all())


def _live(now: datetime) -> list[ColumnElement[bool]]:
    return [
        MembershipGrant.revoked_at.is_(None),
        or_(MembershipGrant.expires_at.is_(None), MembershipGrant.expires_at > now),
    ]


def _granter_is_active(organisation_id: str) -> ColumnElement[bool]:
    """A grant gives keys only while its granter is an active member of the organisation
    (#1496). Rows left by a deleted or removed granter are ignored even if still live.
    A grant with no granter (``granted_by`` NULL) is not affected."""
    return or_(
        MembershipGrant.granted_by.is_(None),
        MembershipGrant.granted_by.in_(
            select(Membership.user_id).where(
                Membership.organisation_id == organisation_id,
                Membership.status == MembershipStatus.ACTIVE.value,
            )
        ),
    )


async def effective_keys(
    session: AsyncSession, *, membership: Membership
) -> frozenset[str]:
    """The organisation keys ``membership`` holds now (empty unless it is active).

    The caller must have obtained ``membership`` through ``resolve_membership`` /
    ``OrgContext``: that is where a suspended organisation is refused; this
    function does not check the organisation's status."""
    return await _resolve(session, membership, membership.role)


async def granted_keys(
    session: AsyncSession, *, membership: Membership
) -> frozenset[str]:
    """Those of ``effective_keys`` that a role grant gives, so not what an owner or
    administrator holds without one. For a step that belongs to the people of one job,
    such as signing. An administrator can still give the role, unlike a grant-only one."""
    return await _resolve(session, membership, MembershipRole.MEMBER.value)


async def _resolve(
    session: AsyncSession, membership: Membership, role: str
) -> frozenset[str]:
    if membership.status != MembershipStatus.ACTIVE.value:
        return frozenset()
    role_keys = await session.scalars(
        select(MembershipGrant.role_key).where(
            MembershipGrant.membership_id == membership.id,
            MembershipGrant.organisation_id == membership.organisation_id,
            *_live(utc_now()),
            _granter_is_active(membership.organisation_id),
        )
    )
    keys = _keys_of(role, role_keys.all(), membership_id=membership.id)
    if not keys:
        return frozenset()
    entitled = await entitled_products(session, membership.organisation_id)
    return frozenset(k for k in keys if role_bundles.product_of_key(k) in entitled)


def _keys_of(role: str, role_keys: Iterable[str], *, membership_id: str) -> set[str]:
    """What a membership role and its live grants give, before the entitlement."""
    keys: set[str] = set()
    if role in (MembershipRole.OWNER.value, MembershipRole.ADMIN.value):
        keys |= product_keys() - GRANT_ONLY
    for role_key in role_keys:
        bundle = role_bundles.bundle_keys(role_key)
        if bundle is None:
            logger.warning(
                "Grant names a role bundle that no longer exists",
                extra={"membership_id": membership_id, "role_key": role_key},
            )
            continue
        keys |= bundle
    # Fail closed (ADR-0080, S1): only keys of the active catalogue resolve, so a key
    # left in a bundle by a module that is switched off in DOMAINS grants nothing.
    return keys & ALL_PERMISSION_KEYS


async def holders(
    session: AsyncSession, *, organisation_id: str, permission_keys: Collection[str]
) -> dict[uuid.UUID, frozenset[str]]:
    """The active members who hold any of the keys, with those they hold.

    The same answer as ``effective_keys`` for each member, from one query for the
    whole organisation. Members who hold none are left out."""
    entitled = await entitled_products(session, organisation_id)
    wanted = {
        key
        for key in permission_keys
        if is_product_key(key) and role_bundles.product_of_key(key) in entitled
    }
    if not wanted:
        return {}
    rows = await session.execute(
        select(
            Membership.id, Membership.user_id, Membership.role, MembershipGrant.role_key
        )
        .outerjoin(
            MembershipGrant,
            and_(
                MembershipGrant.membership_id == Membership.id,
                MembershipGrant.organisation_id == Membership.organisation_id,
                *_live(utc_now()),
                _granter_is_active(organisation_id),
            ),
        )
        .where(
            Membership.organisation_id == organisation_id,
            Membership.status == MembershipStatus.ACTIVE.value,
        )
    )
    members: dict[uuid.UUID, tuple[str, str, list[str]]] = {}
    for membership_id, user_id, role, role_key in rows.tuples():
        _, _, role_keys = members.setdefault(user_id, (membership_id, role, []))
        if role_key is not None:
            role_keys.append(role_key)
    held = {
        user_id: frozenset(
            wanted & _keys_of(role, role_keys, membership_id=membership_id)
        )
        for user_id, (membership_id, role, role_keys) in members.items()
    }
    return {user_id: keys for user_id, keys in held.items() if keys}


async def has_org_permission(
    session: AsyncSession, *, membership: Membership, permission_key: str
) -> bool:
    if not is_product_key(permission_key):
        return False
    return permission_key in await effective_keys(session, membership=membership)


def holds_key(*, organisation_id: str, permission_key: str) -> ColumnElement[bool]:
    """``has_org_permission`` as a condition on ``Membership``: the same rule for a
    whole list of members inside one query. A grant-only key is not held by being
    owner or administrator."""
    if not is_product_key(permission_key) or permission_key not in ALL_PERMISSION_KEYS:
        return false()
    role_keys = [
        role
        for role, keys in role_bundles.ROLE_BUNDLES.items()
        if permission_key in keys
    ]
    implicit = (
        false()
        if permission_key in GRANT_ONLY
        else Membership.role.in_(
            [MembershipRole.OWNER.value, MembershipRole.ADMIN.value]
        )
    )
    return and_(
        Membership.organisation_id == organisation_id,
        Membership.status == MembershipStatus.ACTIVE.value,
        select(OrganisationApp.app_key)
        .where(
            OrganisationApp.organisation_id == organisation_id,
            OrganisationApp.app_key == role_bundles.product_of_key(permission_key),
            OrganisationApp.enabled.is_(True),
        )
        .exists(),
        or_(
            implicit,
            Membership.id.in_(
                select(MembershipGrant.membership_id).where(
                    MembershipGrant.organisation_id == organisation_id,
                    MembershipGrant.role_key.in_(role_keys),
                    *_live(utc_now()),
                    _granter_is_active(organisation_id),
                )
            ),
        ),
    )


def required_keys(bundle: frozenset[str]) -> set[str]:
    return set(bundle) | {
        f"{role_bundles.product_of_key(key)}.team.manage" for key in bundle
    }


def _is_owner_session(context: OrgContext) -> bool:
    return context.role == MembershipRole.OWNER and context.session_app is None


def may_change_bundle(
    context: OrgContext, bundle: frozenset[str], held: frozenset[str]
) -> bool:
    """Grant-only roles require an owner, without giving the owner data access."""
    required = required_keys(bundle)
    if bundle & GRANT_ONLY:
        return (
            _is_owner_session(context)
            and bundle <= GRANT_ONLY
            and bundle <= ALL_PERMISSION_KEYS
            and required - GRANT_ONLY <= held
        )
    return required <= held


async def _require_may_change(
    session: AsyncSession,
    context: OrgContext,
    bundle: frozenset[str],
    token: str | None,
) -> None:
    held = await effective_keys(session, membership=context.membership)
    if not may_change_bundle(context, bundle, held):
        logger.warning(
            "Role change refused: grantor does not hold the bundle",
            extra={
                "user_id": str(context.user.id),
                "organisation_id": context.organisation_id,
            },
        )
        raise GrantNotHeldError()
    if bundle & GRANT_ONLY:
        await _require_two_step(session, context, token)


async def _require_two_step(
    session: AsyncSession, context: OrgContext, token: str | None
) -> None:
    from src.auth import privileged_mfa

    await privileged_mfa.require_mfa_session(session, context.user, token=token)


async def _expiry_ceiling(
    session: AsyncSession, membership: Membership, required: set[str]
) -> datetime | None:
    """Earliest moment the grantor stops holding ``required`` (``None`` = never).

    Owner and admin bundles are permanent. For each key the grantor relies on only
    through grants, the key lasts until its latest-expiring provider; a provider
    without expiry makes it permanent. The ceiling is the earliest such end."""
    if membership.role in (MembershipRole.OWNER.value, MembershipRole.ADMIN.value):
        return None
    # A grant from a granter who is no longer active gives no keys (effective_keys), so
    # it must not lengthen the grantor's own access either (#1501).
    rows = await session.execute(
        select(MembershipGrant.role_key, MembershipGrant.expires_at).where(
            MembershipGrant.membership_id == membership.id,
            MembershipGrant.organisation_id == membership.organisation_id,
            *_live(utc_now()),
            _granter_is_active(membership.organisation_id),
        )
    )
    grants_held = [
        (bundle, expires)
        for role_key, expires in rows.all()
        if (bundle := role_bundles.bundle_keys(role_key)) is not None
    ]
    ceiling: datetime | None = None
    for key in required:
        providers = [expires for bundle, expires in grants_held if key in bundle]
        if not providers or None in providers:
            continue  # permanent (or not held; _require_may_change refuses first)
        ends = max(e for e in providers if e is not None)
        ceiling = ends if ceiling is None else min(ceiling, ends)
    return ceiling


async def lock_roster(session: AsyncSession, organisation_id: str) -> None:
    """Lock every membership row of the organisation, in id order.

    Every change to an organisation's roles or grants takes this lock first, and
    then the rows it needs, so two such changes always lock in the same order and
    cannot deadlock (issue #528 L1). It serialises role and grant changes within one
    organisation only."""
    await session.execute(
        select(Membership.id)
        .where(Membership.organisation_id == organisation_id)
        .order_by(Membership.id)
        .with_for_update()
    )


async def _take_account_lock(session: AsyncSession, user_id: uuid.UUID) -> None:
    await session.execute(
        select(
            func.pg_advisory_xact_lock(
                func.hashtextextended(f"org-membership-user:{user_id}", 0)
            )
        )
    )


async def hold_accounts(session: AsyncSession, *user_ids: uuid.UUID) -> None:
    """Take the account lock of each of these people, in id order. A deletion that runs is
    waited for, and one that comes later waits for this transaction. For a write that
    reads a person's name or changes a record of theirs: before any row lock, because the
    deletion takes the account first and the person's records after it."""
    for user_id in sorted(set(user_ids)):
        await _take_account_lock(session, user_id)


async def refuse_deleted_account(session: AsyncSession, *user_ids: uuid.UUID) -> None:
    """For something a person saves about themselves (a photo, a signature, a name on a
    leaderboard, a profile, a form): wait for a deletion of the account that is running,
    and refuse when it went through. The same for a form that somebody files for another
    person: name both. Unlike ``lock_user`` it reads nothing else and leaves the loaded
    user and its roles alone."""
    from src.auth.utils import ANONYMISED_PASSWORD_MARKER

    await hold_accounts(session, *user_ids)
    deleted = await session.scalar(
        select(User.id)
        .where(
            User.id.in_(user_ids), User.hashed_password == ANONYMISED_PASSWORD_MARKER
        )
        .limit(1)
    )
    if deleted is not None:
        raise AppException("This account has been deleted", 409)


async def lock_user(
    session: AsyncSession, user_id: uuid.UUID, *, refuse_deleted: bool = True
) -> User:
    """Serialise on the ACCOUNT before any roster lock (#1523). Account deletion and
    every path that creates or reactivates a membership for a person take this first,
    so a membership can never appear between the deletion's read of the person's
    organisations and its roster locks (a roster lock is a row lock: it cannot stop a
    concurrent INSERT, but this lock can). A transaction-scoped advisory lock keyed on
    the user id, so it does not block unrelated writes to the user row; re-taking it in
    the same transaction is a no-op. Lock order everywhere: user, then rosters in id
    order, then rows. Returns the user refreshed after the lock; refuses an account
    that was anonymised while this call waited, unless ``refuse_deleted`` is false
    (account deletion itself, which treats a finished deletion as done)."""
    from src.auth.access import load_effective_roles
    from src.auth.service import is_anonymised

    await _take_account_lock(session, user_id)
    user = await session.scalar(
        select(User).where(User.id == user_id).execution_options(populate_existing=True)
    )
    if user is None:
        raise AppException("User not found", 404)
    if refuse_deleted and is_anonymised(user):
        raise AppException("This account has been deleted", 409)
    # populate_existing reset ``roles`` to the raw links (they include roles that
    # ended with employment); put the effective roles back before anyone checks
    # a permission on this object.
    await load_effective_roles(session, user)
    return user


async def lock_affected_rosters(session: AsyncSession, user_id: uuid.UUID) -> list[str]:
    """Lock the roster of every organisation an account is in, or has issued a live
    grant in, in organisation-id order (#1501). Account deletion calls this before it
    changes the account's memberships or grants, so its locks never run in the reverse
    order of an admin action or another deletion in the same organisations. The caller
    holds ``lock_user`` first (#1523), so no membership can be created for the account
    meanwhile and one read and one sorted pass are enough. Returns the organisation ids
    locked. The caller owns the transaction."""
    member_orgs = await session.scalars(
        select(Membership.organisation_id).where(Membership.user_id == user_id)
    )
    granted_orgs = await session.scalars(
        select(MembershipGrant.organisation_id).where(
            MembershipGrant.granted_by == user_id,
            *_live(utc_now()),
        )
    )
    organisation_ids = sorted(set(member_orgs.all()) | set(granted_orgs.all()))
    for organisation_id in organisation_ids:
        await lock_roster(session, organisation_id)
    return organisation_ids


async def ensure_default_grants(
    session: AsyncSession,
    *,
    organisation_id: str,
    membership_id: str | None = None,
) -> int:
    """Grant each product's default bundle (``role_bundles.DEFAULT_BUNDLES``) to the
    active members of ``organisation_id`` (or just ``membership_id``) when the
    organisation holds that product. Returns the number of grants written.

    Idempotent and system-made (``granted_by`` is empty, so no member's departure ends
    it). Written through the ORM, so each grant is audited like any other. A member who
    still has a row for the bundle is skipped, and the only row that survives is one an
    admin revoked (``revoke_all_for_membership`` deletes the live default rows when a
    member leaves), so an admin's removal sticks and a member who leaves and rejoins
    gets the bundle back. Flushes; the caller commits. The Bookings migration
    ``bookingsmembergrants20261211`` writes the same rows for existing members, and
    ``memberreadgrants20270106`` does the same for the Rewards and Contacts bundles."""
    written = 0
    now = utc_now()
    for app_key, role_key in role_bundles.DEFAULT_BUNDLES.items():
        has_row = (
            select(MembershipGrant.id)
            .where(
                MembershipGrant.membership_id == Membership.id,
                MembershipGrant.role_key == role_key,
            )
            .exists()
        )
        query = (
            select(Membership.id)
            .join(
                OrganisationApp,
                and_(
                    OrganisationApp.organisation_id == Membership.organisation_id,
                    OrganisationApp.app_key == app_key,
                    OrganisationApp.enabled.is_(True),
                ),
            )
            .where(
                Membership.organisation_id == organisation_id,
                Membership.status == MembershipStatus.ACTIVE.value,
                ~has_row,
            )
            .order_by(Membership.id)
        )
        if membership_id is not None:
            query = query.where(Membership.id == membership_id)
        for target in (await session.scalars(query)).all():
            # A savepoint per row: a join racing the app being switched on can write
            # the same grant first, and the unique index then refuses this one. That
            # is already the wanted state, so skip it instead of failing the request.
            try:
                async with session.begin_nested():
                    session.add(
                        MembershipGrant(
                            id=new_grant_id(),
                            membership_id=target,
                            organisation_id=organisation_id,
                            role_key=role_key,
                            granted_at=now,
                        )
                    )
                    await session.flush()
            except IntegrityError:
                continue
            written += 1
    return written


async def grant_role(
    session: AsyncSession,
    context: OrgContext,
    *,
    membership_id: str,
    role_key: str,
    expires_at: datetime | None = None,
    token: str | None = None,
) -> MembershipGrant:
    """Give a member a role bundle. ``expires_at`` is UTC; a timezone-aware value
    is converted, a naive one is taken as UTC. A grantor whose own keys expire
    cannot grant beyond that expiry, and nobody can grant themselves a role."""
    bundle = role_bundles.bundle_keys(role_key)
    if bundle is None:
        raise RoleBundleUnknownError(role_key)
    now = utc_now()
    if expires_at is not None and expires_at.tzinfo is not None:
        # Columns are naive UTC (utc_now); normalise aware input.
        expires_at = expires_at.astimezone(UTC).replace(tzinfo=None)
    if expires_at is not None and expires_at <= now:
        raise GrantExpiryInvalidError()
    audit_service.set_actor(session, context.user.id)
    await lock_roster(session, context.organisation_id)
    # Lock the target and the grantor rows (fixed order by id, so two grants cannot
    # deadlock). ``populate_existing`` refreshes the grantor's role and status, so a
    # grantor removed a moment ago cannot slip a grant past ``apply_removal``'s
    # ``revoke_issued_by``: removal holds the same row lock until it commits.
    locked = (
        await session.scalars(
            select(Membership)
            .where(
                Membership.id.in_([membership_id, context.membership.id]),
                Membership.organisation_id == context.organisation_id,
            )
            .order_by(Membership.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).all()
    rows = {m.id: m for m in locked}
    grantor = rows.get(context.membership.id)
    if grantor is None or grantor.status != MembershipStatus.ACTIVE.value:
        raise GrantNotHeldError()
    target = rows.get(membership_id)
    if target is None or target.status != MembershipStatus.ACTIVE.value:
        raise MembershipNotFoundError()
    if target.id == context.membership.id:
        raise SelfGrantError()
    await _require_may_change(
        session, replace(context, membership=grantor), bundle, token
    )
    ceiling = await _expiry_ceiling(session, context.membership, required_keys(bundle))
    if ceiling is not None and (expires_at is None or expires_at > ceiling):
        raise GrantExpiryExceedsGrantorError()

    existing = await session.scalar(
        select(MembershipGrant)
        .where(
            MembershipGrant.membership_id == target.id,
            MembershipGrant.role_key == role_key,
            MembershipGrant.revoked_at.is_(None),
        )
        .with_for_update()
    )
    if existing is not None:
        if existing.expires_at is None or existing.expires_at > now:
            raise RoleAlreadyGrantedError()
        # A lapsed grant still holds the unique slot (the partial index looks at
        # revoked_at only), so close it at its real end, not now, and keep it as
        # history before inserting the fresh row.
        existing.revoked_at = existing.expires_at
        await session.flush()

    grant = MembershipGrant(
        id=new_grant_id(),
        membership_id=target.id,
        organisation_id=context.organisation_id,
        role_key=role_key,
        granted_by=context.user.id,
        granted_at=now,
        expires_at=expires_at,
    )
    session.add(grant)
    try:
        async with session.begin_nested():
            await session.flush()
    except IntegrityError:
        raise RoleAlreadyGrantedError() from None
    return grant


#: Most grants one explicit revoke may end through the cascade. Above this the revoke
#: is refused with 409 and nothing is ended, so one click cannot empty an organisation
#: by accident. Removal and demotion are not capped (issue #951): ending a person's
#: access must always complete, so they cascade in full, flushing every
#: ``CASCADE_FLUSH_BATCH`` ends inside their one transaction.
MAX_CASCADE_GRANTS = 200
CASCADE_FLUSH_BATCH = 200


@dataclass(frozen=True)
class GrantRevocation:
    """The revoked grant and how many grants the cascade ended after it."""

    grant: MembershipGrant
    cascaded: int


async def _live_grants(
    session: AsyncSession,
    organisation_id: str,
    now: datetime,
    products: Collection[str] | None = None,
) -> list[MembershipGrant]:
    rows = await session.scalars(
        select(MembershipGrant)
        .where(
            MembershipGrant.organisation_id == organisation_id,
            *_live(now),
            *_product_filter(products),
        )
        .order_by(MembershipGrant.id)
    )
    return list(rows.all())


async def _active_members(
    session: AsyncSession, organisation_id: str
) -> dict[str, Membership]:
    rows = await session.scalars(
        select(Membership).where(
            Membership.organisation_id == organisation_id,
            Membership.status == MembershipStatus.ACTIVE.value,
        )
    )
    return {m.id: m for m in rows.all()}


def _supported_grant_ids(
    members: dict[str, Membership], live: list[MembershipGrant]
) -> set[str]:
    """The live grants a chain of grants from an owner or admin still supports.

    A grantor holds a grant's keys only if they hold them through a supported grant
    of their own, or as an owner or admin (every key, marked ``None``). Entitlements
    are ignored on purpose: a switched-off product does not break a chain. A loop
    with no owner or admin at its root supports nothing."""
    by_user = {m.user_id: m for m in members.values()}
    held: dict[str, frozenset[str] | None] = {
        m.id: None
        for m in members.values()
        if m.role in (MembershipRole.OWNER.value, MembershipRole.ADMIN.value)
    }
    supported: set[str] = set()
    progressed = True
    while progressed:
        progressed = False
        for grant in live:
            if grant.id in supported:
                continue
            if grant.granted_by is None:
                continue
            grantor = by_user.get(grant.granted_by)
            bundle = role_bundles.bundle_keys(grant.role_key)
            if grantor is None or bundle is None or grantor.id not in held:
                continue
            if bundle & GRANT_ONLY and grantor.role != MembershipRole.OWNER.value:
                continue
            have = held[grantor.id]
            if have is not None and not required_keys(bundle) <= have:
                continue
            supported.add(grant.id)
            progressed = True
            recipient = grant.membership_id
            if recipient not in members:
                continue
            if recipient not in held:
                held[recipient] = frozenset(bundle)
            else:
                current = held[recipient]
                if current is not None:
                    held[recipient] = current | bundle
    return supported


def _downstream(
    members: dict[str, Membership],
    live: list[MembershipGrant],
    recipient_id: str,
) -> list[MembershipGrant]:
    """Live grants issued by ``recipient_id`` and, transitively, by whoever those grants
    went to. Each grant is listed once, so cycles end."""
    issued: dict[uuid.UUID, list[MembershipGrant]] = {}
    for grant in live:
        if grant.granted_by is not None:
            issued.setdefault(grant.granted_by, []).append(grant)
    out: list[MembershipGrant] = []
    seen_grants: set[str] = set()
    seen_members = {recipient_id}
    frontier = [recipient_id]
    while frontier:
        member = members.get(frontier.pop())
        if member is None:
            continue
        for grant in issued.get(member.user_id, []):
            if grant.id in seen_grants:
                continue
            seen_grants.add(grant.id)
            out.append(grant)
            if grant.membership_id not in seen_members:
                seen_members.add(grant.membership_id)
                frontier.append(grant.membership_id)
    return out


async def _end_cascaded(
    session: AsyncSession,
    grant: MembershipGrant,
    *,
    organisation_id: str,
    trigger: str,
    root: str,
    grantor_membership_id: str,
) -> None:
    """End one grant the cascade reached, audited with its trigger and root (#527)."""
    grant.revoked_at = utc_now()
    session.add(grant)
    await audit_service.record_change(
        session,
        entity_type="platform_organisation",
        entity_id=organisation_id,
        record_type="organisation_membership_grant",
        record_id=grant.id,
        action="revoke_cascade",
        changes={
            "trigger": (None, trigger),
            "root": (None, root),
            "grantor_membership": (None, grantor_membership_id),
        },
        organisation_id=organisation_id,
    )


async def revoke_grant_detailed(
    session: AsyncSession,
    context: OrgContext,
    *,
    grant_id: str,
    token: str | None = None,
) -> GrantRevocation:
    """Revoke a grant and every grant that depended on it (ADR-0044 S3, #527).

    A downstream grant is ended only when it loses support: no chain of supported
    grants from an owner or admin still reaches its grantor. Owners and admins are
    roots, so their grants survive. The check ignores entitlements. Stale callers are
    refused: the revoker's membership is re-read after the roster lock."""
    audit_service.set_actor(session, context.user.id)
    await lock_roster(session, context.organisation_id)
    pending = await product_hooks.before_access_change(session, context.organisation_id)
    revoker = await session.get(
        Membership, context.membership.id, populate_existing=True
    )
    if (
        revoker is None
        or revoker.organisation_id != context.organisation_id
        or revoker.status != MembershipStatus.ACTIVE.value
    ):
        raise GrantNotHeldError()
    context = replace(context, membership=revoker)
    grant = await session.scalar(
        select(MembershipGrant)
        .where(
            MembershipGrant.id == grant_id,
            MembershipGrant.organisation_id == context.organisation_id,
        )
        .with_for_update()
    )
    if grant is None:
        raise GrantNotFoundError()
    if grant.membership_id == context.membership.id:
        # Nobody changes their own roles, in either direction (``grant_role`` too).
        raise SelfGrantError()
    bundle = role_bundles.bundle_keys(grant.role_key)
    if bundle is not None:
        await _require_may_change(session, context, bundle, token)
    else:
        # Renamed or retired role: still needs authority. Use the product's
        # team-manage key when the role_key prefix names one, else refuse.
        # Product keys contain no "-" (registry test), so the text before the first
        # "-" is the whole product key, matching ``_product_filter``.
        product = grant.role_key.partition("-")[0]
        team_key = f"{product}.team.manage"
        if team_key not in product_keys() or team_key not in await effective_keys(
            session, membership=context.membership
        ):
            raise GrantNotHeldError()
        if product in _GRANT_ONLY_PRODUCTS:
            # The retired role may have been grant-only: ask for what those ask.
            if not _is_owner_session(context):
                raise GrantNotHeldError()
            await _require_two_step(session, context, token)
    if grant.revoked_at is not None:
        return GrantRevocation(grant=grant, cascaded=0)

    now = utc_now()
    was_live = grant.expires_at is None or grant.expires_at > now
    organisation_id = context.organisation_id
    candidates: list[MembershipGrant] = []
    if was_live:
        members = await _active_members(session, organisation_id)
        before = await _live_grants(session, organisation_id, now)
        candidates = _downstream(members, before, grant.membership_id)
    grant.revoked_at = now
    await session.flush()
    victims: list[MembershipGrant] = []
    if was_live:
        members = await _active_members(session, organisation_id)
        supported = _supported_grant_ids(
            members, await _live_grants(session, organisation_id, now)
        )
        victims = [c for c in candidates if c.id != grant.id and c.id not in supported]
        if len(victims) > MAX_CASCADE_GRANTS:
            raise GrantCascadeTooLargeError(MAX_CASCADE_GRANTS)
        for victim in victims:
            await _end_cascaded(
                session,
                victim,
                organisation_id=organisation_id,
                trigger="grant_revoked",
                root=grant.id,
                grantor_membership_id=_grantor_membership(members, victim),
            )
        await session.flush()
    # A revoked bundle (or one that fell with it) may be someone's last access to an
    # app: its sign-in role goes with it (Ticketing, #1564).
    await product_hooks.after_access_change(pending)
    logger.info(
        "organisation grant revoked",
        extra={"organisation_id": organisation_id, "cascaded": len(victims)},
    )
    return GrantRevocation(grant=grant, cascaded=len(victims))


def _grantor_membership(members: dict[str, Membership], grant: MembershipGrant) -> str:
    for member in members.values():
        if member.user_id == grant.granted_by:
            return member.id
    return ""


async def revoke_grant(
    session: AsyncSession,
    context: OrgContext,
    *,
    grant_id: str,
    token: str | None = None,
) -> MembershipGrant:
    return (
        await revoke_grant_detailed(session, context, grant_id=grant_id, token=token)
    ).grant


async def issued_recipient_ids(
    session: AsyncSession,
    *,
    organisation_id: str,
    user_id: uuid.UUID,
    products: Collection[str] | None = None,
) -> list[str]:
    """Membership ids of the people ``user_id`` gave a role that lets them pass on more.

    Read before those grants are ended, so the cascade can start from them. Grant-only
    roles are left out: they give no right to delegate, so what their holders gave out
    rests on something else."""
    rows = await session.scalars(
        select(MembershipGrant.membership_id)
        .where(
            MembershipGrant.organisation_id == organisation_id,
            MembershipGrant.granted_by == user_id,
            MembershipGrant.role_key.not_in(GRANT_ONLY_ROLES),
            *_live(utc_now()),
            *_product_filter(products),
        )
        .distinct()
    )
    return list(rows.all())


async def end_issued_transitively(
    session: AsyncSession,
    *,
    organisation_id: str,
    seed_membership_ids: Collection[str],
    actor_id: uuid.UUID,
    trigger: str,
    root: str,
    products: Collection[str] | None = None,
) -> int:
    """End every live grant the seed members issued, then every grant their recipients
    issued, transitively (ADR-0044 S3, #527). Returns the grants ended.

    Demotion or removal ends grants that depend on the old role. Active admins
    keep ordinary grants they issued. Owner-only grants end on demotion.
    Each end is audited with its trigger and root. The cascade is not capped
    (#951): it flushes every ``CASCADE_FLUSH_BATCH`` ends inside the caller's
    transaction. Callers hold the roster lock and this function flushes."""
    audit_service.set_actor(session, actor_id)
    now = utc_now()
    members_rows = await session.scalars(
        select(Membership).where(Membership.organisation_id == organisation_id)
    )
    members = {m.id: m for m in members_rows.all()}
    live = await _live_grants(session, organisation_id, now, products)
    issued: dict[uuid.UUID, list[MembershipGrant]] = {}
    for grant in live:
        if grant.granted_by is not None:
            issued.setdefault(grant.granted_by, []).append(grant)
    seeds = set(seed_membership_ids)
    frontier = list(dict.fromkeys(seed_membership_ids))
    seen_members = set(frontier)
    seen_grants: set[str] = set()
    ended = 0
    privileged = (MembershipRole.OWNER.value, MembershipRole.ADMIN.value)
    while frontier:
        member = members.get(frontier.pop())
        if member is None:
            continue
        privileged_member = (
            member.status == MembershipStatus.ACTIVE.value and member.role in privileged
        )
        if privileged_member and not (
            member.id in seeds
            and trigger == "demoted"
            and member.role == MembershipRole.ADMIN.value
        ):
            continue
        for grant in issued.get(member.user_id, []):
            bundle = role_bundles.bundle_keys(grant.role_key)
            owner_only = bool(bundle and bundle & GRANT_ONLY)
            if privileged_member and not owner_only:
                continue
            if grant.id in seen_grants:
                continue
            seen_grants.add(grant.id)
            ended += 1
            await _end_cascaded(
                session,
                grant,
                organisation_id=organisation_id,
                trigger=trigger,
                root=root,
                grantor_membership_id=member.id,
            )
            if ended % CASCADE_FLUSH_BATCH == 0:
                await session.flush()
            # An owner-only grant never gives its recipient delegation rights.
            if not owner_only and grant.membership_id not in seen_members:
                seen_members.add(grant.membership_id)
                frontier.append(grant.membership_id)
    await session.flush()
    return ended


async def end_grants_of_deleted_account(
    session: AsyncSession, *, user_id: uuid.UUID, actor_id: uuid.UUID
) -> int:
    """End every live grant an anonymised account issued, in every organisation, and
    the grants passed on from them (#1496). Each end is audited as ``revoke_cascade``
    with trigger ``grantor_deleted``. Returns the grants ended.

    Precondition: the account's memberships are already removed (the caller ends them
    first). Owners and admins are never traversed, so an account still holding an
    active owner or admin membership would keep its grants. Locks each organisation's
    roster in id order and flushes; the caller owns the transaction."""
    org_rows = await session.scalars(
        select(MembershipGrant.organisation_id)
        .where(MembershipGrant.granted_by == user_id, *_live(utc_now()))
        .distinct()
    )
    ended = 0
    for organisation_id in sorted(org_rows.all()):
        await lock_roster(session, organisation_id)
        own_rows = await session.scalars(
            select(Membership.id).where(
                Membership.organisation_id == organisation_id,
                Membership.user_id == user_id,
            )
        )
        for membership_id in own_rows.all():
            ended += await end_issued_transitively(
                session,
                organisation_id=organisation_id,
                seed_membership_ids=[membership_id],
                actor_id=actor_id,
                trigger="grantor_deleted",
                root=membership_id,
            )
    return ended


async def revoke_all_for_membership(
    session: AsyncSession, *, membership_id: str, actor_id: uuid.UUID
) -> None:
    """End every live grant of a membership (used when a member is removed, so a
    later re-invitation of the same row does not revive old roles)."""
    audit_service.set_actor(session, actor_id)
    live = await session.scalars(
        select(MembershipGrant).where(
            MembershipGrant.membership_id == membership_id,
            MembershipGrant.revoked_at.is_(None),
        )
    )
    now = utc_now()
    defaults = set(role_bundles.DEFAULT_BUNDLES.values())
    for grant in live.all():
        if grant.role_key in defaults and grant.granted_by is None:
            # The system-made default bundle is deleted, not ended: it comes back when
            # the member rejoins, while a row an admin revoked stays and keeps it off.
            await session.delete(grant)
        else:
            grant.revoked_at = now
    await session.flush()


async def revoke_issued_by(
    session: AsyncSession,
    *,
    organisation_id: str,
    user_id: uuid.UUID,
    actor_id: uuid.UUID,
    products: Collection[str] | None = None,
) -> int:
    """End every unrevoked grant ``user_id`` issued in the organisation (used when
    the issuer is removed, so access they handed out does not outlive their own).
    A lapsed grant is closed at its real end, a live one now. Returns the number of
    live grants ended. ``products`` limits it to those products' roles. Direct
    grants only: the caller follows the people they granted to through
    ``end_issued_transitively``."""
    audit_service.set_actor(session, actor_id)
    rows = await session.scalars(
        select(MembershipGrant)
        .where(
            MembershipGrant.organisation_id == organisation_id,
            MembershipGrant.granted_by == user_id,
            MembershipGrant.revoked_at.is_(None),
            *_product_filter(products),
        )
        .with_for_update()
    )
    ended = _end_grants(rows.all())
    await session.flush()
    return ended


def _end_grants(grant_rows: Collection[MembershipGrant]) -> int:
    """Revoke grants (the caller flushes): lapsed ones at their real end, live ones
    now. Returns the number of live grants ended."""
    now = utc_now()
    ended = 0
    for grant in grant_rows:
        if grant.expires_at is not None and grant.expires_at <= now:
            grant.revoked_at = grant.expires_at
            continue
        grant.revoked_at = now
        ended += 1
    return ended


async def revoke_product_grants(
    session: AsyncSession,
    *,
    organisation_id: str,
    membership_id: str,
    products: Collection[str],
    actor_id: uuid.UUID,
) -> int:
    """End a member's live grants for ``products`` (their roles only; the membership
    and other products stay). Returns the number of live grants ended (ADR-0016
    amendment: an Events session removal ends the person's Events roles only)."""
    audit_service.set_actor(session, actor_id)
    rows = await session.scalars(
        select(MembershipGrant)
        .where(
            MembershipGrant.organisation_id == organisation_id,
            MembershipGrant.membership_id == membership_id,
            MembershipGrant.revoked_at.is_(None),
            *_product_filter(products),
        )
        .with_for_update()
    )
    ended = _end_grants(rows.all())
    await session.flush()
    return ended


async def list_issued_by(
    session: AsyncSession, *, organisation_id: str, user_id: uuid.UUID
) -> list[MembershipGrant]:
    """Live grants ``user_id`` issued in the organisation (review after a demotion)."""
    rows = await session.scalars(
        select(MembershipGrant)
        .where(
            MembershipGrant.organisation_id == organisation_id,
            MembershipGrant.granted_by == user_id,
            *_live(utc_now()),
        )
        .order_by(MembershipGrant.granted_at, MembershipGrant.id)
    )
    return list(rows.all())


def _product_filter(products: Collection[str] | None) -> list[ColumnElement[bool]]:
    if products is None:
        return []
    if not products:
        return [false()]
    return [
        or_(
            *(
                MembershipGrant.role_key.startswith(f"{p}-", autoescape=True)
                for p in products
            )
        )
    ]


async def list_grants_for_memberships(
    session: AsyncSession,
    *,
    organisation_id: str,
    membership_ids: Collection[str],
    products: Collection[str],
) -> dict[str, list[MembershipGrant]]:
    """Live grants of many memberships in one query, limited to ``products``
    (same rule as ``list_grants``), keyed by membership id."""
    result: dict[str, list[MembershipGrant]] = {m: [] for m in membership_ids}
    if not membership_ids:
        return result
    rows = await session.scalars(
        select(MembershipGrant)
        .where(
            MembershipGrant.organisation_id == organisation_id,
            MembershipGrant.membership_id.in_(list(membership_ids)),
            *_live(utc_now()),
            *_product_filter(products),
        )
        .order_by(MembershipGrant.granted_at, MembershipGrant.id)
    )
    for row in rows.all():
        result[row.membership_id].append(row)
    return result


async def inactive_grant_ids(
    session: AsyncSession, *, organisation_id: str, grant_ids: Collection[str]
) -> set[str]:
    """The grants among ``grant_ids`` whose granter is no longer an active member of
    the organisation (#1501). They give no keys, so the team listings mark them
    inactive instead of showing them as live. One query."""
    if not grant_ids:
        return set()
    rows = await session.scalars(
        select(MembershipGrant.id).where(
            MembershipGrant.id.in_(list(grant_ids)),
            MembershipGrant.organisation_id == organisation_id,
            not_(_granter_is_active(organisation_id)),
        )
    )
    return set(rows.all())


async def list_grants(
    session: AsyncSession,
    *,
    organisation_id: str,
    membership_id: str,
    products: Collection[str] | None = None,
) -> list[MembershipGrant]:
    """Live grants of a membership. ``products`` limits the list to roles named
    ``<product>-...`` (the bundle naming rule); ``None`` lists all."""
    product_filter = _product_filter(products)
    rows = await session.scalars(
        select(MembershipGrant)
        .where(
            MembershipGrant.organisation_id == organisation_id,
            MembershipGrant.membership_id == membership_id,
            *_live(utc_now()),
            *product_filter,
        )
        .order_by(MembershipGrant.granted_at, MembershipGrant.id)
    )
    return list(rows.all())


async def held_role_keys(
    session: AsyncSession, *, organisation_id: str, user_id: uuid.UUID
) -> set[str]:
    """The roles this person's live grants give in the organisation now. Read-only."""
    rows = await session.scalars(
        select(MembershipGrant.role_key)
        .join(Membership, Membership.id == MembershipGrant.membership_id)
        .where(
            MembershipGrant.organisation_id == organisation_id,
            Membership.user_id == user_id,
            Membership.status == MembershipStatus.ACTIVE.value,
            *_live(utc_now()),
            _granter_is_active(organisation_id),
        )
    )
    return set(rows)
