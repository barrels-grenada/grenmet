"""Replaying a rotated session secret ends the session that replaced it (issue #2193).

Rotation (``POST /auth/sessions/refresh``) revokes the old row and points its
``replaced_by_id`` at the new one. A replay of the old secret is an ordinary 401
inside ``SESSION_REUSE_GRACE_SECONDS`` (two tabs, a lost response). After the grace
window it is treated as a stolen secret: the live end of the chain is revoked, its
access tokens stop working, and a ``session_reuse_detected`` audit row is written.
A session ended by sign-out has no successor and keeps the plain 401.
"""

import asyncio
import dataclasses
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import any_, column, func, literal, select, table
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth import apps, outbox_handlers, sessions
from src.auth.config import auth_settings
from src.auth.models import Role, User, UserRoleLink
from src.auth.models import Session as LoginSession
from src.auth.permissions import seed_permissions_and_roles_async
from src.database import async_session_factory
from src.outbox import Outbox, OutboxMessage
from src.utils.datetime import utc_now
from tests.factories import make_user

API = "/api/v1/auth"
REFRESH = f"{API}/sessions/refresh"
ACCESS = f"{API}/sessions/access-token"
LOGOUT = f"{API}/sessions/logout"
ME = f"{API}/users/me"
REUSE_AUDIT = "session_reuse_detected"
CAP_HOURS = 12
AGENT = {"User-Agent": "session-reuse-test-agent/1.0"}
# The server's activity view, as far as the lock-wait probe needs it.
ACTIVITY = table("pg_stat_activity", column("pid"), column("wait_event_type"))


@pytest.fixture
def clock(monkeypatch):
    """Session times read from one settable clock, starting at the real time now."""
    now = {"at": utc_now()}
    monkeypatch.setattr(sessions, "utc_now", lambda: now["at"])
    return now


def advance(clock, **delta) -> None:
    clock["at"] = clock["at"] + timedelta(**delta)


@pytest.fixture
def events_cap(monkeypatch):
    """Give the events app a session cap for one test, through a test-only copy."""
    original = apps._apps

    def capped():
        registry = original()
        registry["events"] = dataclasses.replace(
            registry["events"], max_session_hours=CAP_HOURS
        )
        return registry

    monkeypatch.setattr(apps, "_apps", capped)


async def start_session(db: AsyncSession, user) -> str:
    """A session the person holds on one device, created the way sign-in does."""
    _, secret = await sessions.create_session(session=db, user=user)
    return secret


async def stored(db: AsyncSession, secret: str) -> LoginSession:
    row = await sessions.get_session_by_secret(session=db, session_secret=secret)
    assert row is not None
    await db.refresh(row)
    return row


async def reuse_rows(db: AsyncSession, user_id) -> list[AuditEntry]:
    result = await db.execute(
        select(AuditEntry).where(
            AuditEntry.record_type == REUSE_AUDIT,
            AuditEntry.entity_id == str(user_id),
        )
    )
    return list(result.scalars().all())


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


async def refresh(client: httpx.AsyncClient, secret: str) -> httpx.Response:
    return await client.post(REFRESH, json={"session_token": secret}, headers=AGENT)


# --- Settings -----------------------------------------------------------------------


def test_the_grace_window_defaults_to_thirty_seconds():
    assert auth_settings.SESSION_REUSE_GRACE_SECONDS == 30


# --- Replay after the grace window ---------------------------------------------------


async def test_real_users_replay_after_the_grace_window_ends_the_thieves_session(
    async_client, db_async, clock
):
    user = await make_user(db_async)
    old = await start_session(db_async, user)

    # The thief refreshes first and holds a working successor.
    thief = await refresh(async_client, old)
    assert thief.status_code == 200, thief.text
    thief_secret = thief.json()["session_token"]
    thief_access = thief.json()["access_token"]
    assert (await async_client.get(ME, headers=bearer(thief_access))).status_code == 200

    # The real person's app replays the secret it still holds, after the window.
    advance(clock, seconds=31)
    replay = await refresh(async_client, old)
    assert replay.status_code == 401

    successor = await stored(db_async, thief_secret)
    assert successor.revoked_at is not None
    assert (await async_client.get(ME, headers=bearer(thief_access))).status_code == 401
    refused = await async_client.post(ACCESS, json={"session_token": thief_secret})
    assert refused.status_code == 401

    rows = await reuse_rows(db_async, user.id)
    assert len(rows) == 1


