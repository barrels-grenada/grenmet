"""Connected-app records (ADR-0072 decision 1, #2539).

A connection is a record beside the access role: it is written on Join, on the
first sign-in to a self-service app, and by the backfill; Leave closes it. Access
still comes from ``app.<key>.access`` through the role link, so nothing here gates
a sign-in.
"""

import importlib.util
from pathlib import Path

import pytest
from pydantic import SecretStr
from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError

from src.auth import app_service, service
from src.auth.apps import all_apps, get_app
from src.auth.config import auth_settings
from src.auth.models import AppConnection, Role, User, UserRoleLink
from src.utils.datetime import utc_now
from tests.auth.test_account_apps import _by_key, _event_session, _list
from tests.auth.test_app_handoff import CLIENT_SECRET, _account_session

BASE = "/api/v1/auth/account/apps"
MIGRATION = (
    Path(__file__).resolve().parents[2]
    / "alembic"
    / "versions"
    / "2026-12-04_app_connections.py"
)


@pytest.fixture
async def seeded(monkeypatch, db_async):
    from src.auth.permissions import seed_permissions_and_roles_async

    await seed_permissions_and_roles_async(db_async)
    monkeypatch.setattr(
        auth_settings, "EVENTS_SSO_CLIENT_SECRET", SecretStr(CLIENT_SECRET)
    )
    monkeypatch.setattr(
        auth_settings, "GAA_ADMIN_SSO_CLIENT_SECRET", SecretStr(CLIENT_SECRET)
    )
    monkeypatch.setattr(app_service, "send_email", lambda **_: None)


async def _user(db_async, email: str) -> User:
    user = await db_async.scalar(select(User).where(User.email == email))
    assert user is not None
    return user


async def _rows(db_async, email: str, app_key: str = "events") -> list[AppConnection]:
    user = await _user(db_async, email)
    result = await db_async.scalars(
        select(AppConnection)
        .where(AppConnection.user_id == user.id, AppConnection.app_key == app_key)
        .order_by(AppConnection.connected_at, AppConnection.id)
    )
    return list(result.all())


async def _has_role(db_async, email: str, role_name: str) -> bool:
    user = await _user(db_async, email)
    role_id = await db_async.scalar(select(Role.id).where(Role.name == role_name))
    link = await db_async.get(UserRoleLink, (user.id, role_id))
    return link is not None


async def _join(async_client, secret: str, app_key: str = "events"):
    response = await async_client.post(
        f"{BASE}/{app_key}/join", json={"session_token": secret}
    )
    assert response.status_code == 200, response.text
    return response


async def _leave(async_client, secret: str, app_key: str = "events"):
    response = await async_client.post(
        f"{BASE}/{app_key}/leave", json={"session_token": secret}
    )
    assert response.status_code == 200, response.text
    return response


def _load_migration():
    spec = importlib.util.spec_from_file_location("app_connections_rev", MIGRATION)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.mark.asyncio
async def test_join_writes_an_open_connection_from_the_store(
    async_client, db_async, seeded
):
    _ = seeded
    secret = await _account_session(db_async)
    await _join(async_client, secret)

    rows = await _rows(db_async, "staffer@example.com")
    assert len(rows) == 1
    assert rows[0].removed_at is None
    assert rows[0].source == "store"
    assert rows[0].connected_at is not None

    listed = _by_key(await _list(async_client, secret))["events"]
    assert listed["connected_at"] is not None
    assert listed["source"] == "store"


@pytest.mark.asyncio
async def test_leave_closes_the_connection_and_ends_sessions(
    async_client, db_async, seeded
):
    _ = seeded
    secret = await _account_session(db_async)
    events_secret = await _event_session(async_client, secret)
    assert _by_key(await _list(async_client, secret))["events"]["source"] == "store"

    await _leave(async_client, secret)

    rows = await _rows(db_async, "staffer@example.com")
    assert len(rows) == 1
    assert rows[0].removed_at is not None
    assert not await _has_role(db_async, "staffer@example.com", "events-member")
    assert (
        await service.get_active_session_by_secret(
            session=db_async, session_secret=events_secret
        )
        is None
    )
    listed = _by_key(await _list(async_client, secret))["events"]
    assert listed["connected_at"] is None
    assert listed["source"] is None


@pytest.mark.asyncio
async def test_rejoin_writes_a_new_row_and_keeps_the_old_one(
    async_client, db_async, seeded
):
    _ = seeded
    secret = await _account_session(db_async)
    await _join(async_client, secret)
    await _leave(async_client, secret)
    await _join(async_client, secret)

    rows = await _rows(db_async, "staffer@example.com")
    assert len(rows) == 2
    assert rows[0].removed_at is not None
    assert rows[1].removed_at is None
    assert rows[1].source == "store"


