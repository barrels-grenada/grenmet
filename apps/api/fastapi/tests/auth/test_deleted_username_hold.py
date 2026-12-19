"""A deleted account's username stays unavailable to everyone for 90 days (#2685)."""

import asyncio
import hashlib
import secrets
import uuid
from datetime import datetime, timedelta

import httpx
import pytest
from sqlalchemy import inspect, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import placeholders, service, usernames
from src.auth.models import DeletedUsernameHold, HeldUsername, User
from src.database import async_session_factory
from src.exceptions import AppException
from src.orm import Base
from src.utils.datetime import utc_now
from src.utils.email_hash import hash_username
from src.worker import retention
from tests.factories import make_user
from tests.naive_time import naive_utc
from tests.organisations.support import headers_for
from tests.utils.lock_waits import wait_until_blocked

ME = "/api/v1/auth/users/me/username"


async def _choose(client: httpx.AsyncClient, user: User, name: str) -> httpx.Response:
    return await client.put(ME, headers=headers_for(user), json={"username": name})


async def _named(db: AsyncSession, name: str) -> User:
    user = await make_user(db)
    user.username = name
    await db.commit()
    return user


async def _delete(db: AsyncSession, user: User) -> None:
    await service.delete_user(session=db, user=user)


async def _hold(db: AsyncSession, name: str) -> DeletedUsernameHold:
    db.expire_all()
    row = await db.get(DeletedUsernameHold, hash_username(name))
    assert row is not None
    return row


# Refusal ----------------------------------------------------------------------