async def test_a_replay_inside_the_grace_window_changes_nothing(
    async_client, db_async, clock
):
    user = await make_user(db_async)
    old = await start_session(db_async, user)
    rotated = await refresh(async_client, old)
    assert rotated.status_code == 200, rotated.text
    successor_secret = rotated.json()["session_token"]

    advance(clock, seconds=10)
    replay = await refresh(async_client, old)

    assert replay.status_code == 401
    assert (await stored(db_async, successor_secret)).revoked_at is None
    assert await reuse_rows(db_async, user.id) == []
    still_live = await refresh(async_client, successor_secret)
    assert still_live.status_code == 200, still_live.text


async def test_a_replay_follows_the_chain_to_its_live_end(
    async_client, db_async, clock
):
    user = await make_user(db_async)
    first = await start_session(db_async, user)
    second = (await refresh(async_client, first)).json()["session_token"]
    advance(clock, seconds=5)
    third = (await refresh(async_client, second)).json()["session_token"]

    advance(clock, seconds=120)
    replay = await refresh(async_client, first)

    assert replay.status_code == 401
    assert (await stored(db_async, third)).revoked_at is not None
    assert await reuse_rows(db_async, user.id)


async def test_the_audit_row_names_users_and_sessions_and_nothing_personal(
    async_client, db_async, clock
):
    user = await make_user(db_async)
    old = await start_session(db_async, user)
    await refresh(async_client, old)
    advance(clock, seconds=60)
    await refresh(async_client, old)

    (row,) = await reuse_rows(db_async, user.id)
    assert row.entity_id == str(user.id)
    assert row.actor_user_id is None, "the actor is the system, not the account"
    dumped = repr(row.changes)
    assert "test-agent" not in dumped
    assert "127.0.0.1" not in dumped
    assert user.email not in dumped


# --- Concurrency -----------------------------------------------------------------------


async def test_two_concurrent_refreshes_of_one_secret_make_one_successor(
    async_client, db_async
):
    """End to end: two refreshes race and one successor results.

    Note: rotate_session takes the user row lock first, so this passes even without
    the old-row lock. The lock itself is isolated by
    test_rotation_waits_for_the_old_session_row_lock below."""
    user = await make_user(db_async)
    old = await start_session(db_async, user)

    first, second = await asyncio.gather(
        refresh(async_client, old), refresh(async_client, old)
    )

    assert sorted([first.status_code, second.status_code]) == [200, 401]
    old_row = await stored(db_async, old)
    # Exactly one successor exists for the user, and the old row points at it.
    successor_count = await db_async.scalar(
        select(func.count())
        .select_from(LoginSession)
        .where(LoginSession.user_id == user.id, LoginSession.id != old_row.id)
    )
    assert successor_count == 1
    assert old_row.replaced_by_id is not None
    live = await db_async.scalar(
        select(func.count())
        .select_from(LoginSession)
        .where(LoginSession.user_id == user.id, LoginSession.revoked_at.is_(None))
    )
    assert live == 1


# --- Sessions that were not rotated --------------------------------------------------


async def test_a_session_ended_by_sign_out_keeps_the_plain_401(
    async_client, db_async, clock
):
    user = await make_user(db_async)
    signed_out = await start_session(db_async, user)
    advance(clock, seconds=1)
    other_device = await start_session(db_async, user)
    assert (
        await async_client.post(LOGOUT, json={"session_token": signed_out})
    ).status_code == 200

    advance(clock, seconds=120)
    replay = await refresh(async_client, signed_out)

    assert replay.status_code == 401
    assert (await stored(db_async, other_device)).revoked_at is None
    assert await reuse_rows(db_async, user.id) == []


@pytest.mark.usefixtures("roles", "events_cap")
async def test_an_app_capped_session_replayed_after_grace_ends_its_successor(
    async_client, db_async, clock
):
    user = await make_user(db_async)
    role_id = await db_async.scalar(select(Role.id).where(Role.name == "events-member"))
    db_async.add(UserRoleLink(user_id=user.id, role_id=role_id))
    await db_async.commit()
    signed_in = clock["at"]
    _, old = await sessions.create_session(
        session=db_async,
        user=user,
        app_name="events",
        enforce_approval=False,
    )

    thief = await refresh(async_client, old)
    assert thief.status_code == 200, thief.text
    successor_secret = thief.json()["session_token"]
    successor = await stored(db_async, successor_secret)
    # Refreshing keeps the cap from the original sign-in (ADR-0061).
    assert successor.expires_at <= signed_in + timedelta(hours=CAP_HOURS)

    advance(clock, seconds=31)
    replay = await refresh(async_client, old)

    assert replay.status_code == 401
    assert (await stored(db_async, successor_secret)).revoked_at is not None
    assert await reuse_rows(db_async, user.id)