@pytest.mark.asyncio
async def test_first_sign_in_to_a_self_service_app_writes_source_sign_in(
    db_async, seeded
):
    _ = seeded
    await _account_session(db_async)
    user = await _user(db_async, "staffer@example.com")

    await app_service.ensure_member(db_async, user, get_app("bookings"))

    rows = await _rows(db_async, "staffer@example.com", app_key="bookings")
    assert [(row.source, row.removed_at) for row in rows] == [("sign_in", None)]


@pytest.mark.asyncio
async def test_account_app_writes_source_account(db_async, seeded):
    _ = seeded
    await _account_session(db_async)
    user = await _user(db_async, "staffer@example.com")

    await app_service.ensure_member(db_async, user, get_app("account"))

    rows = await _rows(db_async, "staffer@example.com", app_key="account")
    assert [row.source for row in rows] == ["account"]


@pytest.mark.asyncio
async def test_repeat_sign_in_keeps_one_open_row(db_async, seeded):
    _ = seeded
    await _account_session(db_async)
    user = await _user(db_async, "staffer@example.com")

    await app_service.ensure_member(db_async, user, get_app("events"))
    await app_service.ensure_member(db_async, user, get_app("events"))

    rows = await _rows(db_async, "staffer@example.com")
    assert len(rows) == 1
    assert rows[0].source == "sign_in"


@pytest.mark.asyncio
async def test_backfill_writes_one_row_per_self_service_link(db_async, seeded):
    _ = seeded
    await _account_session(db_async, email="backfill@example.com")
    user = await _user(db_async, "backfill@example.com")
    migration = _load_migration()
    # A self-service link, and a staff-granted or non-self-service link that must
    # not become a connection.
    for role_name in ("bookings-member", "events-member", "ticketing-member"):
        role_id = await db_async.scalar(select(Role.id).where(Role.name == role_name))
        assert role_id is not None, role_name
        db_async.add(UserRoleLink(user_id=user.id, role_id=role_id))
    await db_async.commit()

    await db_async.execute(text(migration.BACKFILL_SQL))
    await db_async.commit()

    rows = (
        await db_async.scalars(
            select(AppConnection).where(AppConnection.user_id == user.id)
        )
    ).all()
    assert sorted((row.app_key, row.source) for row in rows) == [
        ("bookings", "backfill"),
        ("events", "backfill"),
    ]


def test_backfill_covers_exactly_the_self_service_default_roles():
    migration = _load_migration()
    expected = {
        app.default_role
        for app in all_apps()
        if app.scope == "app" and app.self_signup and app.default_role
    }
    assert {role for _, role in migration.SELF_SERVICE_ROLES} == expected


@pytest.mark.asyncio
async def test_partial_unique_index_allows_one_open_row_per_person_and_app(
    db_async, seeded
):
    _ = seeded
    await _account_session(db_async, email="index@example.com")
    user = await _user(db_async, "index@example.com")
    user_id = user.id

    def row(removed_at=None):
        return AppConnection(
            user_id=user_id,
            app_key="docs",
            connected_at=utc_now(),
            removed_at=removed_at,
            source="store",
        )

    db_async.add(row())
    await db_async.commit()
    db_async.add(row())
    with pytest.raises(IntegrityError):
        await db_async.commit()
    await db_async.rollback()

    # A closed row does not count against the open one.
    db_async.add(row(removed_at=utc_now()))
    await db_async.commit()
    count = await db_async.scalar(
        select(func.count())
        .select_from(AppConnection)
        .where(AppConnection.user_id == user_id, AppConnection.app_key == "docs")
    )
    assert count == 2


@pytest.mark.asyncio
async def test_connections_are_private_to_each_person(async_client, db_async, seeded):
    _ = seeded
    secret_a = await _account_session(db_async, email="alice@example.com")
    secret_b = await _account_session(db_async, email="bob@example.com")
    await _join(async_client, secret_a)
    await _join(async_client, secret_b)

    # Alice leaves; Bob's connection stays open and his list is unchanged.
    await _leave(async_client, secret_a)

    alice = await _rows(db_async, "alice@example.com")
    bob = await _rows(db_async, "bob@example.com")
    assert alice[0].removed_at is not None
    assert bob[0].removed_at is None
    assert _by_key(await _list(async_client, secret_b))["events"]["joined"] is True
    listed_a = _by_key(await _list(async_client, secret_a))["events"]
    assert listed_a["connected_at"] is None


