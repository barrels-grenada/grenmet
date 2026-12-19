"""The default role bundle every member of a Bookings organisation gets (#3424 B7).

Customer notes need ``bookings.notes.read`` and ``bookings.notes.write``, held by the
``bookings-member`` bundle. So that nobody loses access it is granted when a member
joins (invitation or direct add), when the organisation gets Bookings, and by a data
migration for members who already exist. An admin can still revoke it from one member,
and it is then not granted again.
"""

import os
import uuid
from collections.abc import Callable
from types import ModuleType

import httpx
import pytest
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import Connection, delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.config import settings
from src.database import engine
from src.organisations import admin_members, grants, service
from src.organisations.members import apply_removal
from src.organisations.models import Membership, MembershipGrant, MembershipRole
from src.utils.datetime import utc_now
from tests.database_target import require_owned_database
from tests.factories import make_user
from tests.organisations.support import make_org
from tests.organisations.test_members import _accept, _invite, _token_for

BUNDLE = "bookings-member"
REVISION = "bookingsmembergrants20261211"


async def _live_grants(db: AsyncSession, org_id: str, user_id: uuid.UUID) -> list[str]:
    rows = await db.scalars(
        select(MembershipGrant.role_key)
        .join(Membership, Membership.id == MembershipGrant.membership_id)
        .where(
            Membership.organisation_id == org_id,
            Membership.user_id == user_id,
            MembershipGrant.revoked_at.is_(None),
            # Other products' default bundles (contacts, rewards) are not this test's.
            MembershipGrant.role_key == BUNDLE,
        )
    )
    return list(rows)


async def _membership_of(
    db: AsyncSession, org_id: str, user_id: uuid.UUID
) -> Membership:
    return (
        await db.scalars(
            select(Membership).where(
                Membership.organisation_id == org_id, Membership.user_id == user_id
            )
        )
    ).one()


async def test_a_member_gets_the_bundle_when_bookings_is_switched_on(
    db_async: AsyncSession,
) -> None:
    owner, member = await make_user(db_async), await make_user(db_async)
    org = await make_org(
        db_async,
        "Switch On Co",
        members=((owner, MembershipRole.OWNER), (member, MembershipRole.MEMBER)),
        apps=("bookings",),
    )
    assert await _live_grants(db_async, org.id, member.id) == [BUNDLE]


async def test_an_organisation_without_bookings_grants_nothing_until_it_gets_it(
    db_async: AsyncSession,
) -> None:
    owner, member = await make_user(db_async), await make_user(db_async)
    org = await make_org(
        db_async,
        "No Bookings Co",
        members=((owner, MembershipRole.OWNER), (member, MembershipRole.MEMBER)),
    )
    assert await _live_grants(db_async, org.id, member.id) == []

    await service.set_app_enabled(
        db_async, organisation_id=org.id, app_key="bookings", enabled=True
    )
    await db_async.commit()

    assert await _live_grants(db_async, org.id, member.id) == [BUNDLE]


async def test_a_member_added_later_gets_the_bundle(db_async: AsyncSession) -> None:
    owner, later = await make_user(db_async), await make_user(db_async)
    org = await make_org(
        db_async, "Add Co", members=((owner, MembershipRole.OWNER),), apps=("bookings",)
    )
    await service.add_member(
        db_async, organisation_id=org.id, user_id=later.id, role=MembershipRole.MEMBER
    )
    await db_async.commit()
    assert await _live_grants(db_async, org.id, later.id) == [BUNDLE]