# --- Audit only when a live session is ended ------------------------------------------


async def test_a_second_replay_writes_no_second_audit_row(
    async_client, db_async, clock
):
    user = await make_user(db_async)
    old = await start_session(db_async, user)
    assert (await refresh(async_client, old)).status_code == 200
    advance(clock, seconds=60)
    assert (await refresh(async_client, old)).status_code == 401
    advance(clock, seconds=60)
    assert (await refresh(async_client, old)).status_code == 401

    assert len(await reuse_rows(db_async, user.id)) == 1


async def test_a_replay_after_the_successor_was_signed_out_writes_nothing(
    async_client, db_async, clock
):
    user = await make_user(db_async)
    old = await start_session(db_async, user)
    successor = (await refresh(async_client, old)).json()["session_token"]
    logged_out = await async_client.post(LOGOUT, json={"session_token": successor})
    assert logged_out.status_code == 200

    advance(clock, seconds=60)
    replay = await refresh(async_client, old)

    assert replay.status_code == 401
    # The same answer as a plain revoked secret: nothing was live to end.
    plain = await refresh(async_client, successor)
    assert replay.json() == plain.json()
    assert await reuse_rows(db_async, user.id) == []


# --- Deterministic lock waits ----------------------------------------------------------


async def wait_until_blocked_by(probe: AsyncSession, blocker_pid: int) -> None:
    """Return once some backend waits on a lock held by ``blocker_pid``.

    Polls pg_stat_activity; each poll first clears the statistics snapshot, because
    Postgres caches it for the whole transaction and the probe's transaction stays
    open. A waiter that has not reached its FOR UPDATE yet is never seen, so a test that
    releases the holder only after this cannot pass by timing alone (#2193)."""
    for _ in range(200):
        await probe.execute(select(func.pg_stat_clear_snapshot()))
        waiting = await probe.scalar(
            select(func.count())
            .select_from(ACTIVITY)
            .where(
                ACTIVITY.c.wait_event_type == "Lock",
                literal(blocker_pid) == any_(func.pg_blocking_pids(ACTIVITY.c.pid)),
            )
        )
        if waiting:
            return
        await asyncio.sleep(0.05)  # sleep-ok: poll interval
    raise AssertionError(f"no backend ever waited on a lock held by {blocker_pid}")


# --- The old-row lock, isolated -------------------------------------------------------


async def test_rotation_waits_for_the_old_session_row_lock(db_async):
    """Only the old session row is held here; the user row is free, so the wait can
    only come from rotate_session's own FOR UPDATE on the old row (#2193)."""
    user = await make_user(db_async)
    old = await start_session(db_async, user)
    old_id = (await stored(db_async, old)).id

    holder = async_session_factory()
    rotator = async_session_factory()
    try:
        await holder.execute(
            select(LoginSession.id).where(LoginSession.id == old_id).with_for_update()
        )
        holder_pid = await holder.scalar(select(func.pg_backend_pid()))
        current = await sessions.get_session_by_secret(
            session=rotator, session_secret=old
        )
        assert current is not None
        rotator_user = await rotator.get(User, user.id)
        assert rotator_user is not None
        task = asyncio.create_task(
            sessions.rotate_session(
                session=rotator, db_session=current, user=rotator_user
            )
        )
        await wait_until_blocked_by(db_async, holder_pid)
        assert not task.done(), "rotation must wait for the old row lock"

        await holder.rollback()
        new_session, _ = await asyncio.wait_for(task, timeout=10)
        assert new_session.id != old_id
        assert (await stored(db_async, old)).replaced_by_id == new_session.id
    finally:
        await holder.close()
        await rotator.close()


# --- Live end: long chains and races with rotation -----------------------------------