async def _open_connections(db_async, email: str, app_key: str = "events") -> int:
    user = await _user(db_async, email)
    return await db_async.scalar(
        select(func.count())
        .select_from(AppConnection)
        .where(
            AppConnection.user_id == user.id,
            AppConnection.app_key == app_key,
            AppConnection.removed_at.is_(None),
        )
    )


async def test_account_deletion_closes_every_open_connection(db_async, seeded):
    _ = seeded
    await _account_session(db_async, email="deleted@example.com")
    user = await _user(db_async, "deleted@example.com")
    user_id = user.id
    await app_service.ensure_member(db_async, user, get_app("events"), source="store")
    assert await _open_connections(db_async, "deleted@example.com") == 1

    await service.delete_user(session=db_async, user=user)

    # Deletion anonymises the email, so look the person up by id from here on.
    open_rows = await db_async.scalar(
        select(func.count())
        .select_from(AppConnection)
        .where(AppConnection.user_id == user_id, AppConnection.removed_at.is_(None))
    )
    assert open_rows == 0
    links = await db_async.scalar(
        select(func.count())
        .select_from(UserRoleLink)
        .where(UserRoleLink.user_id == user_id)
    )
    assert links == 0


async def test_removing_the_last_assignment_closes_the_connection(db_async, seeded):
    _ = seeded
    from src.auth.schemas import UserRoleAssignmentCreate

    await _account_session(db_async, email="assigned@example.com")
    user = await _user(db_async, "assigned@example.com")
    await app_service.ensure_member(db_async, user, get_app("events"), source="store")
    role_id = await db_async.scalar(select(Role.id).where(Role.name == "events-member"))
    assignment = await service.create_user_role_assignment(
        session=db_async,
        assignment_in=UserRoleAssignmentCreate(user_id=user.id, role_id=role_id),
    )
    assert await _open_connections(db_async, "assigned@example.com") == 1

    await service.delete_user_role_assignment(
        session=db_async, db_assignment=assignment
    )

    assert await _open_connections(db_async, "assigned@example.com") == 0
    assert not await _has_role(db_async, "assigned@example.com", "events-member")


async def test_access_review_revoke_closes_the_connection(
    db_async, seeded, monkeypatch
):
    _ = seeded
    from cryptography.fernet import Fernet

    from src.auth import access, step_up
    from src.auth.schemas import ReviewInput
    from tests.auth.test_step_up import _review_target, make_admin

    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )

    async def _no_step_up(*_args, **_kwargs):
        # The step-up gate has its own tests; this one checks the revoke transaction.
        return None

    monkeypatch.setattr(step_up, "require_step_up_on_console", _no_step_up)
    monkeypatch.setattr(step_up, "require_step_up_for_console_roles", _no_step_up)
    admin = await make_admin(db_async)
    held = await _review_target(db_async, role_name="events-member")
    target = await db_async.get(User, held.user_id)
    target_email = target.email
    role_id = await db_async.scalar(select(Role.id).where(Role.name == "events-member"))
    db_async.add(UserRoleLink(user_id=target.id, role_id=role_id))
    db_async.add(
        AppConnection(
            user_id=target.id,
            app_key="events",
            connected_at=utc_now(),
            removed_at=None,
            source="store",
        )
    )
    await db_async.commit()
    assert await _open_connections(db_async, target_email) == 1

    await access.review(
        db_async,
        admin.user,
        held.id,
        ReviewInput.model_validate(
            {"decision": "REVOKE", "reason": "Quarterly review"}
        ),
        token="test-token",
    )

    assert await _open_connections(db_async, target_email) == 0


async def test_eligible_without_a_default_link_writes_no_connection(db_async, seeded):
    _ = seeded
    from src.auth.schemas import UserRoleAssignmentCreate

    await _account_session(db_async, email="orgonly@example.com")
    user = await _user(db_async, "orgonly@example.com")
    role_id = await db_async.scalar(select(Role.id).where(Role.name == "events-member"))
    # An assignment makes the person eligible without the default-role link.
    await service.create_user_role_assignment(
        session=db_async,
        assignment_in=UserRoleAssignmentCreate(user_id=user.id, role_id=role_id),
    )
    link = await db_async.get(UserRoleLink, (user.id, role_id))
    if link is not None:
        await db_async.delete(link)
        await db_async.commit()

    await app_service.ensure_member(db_async, user, get_app("events"))

    assert await _open_connections(db_async, "orgonly@example.com") == 0