async def test_an_invited_member_gets_the_bundle_on_accepting(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    owner = await make_user(db_async)
    guest = await make_user(db_async, email="notes.guest@example.com")
    org = await make_org(
        db_async,
        "Invite Notes Co",
        members=((owner, MembershipRole.OWNER),),
        apps=("bookings",),
    )
    created = await _invite(async_client, owner, org, "notes.guest@example.com")
    assert created.status_code == 201
    token = await _token_for(db_async, "notes.guest@example.com")

    accepted = await _accept(async_client, guest, token)

    assert accepted.status_code == 200
    assert await _live_grants(db_async, org.id, guest.id) == [BUNDLE]


async def test_another_organisation_is_untouched(db_async: AsyncSession) -> None:
    owner_a, member_a = await make_user(db_async), await make_user(db_async)
    owner_b, member_b = await make_user(db_async), await make_user(db_async)
    await make_org(
        db_async,
        "Has Bookings",
        members=((owner_a, MembershipRole.OWNER), (member_a, MembershipRole.MEMBER)),
        apps=("bookings",),
    )
    other = await make_org(
        db_async,
        "Events Only",
        members=((owner_b, MembershipRole.OWNER), (member_b, MembershipRole.MEMBER)),
        apps=("events",),
    )
    assert await _live_grants(db_async, other.id, member_b.id) == []


async def test_a_repeat_grants_nothing_and_a_revoked_grant_stays_revoked(
    db_async: AsyncSession,
) -> None:
    owner, member = await make_user(db_async), await make_user(db_async)
    org = await make_org(
        db_async,
        "Repeat Co",
        members=((owner, MembershipRole.OWNER), (member, MembershipRole.MEMBER)),
        apps=("bookings",),
    )
    assert await grants.ensure_default_grants(db_async, organisation_id=org.id) == 0

    membership = await _membership_of(db_async, org.id, member.id)
    grant = (
        await db_async.scalars(
            select(MembershipGrant).where(
                MembershipGrant.membership_id == membership.id,
                MembershipGrant.role_key == BUNDLE,
            )
        )
    ).one()
    grant.revoked_at = utc_now()
    await db_async.commit()

    assert await grants.ensure_default_grants(db_async, organisation_id=org.id) == 0
    assert await _live_grants(db_async, org.id, member.id) == []


async def test_a_member_who_leaves_and_rejoins_gets_the_bundle_back(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    owner, member = await make_user(db_async), await make_user(db_async)
    owner_id, member_id = owner.id, member.id
    org = await make_org(
        db_async,
        "Rejoin Co",
        members=((owner, MembershipRole.OWNER), (member, MembershipRole.MEMBER)),
        apps=("bookings",),
    )
    org_id = org.id
    membership = await _membership_of(db_async, org_id, member_id)
    await apply_removal(
        db_async, org_id, membership.id, actor_id=owner_id, actor_may_grant_owner=True
    )
    await db_async.commit()
    assert await _live_grants(db_async, org_id, member_id) == []

    await _rejoin_as_staff(db_async, monkeypatch, org_id, member_id)

    # The same membership row comes back; its default bundle is a fresh grant.
    assert await _live_grants(db_async, org_id, member_id) == [BUNDLE]


async def _rejoin_as_staff(
    db: AsyncSession, monkeypatch: pytest.MonkeyPatch, org_id: str, user_id: uuid.UUID
) -> None:
    monkeypatch.setattr(
        admin_members.superuser_mfa, "require_superuser_mfa", lambda _u: None
    )
    staff = await make_user(db, superuser=True)
    await admin_members.add(
        db,
        staff,
        org_id,
        user_id=user_id,
        email=None,
        role=MembershipRole.MEMBER,
        reason="rejoin",
    )
    await db.commit()


async def test_an_admin_revocation_survives_leaving_and_rejoining(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    owner, member = await make_user(db_async), await make_user(db_async)
    owner_id, member_id = owner.id, member.id
    org = await make_org(
        db_async,
        "Revoke Rejoin Co",
        members=((owner, MembershipRole.OWNER), (member, MembershipRole.MEMBER)),
        apps=("bookings",),
    )
    org_id = org.id
    membership = await _membership_of(db_async, org_id, member_id)
    membership_id = membership.id
    grant = (
        await db_async.scalars(
            select(MembershipGrant).where(
                MembershipGrant.membership_id == membership_id,
                MembershipGrant.role_key == BUNDLE,
            )
        )
    ).one()
    grant.revoked_at = utc_now()  # what an admin's revoke writes
    await db_async.commit()

    await apply_removal(
        db_async, org_id, membership.id, actor_id=owner_id, actor_may_grant_owner=True
    )
    await _rejoin_as_staff(db_async, monkeypatch, org_id, member_id)

    assert await _live_grants(db_async, org_id, member_id) == []


async def test_default_grants_are_audited_when_made_and_when_a_member_leaves(
    db_async: AsyncSession,
) -> None:
    owner, member = await make_user(db_async), await make_user(db_async)
    owner_id, member_id = owner.id, member.id
    org = await make_org(
        db_async,
        "Audit Co",
        members=((owner, MembershipRole.OWNER), (member, MembershipRole.MEMBER)),
        apps=("bookings",),
    )
    org_id = org.id
    membership = await _membership_of(db_async, org_id, member_id)
    membership_id = membership.id
    grant_id = (
        await db_async.scalars(
            select(MembershipGrant.id).where(
                MembershipGrant.membership_id == membership_id,
                MembershipGrant.role_key == BUNDLE,
            )
        )
    ).one()

    async def actions() -> list[str]:
        rows = await db_async.scalars(
            select(AuditEntry.action)
            .where(
                AuditEntry.record_type == "organisation_membership_grant",
                AuditEntry.record_id == grant_id,
            )
            .order_by(AuditEntry.created_at)
        )
        return list(rows)

    assert await actions() == ["create"]

    await apply_removal(
        db_async, org_id, membership_id, actor_id=owner_id, actor_may_grant_owner=True
    )
    await db_async.commit()

    assert await actions() == ["create", "delete"]


# --- the migration ---------------------------------------------------------------------


@pytest.fixture
def migration() -> ModuleType:
    target = ScriptDirectory.from_config(Config("alembic.ini")).get_revision(REVISION)
    assert target is not None
    return target.module


def _run(connection: Connection, step: Callable[[], None]) -> None:
    connection.commit()
    context = MigrationContext.configure(connection)
    with Operations.context(context), context.begin_transaction():
        step()
    connection.commit()


def test_the_revision_follows_the_hr_setup_splits_head() -> None:
    target = ScriptDirectory.from_config(Config("alembic.ini")).get_revision(REVISION)
    assert target is not None
    assert target.down_revision == "hrsetupsplits20261211"


async def test_the_migration_backfills_existing_members_and_its_downgrade_undoes_only_that(
    db_async: AsyncSession, migration: ModuleType
) -> None:
    owner, member, removed, revoked, plain_owner, plain_member = [
        await make_user(db_async) for _ in range(6)
    ]
    ids = {u: u.id for u in (owner, member, removed, revoked, plain_member)}
    org = await make_org(
        db_async,
        "Backfill Co",
        members=(
            (owner, MembershipRole.OWNER),
            (member, MembershipRole.MEMBER),
            (removed, MembershipRole.MEMBER),
            (revoked, MembershipRole.MEMBER),
        ),
        apps=("bookings",),
    )
    plain = await make_org(
        db_async,
        "Plain Co",
        members=(
            (plain_owner, MembershipRole.OWNER),
            (plain_member, MembershipRole.MEMBER),
        ),
    )
    org_id, plain_id = org.id, plain.id
    # The state before the deploy: nobody holds the bundle; one member was removed and
    # one had the bundle taken away by an admin.
    removed_membership = await _membership_of(db_async, org_id, ids[removed])
    removed_membership.status = "removed"
    await db_async.execute(text("DELETE FROM org.membership_grant"))
    revoked_membership = await _membership_of(db_async, org_id, ids[revoked])
    db_async.add(
        MembershipGrant(
            id="grant_revokedbefore",
            membership_id=revoked_membership.id,
            organisation_id=org_id,
            role_key=BUNDLE,
            granted_at=utc_now(),
            revoked_at=utc_now(),
        )
    )
    await db_async.commit()
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)

    with engine.connect() as raw:
        connection = raw.execution_options(isolation_level="AUTOCOMMIT")
        _run(connection, migration.upgrade)
        _run(connection, migration.upgrade)  # a rerun changes nothing

    assert await _live_grants(db_async, org_id, ids[owner]) == [BUNDLE]
    assert await _live_grants(db_async, org_id, ids[member]) == [BUNDLE]
    assert await _live_grants(db_async, org_id, ids[removed]) == []
    assert await _live_grants(db_async, org_id, ids[revoked]) == []
    assert await _live_grants(db_async, plain_id, ids[plain_member]) == []

    # A grant an admin made by hand has a granter, even for the same bundle.
    by_hand = await _membership_of(db_async, org_id, ids[owner])
    await db_async.execute(
        text(
            "DELETE FROM org.membership_grant WHERE membership_id = :id "
            "AND granted_by IS NULL"
        ),
        {"id": by_hand.id},
    )
    db_async.add(
        MembershipGrant(
            id="grant_byhandbookings",
            membership_id=by_hand.id,
            organisation_id=org_id,
            role_key=BUNDLE,
            granted_by=ids[owner],
            granted_at=utc_now(),
        )
    )
    await db_async.commit()
    with engine.connect() as raw:
        _run(raw.execution_options(isolation_level="AUTOCOMMIT"), migration.downgrade)
    db_async.expire_all()

    assert await _live_grants(db_async, org_id, ids[member]) == []
    # The manual row for the same role_key stays: the IS NULL filter is what spares it.
    assert await _live_grants(db_async, org_id, ids[owner]) == [BUNDLE]

    # The deleted rows leave nothing in the way: upgrading again grants them anew.
    with engine.connect() as raw:
        _run(raw.execution_options(isolation_level="AUTOCOMMIT"), migration.upgrade)
    db_async.expire_all()
    assert await _live_grants(db_async, org_id, ids[member]) == [BUNDLE]


async def test_an_admin_revoked_member_stays_without_the_bundle_after_downgrade_and_upgrade(
    db_async: AsyncSession, migration: ModuleType
) -> None:
    owner, member = await make_user(db_async), await make_user(db_async)
    org = await make_org(
        db_async,
        "Revoked Roundtrip Co",
        members=((owner, MembershipRole.OWNER), (member, MembershipRole.MEMBER)),
        apps=("bookings",),
    )
    org_id, member_id = org.id, member.id
    membership = await _membership_of(db_async, org_id, member_id)
    grant = (
        await db_async.scalars(
            select(MembershipGrant).where(
                MembershipGrant.membership_id == membership.id,
                MembershipGrant.role_key == BUNDLE,
            )
        )
    ).one()
    grant.revoked_at = utc_now()  # an admin took the bundle away from this member
    await db_async.commit()
    await db_async.rollback()
    require_owned_database(settings.POSTGRES_DB, os.environ)

    with engine.connect() as raw:
        connection = raw.execution_options(isolation_level="AUTOCOMMIT")
        _run(connection, migration.downgrade)
        _run(connection, migration.upgrade)

    assert await _live_grants(db_async, org_id, member_id) == []


async def test_a_grant_another_request_wrote_first_is_skipped_not_a_500(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    owner, member = await make_user(db_async), await make_user(db_async)
    owner_id, member_id = owner.id, member.id
    org = await make_org(
        db_async,
        "Race Co",
        members=((owner, MembershipRole.OWNER), (member, MembershipRole.MEMBER)),
        apps=("bookings",),
    )
    org_id = org.id
    owner_membership = await _membership_of(db_async, org_id, owner_id)
    member_membership = await _membership_of(db_async, org_id, member_id)
    taken = (
        await db_async.scalars(
            select(MembershipGrant.id).where(
                MembershipGrant.membership_id == owner_membership.id,
                MembershipGrant.role_key == BUNDLE,
            )
        )
    ).one()
    await db_async.execute(
        delete(MembershipGrant).where(
            MembershipGrant.membership_id == member_membership.id
        )
    )
    # The id this write would use is already taken, so the insert is refused as the
    # unique index refuses a duplicate written by a racing request.
    monkeypatch.setattr(grants, "new_grant_id", lambda: taken)

    written = await grants.ensure_default_grants(
        db_async, organisation_id=org_id, membership_id=None
    )
    await db_async.commit()

    assert written == 0
    assert await _live_grants(db_async, org_id, member_id) == []