async def test_a_chain_longer_than_the_walk_limit_still_ends_its_live_end(
    async_client, db_async, clock, monkeypatch
):
    monkeypatch.setattr(sessions, "MAX_SESSION_CHAIN", 2)
    user = await make_user(db_async)
    old = await start_session(db_async, user)
    secret = old
    for _ in range(5):
        rotated = await refresh(async_client, secret)
        assert rotated.status_code == 200, rotated.text
        secret = rotated.json()["session_token"]

    advance(clock, seconds=60)
    replay = await refresh(async_client, old)

    assert replay.status_code == 401
    assert (await stored(db_async, secret)).revoked_at is not None
    assert len(await reuse_rows(db_async, user.id)) == 1


async def test_a_replay_that_races_a_rotation_of_the_leaf_revokes_the_new_session(
    db_async, clock
):
    """Holder rotates the leaf while the replay waits on its lock. The replay must
    re-check after the lock, follow to the new session and revoke that one."""
    user = await make_user(db_async)
    old = await start_session(db_async, user)
    old_row = await sessions.get_session_by_secret(session=db_async, session_secret=old)
    assert old_row is not None
    _, leaf_secret = await sessions.rotate_session(
        session=db_async, db_session=old_row, user=user
    )
    leaf_id = (await stored(db_async, leaf_secret)).id
    advance(clock, seconds=60)

    holder = async_session_factory()
    replayer = async_session_factory()
    try:
        # The holder takes the locks in rotation's order: the user row, then the leaf.
        await holder.execute(
            select(User.id).where(User.id == user.id).with_for_update()
        )
        await holder.execute(
            select(LoginSession.id).where(LoginSession.id == leaf_id).with_for_update()
        )
        holder_pid = await holder.scalar(select(func.pg_backend_pid()))
        replay_row = await sessions.get_session_by_secret(
            session=replayer, session_secret=old
        )
        assert replay_row is not None
        task = asyncio.create_task(
            sessions.end_reused_session_chain(session=replayer, db_session=replay_row)
        )
        await wait_until_blocked_by(db_async, holder_pid)
        assert not task.done(), "the replay must wait for the holder"

        holder_user = await holder.get(User, user.id)
        assert holder_user is not None
        leaf = await holder.get(LoginSession, leaf_id)
        assert leaf is not None
        _, new_secret = await sessions.rotate_session(
            session=holder, db_session=leaf, user=holder_user
        )

        await asyncio.wait_for(task, timeout=10)

        assert (await stored(db_async, new_secret)).revoked_at is not None
        assert (await stored(db_async, leaf_secret)).revoked_at is not None
        assert len(await reuse_rows(db_async, user.id)) == 1
    finally:
        await holder.close()
        await replayer.close()


# --- Lock order and lock conflicts ------------------------------------------------------


async def test_a_replay_waits_on_the_user_row_while_a_rotation_holds_it(
    db_async, clock
):
    """Regression guard for the lock order, not a deadlock proof.

    A rotation holds the user row and waits on the leaf, which another transaction
    holds. The replay must queue on the user row, the order rotation uses. The old
    leaf-first order also queues behind this rotation, so this test alone does not show
    the cycle is gone. The real-deadlock test below covers the error class, and the
    leaf-race test covers the outcome. Both finish, with the new end revoked."""
    user = await make_user(db_async)
    old = await start_session(db_async, user)
    old_row = await sessions.get_session_by_secret(session=db_async, session_secret=old)
    assert old_row is not None
    _, leaf_secret = await sessions.rotate_session(
        session=db_async, db_session=old_row, user=user
    )
    leaf_id = (await stored(db_async, leaf_secret)).id
    advance(clock, seconds=60)

    blocker = async_session_factory()
    rotator = async_session_factory()
    replayer = async_session_factory()
    try:
        await blocker.execute(
            select(LoginSession.id).where(LoginSession.id == leaf_id).with_for_update()
        )
        blocker_pid = await blocker.scalar(select(func.pg_backend_pid()))
        rotator_pid = await rotator.scalar(select(func.pg_backend_pid()))
        rotator_user = await rotator.get(User, user.id)
        leaf_for_rotation = await sessions.get_session_by_secret(
            session=rotator, session_secret=leaf_secret
        )
        assert rotator_user is not None
        assert leaf_for_rotation is not None
        rotation = asyncio.create_task(
            sessions.rotate_session(
                session=rotator, db_session=leaf_for_rotation, user=rotator_user
            )
        )
        await wait_until_blocked_by(db_async, blocker_pid)

        replay_row = await sessions.get_session_by_secret(
            session=replayer, session_secret=old
        )
        assert replay_row is not None
        replay = asyncio.create_task(
            sessions.end_reused_session_chain(session=replayer, db_session=replay_row)
        )
        await wait_until_blocked_by(db_async, rotator_pid)
        assert not replay.done(), "the replay must queue behind the rotation"

        await blocker.rollback()
        new_session, new_secret = await asyncio.wait_for(rotation, timeout=10)
        await asyncio.wait_for(replay, timeout=10)

        assert new_session.id != leaf_id
        assert (await stored(db_async, new_secret)).revoked_at is not None
        assert len(await reuse_rows(db_async, user.id)) == 1
    finally:
        await blocker.close()
        await rotator.close()
        await replayer.close()