async def test_a_deleted_name_is_refused_like_any_taken_or_held_name(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    await _delete(db_async, await _named(db_async, "gone.person"))
    await _named(db_async, "taken.person")
    mover = await _named(db_async, "moved.person")
    assert (await _choose(async_client, mover, "moved.on")).status_code == 200
    asker = await make_user(db_async)

    deleted = await _choose(async_client, asker, "gone.person")
    taken = await _choose(async_client, asker, "taken.person")
    held = await _choose(async_client, asker, "moved.person")

    assert deleted.status_code == taken.status_code == held.status_code == 409
    assert deleted.json() == taken.json() == held.json()
    assert usernames.UNAVAILABLE_MESSAGE in deleted.text


async def test_every_other_path_refuses_a_deleted_name_the_same_way(
    db_async: AsyncSession,
) -> None:
    await _delete(db_async, await _named(db_async, "gone.person"))
    agent, target = await make_user(db_async), await make_user(db_async)

    with pytest.raises(AppException) as created:
        await usernames.require_creatable(db_async, "gone.person")
    with pytest.raises(AppException) as seeded:
        await usernames.require_creatable(db_async, "gone.person", bootstrap=True)
    with pytest.raises(AppException) as changed:
        await usernames.admin_change(
            session=db_async,
            actor=agent,
            user=target,
            raw="gone.person",
            reason="asked for it",
        )

    for refusal in (created, seeded, changed):
        assert refusal.value.status_code == 409
        assert refusal.value.message == usernames.UNAVAILABLE_MESSAGE


async def test_the_refusal_ignores_letter_case(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    # A name from before the format rule can hold capitals.
    await _delete(db_async, await _named(db_async, "Mixed.Case"))
    asker = await make_user(db_async)

    for attempt in ("mixed.case", "MIXED.CASE", "  Mixed.Case "):
        refused = await _choose(async_client, asker, attempt)
        assert refused.status_code == 409, refused.text


async def test_a_new_account_with_the_same_email_cannot_take_the_name_back(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    email = f"returning-{uuid.uuid4().hex[:10]}@example.org"
    first = await make_user(db_async, email=email)
    first.username = "my.old.name"
    await db_async.commit()
    await _delete(db_async, first)

    again = await make_user(db_async, email=email)
    refused = await _choose(async_client, again, "my.old.name")

    assert refused.status_code == 409, refused.text
    assert refused.json()["detail"] == usernames.UNAVAILABLE_MESSAGE


async def test_suggestions_and_sign_up_names_skip_a_deleted_name(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.auth import app_service

    await _delete(db_async, await _named(db_async, "kezia.noel"))
    await _delete(db_async, await _named(db_async, "kezia_aaaaaa"))
    person = await make_user(db_async)
    person.first_name, person.last_name = "Kezia", "Noel"
    await db_async.commit()

    offered = await usernames.suggestions(db_async, person)

    assert offered
    assert "kezia.noel" not in offered
    suffixes = iter(["aaaaaa", "bbbbbb"])
    monkeypatch.setattr(secrets, "token_hex", lambda _n: next(suffixes))
    assert (
        await app_service._unique_username(db_async, "kezia@example.com")
        == "kezia_bbbbbb"
    )


# The 90 days --------------------------------------------------------------------


def test_the_hold_ends_on_the_monday_after_90_days() -> None:
    # Saturday 5 Dec 2026 + 90 days is Friday 5 Mar 2027; the Monday after is 8 Mar.
    deleted_at = naive_utc(2026, 12, 5, 14, 30, 12)

    until = usernames.deleted_hold_until(deleted_at)

    assert until == naive_utc(2027, 3, 8)
    # Every deletion in the same seven days shares the expiry: only that window shows.
    window = [naive_utc(2026, 12, 1), naive_utc(2026, 12, 7, 23, 59, 59)]
    assert {usernames.deleted_hold_until(moment) for moment in window} == {until}
    assert usernames.deleted_hold_until(naive_utc(2026, 11, 30, 23, 59, 59)) == (
        naive_utc(2027, 3, 1)
    )
    assert usernames.deleted_hold_until(naive_utc(2026, 12, 8)) == naive_utc(
        2027, 3, 15
    )


@pytest.mark.parametrize("offset_hours", range(0, 24 * 7, 5))
def test_the_hold_is_never_shorter_than_90_days_or_longer_than_97(
    offset_hours: int,
) -> None:
    deleted_at = naive_utc(2026, 12, 5, 0, 0, 1) + timedelta(hours=offset_hours)

    until = usernames.deleted_hold_until(deleted_at)

    assert until.weekday() == 0
    assert until.time() == datetime.min.time()
    assert timedelta(days=90) < until - deleted_at <= timedelta(days=97)


async def test_the_name_is_refused_for_90_days_and_free_after_the_expiry(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    deleted_at = utc_now()
    await _delete(db_async, await _named(db_async, "gone.person"))
    until = (await _hold(db_async, "gone.person")).held_until
    assert timedelta(days=90) < until - deleted_at <= timedelta(days=97)
    asker = await make_user(db_async)

    moments = [deleted_at + timedelta(days=day) for day in (1, 89, 90)]
    for later in [*moments, until - timedelta(seconds=1)]:
        monkeypatch.setattr(usernames, "utc_now", lambda later=later: later)
        refused = await _choose(async_client, asker, "gone.person")
        assert refused.status_code == 409, f"{later}: {refused.text}"

    monkeypatch.setattr(usernames, "utc_now", lambda: until)
    freed = await _choose(async_client, asker, "gone.person")

    assert freed.status_code == 200, freed.text
    assert freed.json()["username"] == "gone.person"


async def test_the_expiry_is_compared_in_the_database(db_async: AsyncSession) -> None:
    await _delete(db_async, await _named(db_async, "gone.person"))
    until = (await _hold(db_async, "gone.person")).held_until
    asker = uuid.uuid4()

    async def blocked(now: datetime) -> set[str]:
        return await usernames.unavailable_names(
            db_async, {"gone.person", "never.used"}, user_id=asker, now=now
        )

    assert await blocked(until - timedelta(seconds=1)) == {"gone.person"}
    assert await blocked(until) == set()


# What is stored -----------------------------------------------------------------


async def test_the_stored_row_carries_no_reference_to_the_deleted_account(
    db_async: AsyncSession,
) -> None:
    user = await _named(db_async, "gone.person")
    user_id, email = user.id, user.email
    before = utc_now()

    await _delete(db_async, user)

    columns = {column.key for column in inspect(DeletedUsernameHold).columns}
    assert columns == {"name_hash", "held_until"}
    assert not DeletedUsernameHold.__table__.foreign_keys
    rows = (await db_async.scalars(select(DeletedUsernameHold))).all()
    mine = [row for row in rows if row.name_hash == hash_username("gone.person")]
    assert len(mine) == 1
    name_hash, held_until = mine[0].name_hash, mine[0].held_until
    db_async.expire_all()
    gone = await db_async.get(User, user_id)
    assert gone is not None
    assert placeholders.is_placeholder_username(gone.username)
    stored = f"{name_hash} {held_until.isoformat()}"
    for secret in ("gone.person", str(user_id), user_id.hex, email, gone.username):
        assert secret not in stored
    # Keyed: not the plain hash anyone could compute from a list of names.
    assert name_hash != hashlib.sha256(b"gone.person").hexdigest()
    assert name_hash != hashlib.sha256(b"username:gone.person").hexdigest()
    assert len(name_hash) == 64
    # A Monday at midnight: the row shows the week of the deletion, not its time.
    assert held_until.time() == datetime.min.time()
    assert held_until.weekday() == 0
    assert timedelta(days=90) < held_until - before <= timedelta(days=97)


def test_the_hash_is_keyed_and_ignores_case() -> None:
    assert hash_username("Gone.Person ") == hash_username("gone.person")
    assert hash_username("gone.person") != hash_username("gone.persom")
    assert hash_username("gone.person", pepper="a") != hash_username(
        "gone.person", pepper="b"
    )


async def test_earlier_held_names_stay_held_for_90_days_from_the_deletion(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await _named(db_async, "first.name")
    user_id = user.id
    assert (await _choose(async_client, user, "second.name")).status_code == 200
    # An earlier hold with five days left, and one that ran out already.
    db_async.add_all(
        [
            HeldUsername(
                username_lower="nearly.free",
                user_id=user_id,
                held_until=utc_now() + timedelta(days=5),
            ),
            HeldUsername(
                username_lower="long.gone",
                user_id=user_id,
                held_until=utc_now() - timedelta(days=1),
            ),
        ]
    )
    await db_async.commit()
    reloaded = await db_async.get(User, user_id)
    assert reloaded is not None

    await _delete(db_async, reloaded)

    # No row links the names to the account any more.
    assert (
        await db_async.scalar(
            select(HeldUsername).where(HeldUsername.user_id == user_id)
        )
        is None
    )
    expected = usernames.deleted_hold_until(utc_now())
    for name in ("first.name", "second.name", "nearly.free"):
        assert (await _hold(db_async, name)).held_until == expected
    assert await db_async.get(DeletedUsernameHold, hash_username("long.gone")) is None
    asker = await make_user(db_async)
    for name in ("first.name", "second.name", "nearly.free"):
        assert (await _choose(async_client, asker, name)).status_code == 409
    assert (await _choose(async_client, asker, "long.gone")).status_code == 200


async def test_deleting_the_next_owner_of_a_name_renews_a_leftover_hold(
    db_async: AsyncSession,
) -> None:
    await _delete(db_async, await _named(db_async, "twice.gone"))
    row = await _hold(db_async, "twice.gone")
    row.held_until = utc_now() - timedelta(days=3)
    await db_async.commit()

    await _delete(db_async, await _named(db_async, "twice.gone"))

    renewed = await _hold(db_async, "twice.gone")
    assert renewed.held_until == usernames.deleted_hold_until(utc_now())


async def test_a_second_deletion_adds_no_hold_for_the_placeholder(
    db_async: AsyncSession,
) -> None:
    user = await _named(db_async, "gone.person")
    user_id = user.id
    await _delete(db_async, user)
    again = await db_async.get(User, user_id)
    assert again is not None
    placeholder = again.username

    await _delete(db_async, again)

    assert await db_async.get(DeletedUsernameHold, hash_username(placeholder)) is None


async def test_the_purge_removes_only_expired_holds(db_async: AsyncSession) -> None:
    await _delete(db_async, await _named(db_async, "expired.hold"))
    await _delete(db_async, await _named(db_async, "live.hold"))
    owner_id = (await make_user(db_async)).id
    (await _hold(db_async, "expired.hold")).held_until = utc_now() - timedelta(days=1)
    db_async.add_all(
        [
            HeldUsername(
                username_lower="old.rename",
                user_id=owner_id,
                held_until=utc_now() - timedelta(days=1),
            ),
            HeldUsername(
                username_lower="new.rename",
                user_id=owner_id,
                held_until=utc_now() + timedelta(days=30),
            ),
        ]
    )
    await db_async.commit()

    result = await retention.purge_expired(session=db_async)

    assert result.username_holds >= 2
    assert result.total >= result.username_holds
    db_async.expire_all()
    assert (
        await db_async.get(DeletedUsernameHold, hash_username("expired.hold")) is None
    )
    assert await db_async.get(DeletedUsernameHold, hash_username("live.hold"))
    left = set(await db_async.scalars(select(HeldUsername.username_lower)))
    assert "old.rename" not in left
    assert "new.rename" in left


async def test_the_purge_removes_a_rename_row_a_deletion_left_behind(
    db_async: AsyncSession,
) -> None:
    # The previous release's deletion did not remove the migration's log row (#2693);
    # a replayed deletion returns early, so the daily purge is what clears it.
    from src.auth.models import UsernameRename

    gone, living = await _named(db_async, "gone.person"), await make_user(db_async)
    gone_id, living_id = gone.id, living.id
    await _delete(db_async, gone)
    for account_id in (gone_id, living_id):
        db_async.add(
            UsernameRename(
                user_id=account_id, original_username="Old.Name", renamed_to="old.name"
            )
        )
    await db_async.commit()

    result = await retention.purge_expired(session=db_async)

    assert result.username_renames == 1
    assert result.total >= 1
    left = set(await db_async.scalars(select(UsernameRename.user_id)))
    assert left == {living_id}


# Concurrency ----------------------------------------------------------------------


async def test_a_claim_during_the_deletion_never_sees_the_name_free(
    db_async: AsyncSession,
) -> None:
    user = await _named(db_async, "racing.name")
    user_id = user.id
    assert user.username == "racing.name"
    asker = uuid.uuid4()

    async def blocked(session: AsyncSession) -> set[str]:
        found = await usernames.unavailable_names(
            session, {"racing.name"}, user_id=asker, now=utc_now()
        )
        await session.rollback()
        return found

    async with async_session_factory() as deleting, async_session_factory() as other:
        person = await deleting.get(User, user_id)
        assert person is not None
        await usernames.hold_for_deleted_account(deleting, user=person, now=utc_now())
        person.username = placeholders.placeholder_username(
            placeholders.new_placeholder_token()
        )
        await deleting.flush()
        # Not committed: everyone else still sees the account using the name.
        assert await blocked(other) == {"racing.name"}
        await deleting.commit()
        # Committed: the account let go and the hold took over in the same step.
        assert await blocked(other) == {"racing.name"}


async def test_concurrent_deletion_and_claims_never_hand_the_name_over(
    db_async: AsyncSession,
) -> None:
    names = [f"contested.{n}" for n in range(4)]
    owners = [(await _named(db_async, name)).id for name in names]
    claimers = [(await make_user(db_async)).id for _ in names]

    async def remove(user_id: uuid.UUID) -> str:
        async with async_session_factory() as session:
            person = await session.get(User, user_id)
            assert person is not None
            await service.delete_user(session=session, user=person)
        return "deleted"

    async def claim(user_id: uuid.UUID, name: str) -> str:
        async with async_session_factory() as session:
            person = await session.get(User, user_id)
            assert person is not None
            try:
                await usernames.choose_own(session=session, user=person, raw=name)
            except AppException as refused:
                return str(refused.status_code)
            return "ok"

    results = await asyncio.gather(
        *(remove(owner) for owner in owners),
        *(claim(claimer, name) for claimer, name in zip(claimers, names, strict=True)),
    )

    assert results == ["deleted"] * 4 + ["409"] * 4
    db_async.expire_all()
    for claimer in claimers:
        person = await db_async.get(User, claimer)
        assert person is not None
        assert person.username not in names


async def test_a_rename_in_flight_finishes_before_the_deletion_reads_the_names(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    user = await _named(db_async, "before.rename")
    user_id = user.id
    renamed = asyncio.Event()
    may_commit = asyncio.Event()
    real_commit = usernames._commit

    async def slow_commit(session: AsyncSession, person: User) -> None:
        # The rename holds the account row lock, uncommitted, until the test lets go.
        renamed.set()
        await may_commit.wait()
        await real_commit(session, person)

    monkeypatch.setattr(usernames, "_commit", slow_commit)

    async def rename() -> None:
        async with async_session_factory() as session:
            person = await session.get(User, user_id)
            assert person is not None
            await usernames.choose_own(session=session, user=person, raw="after.rename")

    async def remove() -> None:
        async with async_session_factory() as session:
            person = await session.get(User, user_id)
            assert person is not None
            await service.delete_user(session=session, user=person)

    renaming = asyncio.create_task(rename())
    await renamed.wait()
    deleting = asyncio.create_task(remove())
    await wait_until_blocked()
    # The deletion waits for the rename's row lock; it has not read the old name.
    assert not deleting.done()
    may_commit.set()
    await asyncio.gather(renaming, deleting)

    db_async.expire_all()
    gone = await db_async.get(User, user_id)
    assert gone is not None
    assert placeholders.is_placeholder_username(gone.username)
    # Both names are held, and no row is left that names the deleted account.
    for name in ("before.rename", "after.rename"):
        assert await db_async.get(DeletedUsernameHold, hash_username(name))
    assert (
        await db_async.scalar(
            select(HeldUsername).where(HeldUsername.user_id == user_id)
        )
        is None
    )


@pytest.mark.parametrize("path", ["own", "support"])
async def test_a_rename_that_waited_for_the_deletion_is_refused(
    db_async: AsyncSession, path: str
) -> None:
    user = await _named(db_async, "about.to.go")
    user_id = user.id
    agent_id = (await make_user(db_async)).id

    async def rename() -> None:
        async with async_session_factory() as session:
            # Read before the deletion commits, as a request already in flight is.
            person = await session.get(User, user_id)
            agent = await session.get(User, agent_id)
            assert person is not None
            assert agent is not None
            assert person.username == "about.to.go"
            waiting.set()
            if path == "own":
                await usernames.choose_own(session=session, user=person, raw="too.late")
            else:
                await usernames.admin_change(
                    session=session,
                    actor=agent,
                    user=person,
                    raw="too.late",
                    reason="asked for it",
                )

    waiting = asyncio.Event()
    async with async_session_factory() as deleting:
        person = await deleting.get(User, user_id)
        assert person is not None
        await usernames.lock_for_deletion(deleting, person)
        renaming = asyncio.create_task(rename())
        await waiting.wait()
        await wait_until_blocked()
        assert not renaming.done()
        await service.delete_user(session=deleting, user=person)

    with pytest.raises(AppException) as refused:
        await renaming

    assert refused.value.status_code == 409
    assert refused.value.message == usernames.DELETED_MESSAGE
    db_async.expire_all()
    gone = await db_async.get(User, user_id)
    assert gone is not None
    assert placeholders.is_placeholder_username(gone.username)
    assert await db_async.get(DeletedUsernameHold, hash_username("too.late")) is None


# Review follow-ups -----------------------------------------------------------------


async def test_two_names_that_hash_alike_do_not_break_the_deletion(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    # A name from before the format rule can hold capitals (outer spaces are trimmed
    # and refused by the database since #2693). With a held row for the same name in
    # lower case, the account has two names with one hash.
    user = await _named(db_async, "Alice")
    user_id = user.id
    db_async.add(
        HeldUsername(
            username_lower="alice",
            user_id=user_id,
            held_until=utc_now() + timedelta(days=5),
        )
    )
    await db_async.commit()
    assert hash_username("Alice") == hash_username("alice")
    reloaded = await db_async.get(User, user_id)
    assert reloaded is not None

    await _delete(db_async, reloaded)

    db_async.expire_all()
    gone = await db_async.get(User, user_id)
    assert gone is not None
    assert placeholders.is_placeholder_username(gone.username)
    assert (await _hold(db_async, "alice")).held_until == (
        usernames.deleted_hold_until(utc_now())
    )
    asker = await make_user(db_async)
    assert (await _choose(async_client, asker, "alice")).status_code == 409


@pytest.mark.parametrize("kind", ["deleted", "renamed"])
async def test_the_purge_spares_a_hold_renewed_while_it_waited(
    db_async: AsyncSession, kind: str
) -> None:
    owner_id = (await make_user(db_async)).id
    now = utc_now()
    expired = now - timedelta(days=1)
    renewed_until = now + timedelta(days=90)
    if kind == "deleted":
        name_hash = hash_username("renewed.name")
        db_async.add(DeletedUsernameHold(name_hash=name_hash, held_until=expired))
        await db_async.commit()
        model: type[Base] = DeletedUsernameHold
        is_row = DeletedUsernameHold.name_hash == name_hash
        is_expired = DeletedUsernameHold.held_until <= now
        held_until = DeletedUsernameHold.held_until
    else:
        row = HeldUsername(
            username_lower="renewed.name", user_id=owner_id, held_until=expired
        )
        db_async.add(row)
        await db_async.commit()
        model = HeldUsername
        is_row = HeldUsername.id == row.id
        is_expired = HeldUsername.held_until <= now
        held_until = HeldUsername.held_until

    async def purge() -> int:
        async with async_session_factory() as session:
            return await retention._delete_batched(session, model, is_expired)

    async with async_session_factory() as renewing:
        # Uncommitted renewal: this transaction holds the row lock.
        await renewing.execute(
            update(model).where(is_row).values(held_until=renewed_until)
        )
        # The purge has picked the expired row and waits for that lock.
        purging = asyncio.create_task(purge())
        await wait_until_blocked()
        assert not purging.done()
        await renewing.commit()

    assert await purging == 0
    assert await db_async.scalar(select(held_until).where(is_row)) == renewed_until