async def test_a_real_deadlock_is_reported_with_sqlstate_40p01(db_async):
    """Two transactions take two session rows in opposite order. Postgres aborts one
    with 40P01, and the error must carry that sqlstate on ``orig``, which the retry
    relies on (#2193)."""
    user = await make_user(db_async)
    first_id = (await stored(db_async, await start_session(db_async, user))).id
    second_id = (await stored(db_async, await start_session(db_async, user))).id

    a = async_session_factory()
    b = async_session_factory()
    try:
        await a.execute(
            select(LoginSession.id).where(LoginSession.id == first_id).with_for_update()
        )
        await b.execute(
            select(LoginSession.id)
            .where(LoginSession.id == second_id)
            .with_for_update()
        )
        b_pid = await b.scalar(select(func.pg_backend_pid()))
        waiter = asyncio.create_task(
            a.execute(
                select(LoginSession.id)
                .where(LoginSession.id == second_id)
                .with_for_update()
            )
        )
        await wait_until_blocked_by(db_async, b_pid)
        cycle = asyncio.create_task(
            b.execute(
                select(LoginSession.id)
                .where(LoginSession.id == first_id)
                .with_for_update()
            )
        )
        results = await asyncio.wait_for(
            asyncio.gather(waiter, cycle, return_exceptions=True), timeout=30
        )
    finally:
        await a.close()
        await b.close()

    errors = [result for result in results if isinstance(result, BaseException)]
    assert len(errors) == 1, results
    (victim,) = errors
    assert isinstance(victim, DBAPIError)
    assert getattr(victim.orig, "sqlstate", None) == "40P01"


# --- Lock conflicts in the replay check ----------------------------------------------


class FakeLockConflict(Exception):
    sqlstate = "40P01"


class FakeUniqueViolation(Exception):
    sqlstate = "23505"


async def test_a_lock_conflict_in_the_replay_check_is_retried_and_still_answers_401(
    async_client, db_async, clock, monkeypatch
):
    user = await make_user(db_async)
    old = await start_session(db_async, user)
    assert (await refresh(async_client, old)).status_code == 200
    advance(clock, seconds=60)

    real = sessions.end_reused_session_chain
    calls: list[int] = []

    async def conflicted_once(*, session, db_session):
        calls.append(1)
        if len(calls) == 1:
            raise DBAPIError("SELECT 1", {}, FakeLockConflict("deadlock detected"))
        await real(session=session, db_session=db_session)

    monkeypatch.setattr(sessions, "end_reused_session_chain", conflicted_once)
    replay = await refresh(async_client, old)

    assert replay.status_code == 401
    assert len(calls) == 2
    assert len(await reuse_rows(db_async, user.id)) == 1


async def test_a_lock_conflict_on_both_attempts_is_deferred_to_the_worker(
    async_client, db_async, clock, monkeypatch
):
    user = await make_user(db_async)
    old = await start_session(db_async, user)
    rotated = await refresh(async_client, old)
    assert rotated.status_code == 200, rotated.text
    successor = rotated.json()["session_token"]
    advance(clock, seconds=60)

    calls: list[int] = []

    async def always_conflicts(**_kwargs: object) -> None:
        calls.append(1)
        raise DBAPIError("SELECT 1", {}, FakeLockConflict("deadlock detected"))

    monkeypatch.setattr(sessions, "end_reused_session_chain", always_conflicts)
    replay = await refresh(async_client, old)

    # The answer is still 401, the successor is not ended inline, and no audit row yet.
    assert replay.status_code == 401
    assert len(calls) == 2
    assert (await stored(db_async, successor)).revoked_at is None
    assert await reuse_rows(db_async, user.id) == []
    queued = (
        (
            await db_async.execute(
                select(Outbox).where(Outbox.topic == sessions.REPLAY_CHAIN_END_TOPIC)
            )
        )
        .scalars()
        .all()
    )
    assert len(queued) == 1

    # The worker's handler ends the chain, and writes the audit row once.
    (row,) = queued
    message = OutboxMessage(
        id=row.id,
        organisation_id=None,
        topic=row.topic,
        payload=row.payload,
        dedupe_key=row.dedupe_key,
        attempts=0,
    )
    await outbox_handlers.end_session_chain(db_async, message)
    await db_async.commit()

    assert (await stored(db_async, successor)).revoked_at is not None
    assert len(await reuse_rows(db_async, user.id)) == 1


async def test_a_replay_on_the_access_token_route_ends_the_chain_after_grace(
    async_client, db_async, clock
):
    user = await make_user(db_async)
    old = await start_session(db_async, user)
    successor = (await refresh(async_client, old)).json()["session_token"]
    advance(clock, seconds=60)

    replay = await async_client.post(ACCESS, json={"session_token": old})

    assert replay.status_code == 401
    assert (await stored(db_async, successor)).revoked_at is not None
    assert len(await reuse_rows(db_async, user.id)) == 1


async def test_a_replay_on_the_session_lookup_used_by_cookies_ends_the_chain(
    async_client, db_async, clock
):
    """Cookie sessions (browser.get_cookie_user) and app handoff resolve secrets with
    get_active_session_by_secret, the same lookup as the access-token route."""
    user = await make_user(db_async)
    old = await start_session(db_async, user)
    successor = (await refresh(async_client, old)).json()["session_token"]
    advance(clock, seconds=60)

    found = await sessions.get_active_session_by_secret(
        session=db_async, session_secret=old
    )

    assert found is None
    assert (await stored(db_async, successor)).revoked_at is not None
    assert len(await reuse_rows(db_async, user.id)) == 1


async def test_a_non_retryable_database_error_propagates(db_async, monkeypatch):
    user = await make_user(db_async)
    secret = await start_session(db_async, user)
    row = await sessions.get_session_by_secret(session=db_async, session_secret=secret)
    assert row is not None
    calls: list[int] = []

    async def unique_violation(**_kwargs: object) -> None:
        calls.append(1)
        raise DBAPIError("SELECT 1", {}, FakeUniqueViolation("duplicate key"))

    monkeypatch.setattr(sessions, "end_reused_session_chain", unique_violation)
    with pytest.raises(DBAPIError):
        await sessions.end_reused_session_chain_with_retry(
            session=db_async, secret=secret, db_session=row
        )
    assert len(calls) == 1


# --- An ended chain costs one read ----------------------------------------------------


async def test_a_replay_of_an_ended_chain_takes_no_lock_and_writes_nothing(
    db_async, clock
):
    user = await make_user(db_async)
    old = await start_session(db_async, user)
    old_row = await sessions.get_session_by_secret(session=db_async, session_secret=old)
    assert old_row is not None
    await sessions.rotate_session(session=db_async, db_session=old_row, user=user)
    advance(clock, seconds=60)

    first = await sessions.get_session_by_secret(session=db_async, session_secret=old)
    assert first is not None
    await sessions.end_reused_session_chain(session=db_async, db_session=first)
    assert len(await reuse_rows(db_async, user.id)) == 1

    # Another transaction holds the user row. A second replay of the ended chain must
    # not wait for it: no lock is taken, and no row is written.
    holder = async_session_factory()
    replayer = async_session_factory()
    try:
        await holder.execute(
            select(User.id).where(User.id == user.id).with_for_update()
        )
        again = await sessions.get_session_by_secret(
            session=replayer, session_secret=old
        )
        assert again is not None
        await asyncio.wait_for(
            sessions.end_reused_session_chain(session=replayer, db_session=again),
            timeout=5,
        )
    finally:
        await holder.close()
        await replayer.close()
    assert len(await reuse_rows(db_async, user.id)) == 1


@pytest.fixture
async def roles(db_async):
    await seed_permissions_and_roles_async(db_async)


async def queued_chain_ends(db: AsyncSession) -> list[Outbox]:
    return list(
        (
            await db.execute(
                select(Outbox)
                .where(Outbox.topic == sessions.REPLAY_CHAIN_END_TOPIC)
                .order_by(Outbox.created_at, Outbox.dedupe_key)
            )
        )
        .scalars()
        .all()
    )


def chain_end_message(row: Outbox) -> OutboxMessage:
    return OutboxMessage(
        id=row.id,
        organisation_id=None,
        topic=row.topic,
        payload=row.payload,
        dedupe_key=row.dedupe_key,
        attempts=0,
    )


async def test_a_deferral_after_the_chain_rotated_again_is_not_swallowed(
    async_client, db_async, clock
):
    user = await make_user(db_async)
    old = await start_session(db_async, user)
    first = (await refresh(async_client, old)).json()["session_token"]
    advance(clock, seconds=60)
    replayed = await stored(db_async, old)

    await sessions._defer_chain_end(session=db_async, replayed_id=replayed.id)
    second = (await refresh(async_client, first)).json()["session_token"]
    await sessions._defer_chain_end(session=db_async, replayed_id=replayed.id)

    rows = await queued_chain_ends(db_async)
    assert len({row.dedupe_key for row in rows}) == 2

    second_id = (await stored(db_async, second)).id
    (newest,) = [row for row in rows if row.dedupe_key.endswith(str(second_id))]
    await outbox_handlers.end_session_chain(db_async, chain_end_message(newest))
    await db_async.commit()
    assert (await stored(db_async, second)).revoked_at is not None
    assert len(await reuse_rows(db_async, user.id)) == 1


async def test_a_repeated_deferral_for_the_same_live_end_is_still_deduped(
    async_client, db_async, clock
):
    user = await make_user(db_async)
    old = await start_session(db_async, user)
    await refresh(async_client, old)
    advance(clock, seconds=60)
    replayed = await stored(db_async, old)

    await sessions._defer_chain_end(session=db_async, replayed_id=replayed.id)
    await sessions._defer_chain_end(session=db_async, replayed_id=replayed.id)

    assert len(await queued_chain_ends(db_async)) == 1


async def test_a_dead_row_does_not_block_a_new_deferral(async_client, db_async, clock):
    user = await make_user(db_async)
    old = await start_session(db_async, user)
    successor = (await refresh(async_client, old)).json()["session_token"]
    advance(clock, seconds=60)
    replayed = await stored(db_async, old)

    await sessions._defer_chain_end(session=db_async, replayed_id=replayed.id)
    (row,) = await queued_chain_ends(db_async)
    row.status = "dead"
    await db_async.commit()

    await sessions._defer_chain_end(session=db_async, replayed_id=replayed.id)
    await sessions._defer_chain_end(session=db_async, replayed_id=replayed.id)

    rows = await queued_chain_ends(db_async)
    live = [r for r in rows if r.status == "pending"]
    assert len(rows) == 2
    assert len(live) == 1

    await outbox_handlers.end_session_chain(db_async, chain_end_message(live[0]))
    await db_async.commit()
    assert (await stored(db_async, successor)).revoked_at is not None


async def test_a_purged_base_row_does_not_swallow_the_next_deferral(
    async_client, db_async, clock
):
    """Retention purged the bare-key row while ``:1`` is still dead: the next suffix
    comes from the highest one in use, not from a count."""
    user = await make_user(db_async)
    old = await start_session(db_async, user)
    await refresh(async_client, old)
    advance(clock, seconds=60)
    replayed = await stored(db_async, old)

    await sessions._defer_chain_end(session=db_async, replayed_id=replayed.id)
    (base_row,) = await queued_chain_ends(db_async)
    base_key = base_row.dedupe_key
    base_row.status = "dead"
    await db_async.commit()
    await sessions._defer_chain_end(session=db_async, replayed_id=replayed.id)
    one = next(r for r in await queued_chain_ends(db_async) if r.dedupe_key != base_key)
    one.status = "dead"
    await db_async.delete(base_row)
    await db_async.commit()

    await sessions._defer_chain_end(session=db_async, replayed_id=replayed.id)

    pending = [r for r in await queued_chain_ends(db_async) if r.status == "pending"]
    assert [r.dedupe_key for r in pending] == [f"{base_key}:2"]
