"""The lock and unlock of a staff app's session (ADR-0086, amended 27 Dec 2026)."""

import uuid
from datetime import timedelta
from typing import Any

import pytest
from fakeredis import FakeAsyncRedis
from pydantic import SecretStr
from sqlalchemy import select, update

from src.audit.models import AuditEntry
from src.auth import (
    account_security,
    app_service,
    session_lock,
    session_policy,
    sessions,
)
from src.auth.apps import get_app
from src.auth.audit_events import SESSION_REVOKED
from src.auth.config import auth_settings
from src.auth.lockout import (
    SIGNED_IN,
    factor_lockout,
    login_address_lockout,
    login_lockout,
    passkey_fail_account_limit,
    passkey_make_limit,
    record_sign_in_failure,
)
from src.auth.models import Session as LoginSession
from src.auth.models import User
from src.auth.passkeys.models import PasskeyCredential
from src.auth.utils import get_password_hash
from src.database import async_session_factory
from src.exceptions import AppException
from src.feature_flags import service as flag_service
from src.feature_flags.models import FeatureFlag
from src.rate_limit import limiter
from src.utils.datetime import utc_now
from tests.auth.test_passkeys import add_passkey, authenticator, staff_person
from tests.factories import make_user

SESSIONS = "/api/v1/auth/sessions"
PASSWORD = "a-long-enough-password"


@pytest.fixture
def clock(monkeypatch):
    now = {"at": utc_now()}
    for module in (sessions, session_policy, session_lock, app_service):
        monkeypatch.setattr(module, "utc_now", lambda: now["at"])
    return now


@pytest.fixture(autouse=True)
async def switches(monkeypatch, db_async):
    for limit in (passkey_fail_account_limit, passkey_make_limit):
        monkeypatch.setattr(limit, "_enabled", False)
    for lockout in (factor_lockout, login_lockout, login_address_lockout):
        monkeypatch.setattr(lockout, "_client", FakeAsyncRedis(decode_responses=True))
        monkeypatch.setattr(lockout, "_enabled", True)
    for key in ("GAA_ADMIN_SSO_CLIENT_SECRET", "HR_SSO_CLIENT_SECRET"):
        if hasattr(auth_settings, key):
            monkeypatch.setattr(auth_settings, key, SecretStr("test-client-secret-32"))
    db_async.add(FeatureFlag(key="passkeys", enabled=True, audience={"everyone": True}))
    await db_async.commit()
    flag_service.clear_cache()
    yield
    flag_service.clear_cache()


def advance(clock, **delta) -> None:
    clock["at"] = clock["at"] + timedelta(**delta)


class Browser:
    """One sign-in: the account session and the apps opened from it."""

    def __init__(self, db: Any, user: User) -> None:
        self.db, self.user = db, user
        self.browser_id = uuid.uuid4()
        self.signed_in_at = sessions.utc_now()

    async def open(self, app_name: str | None) -> tuple[LoginSession, str]:
        return await sessions.create_session(
            session=self.db,
            user=self.user,
            app_name=app_name,
            browser_id=self.browser_id,
            enforce_approval=False,
            signed_in_at=self.signed_in_at,
        )


@pytest.fixture
async def person(db_async) -> User:
    user = await make_user(db_async)
    user.hashed_password = get_password_hash(PASSWORD)
    user.password_setup_pending = False
    db_async.add(user)
    await db_async.commit()
    return user


async def call(client, path: str, secret: str, account: Any, **body):
    return await client.post(
        f"{SESSIONS}/{path}",
        json={"session_token": secret, "account": str(account), **body},
    )


async def exchange(client, secret: str):
    return await client.post(f"{SESSIONS}/access-token", json={"session_token": secret})


async def audited(db, user: User) -> list[str]:
    rows = await db.scalars(
        select(AuditEntry.action).where(AuditEntry.entity_id == str(user.id))
    )
    return list(rows)


async def test_the_state_says_when_it_locks_and_reading_it_is_no_activity(
    async_client, db_async, clock, person
):
    row, secret = await Browser(db_async, person).open("hr")
    opened = row.last_used_at
    advance(clock, minutes=50)

    body = (await call(async_client, "state", secret, person.id)).json()

    assert body["status"] == "open"
    assert body["locks_in_seconds"] == 600
    assert body["ends_in_seconds"] == 11 * 3600 + 600
    assert (body["password"], body["passkey"]) == (False, False)
    await db_async.refresh(row)
    assert row.last_used_at == opened


async def test_what_the_person_does_on_the_page_counts_until_it_is_locked(
    async_client, db_async, clock, person
):
    _, secret = await Browser(db_async, person).open("hr")
    advance(clock, minutes=59)
    kept = await call(async_client, "state", secret, person.id, active=True)
    assert kept.json()["locks_in_seconds"] == 3600

    advance(clock, minutes=61)
    locked = await call(async_client, "state", secret, person.id, active=True)

    assert locked.json()["status"] == "locked"
    assert locked.json()["password"] is True
    assert (await exchange(async_client, secret)).json()["code"] == "session_locked"


async def test_the_password_unlocks_and_the_absolute_end_stays(
    async_client, db_async, clock, person
):
    row, secret = await Browser(db_async, person).open("hr")
    end = row.expires_at
    advance(clock, hours=2)
    assert (await exchange(async_client, secret)).status_code == 401

    opened = await call(async_client, "unlock", secret, person.id, password=PASSWORD)

    assert opened.status_code == 200, opened.text
    assert opened.json()["status"] == "open"
    assert (await exchange(async_client, secret)).status_code == 200
    await db_async.refresh(row)
    assert row.expires_at == end
    # It is no confirmation: a sensitive action still asks for its own proof.
    assert row.step_up_verified_at is None
    assert row.identity_confirmed_at is None
    assert session_lock.AUDIT_UNLOCKED in await audited(db_async, person)


async def test_after_the_absolute_end_there_is_no_unlock(
    async_client, db_async, clock, person
):
    _, secret = await Browser(db_async, person).open("hr")
    advance(clock, hours=12, minutes=1)

    refused = await call(async_client, "unlock", secret, person.id, password=PASSWORD)

    assert refused.status_code == 401
    assert refused.json()["code"] == "session_expired"


async def test_wrong_passwords_lock_the_account_and_never_open_the_session(
    async_client, db_async, clock, person
):
    _, secret = await Browser(db_async, person).open("hr")
    advance(clock, hours=2)
    answers = [
        (
            await call(async_client, "unlock", secret, person.id, password="wrong one")
        ).status_code
        for _ in range(auth_settings.LOGIN_MAX_FAILED_ATTEMPTS)
    ]
    assert set(answers) == {400}

    # Even the right one is refused now.
    right = await call(async_client, "unlock", secret, person.id, password=PASSWORD)

    assert right.status_code == 429
    assert (await exchange(async_client, secret)).status_code == 401
    assert session_lock.AUDIT_UNLOCK_FAILED in await audited(db_async, person)


async def test_an_account_with_no_password_is_not_unlocked_by_one(
    async_client, db_async, clock, person
):
    person.password_setup_pending = True
    db_async.add(person)
    await db_async.commit()
    _, secret = await Browser(db_async, person).open("hr")
    advance(clock, hours=2)

    state = (await call(async_client, "state", secret, person.id)).json()
    refused = await call(async_client, "unlock", secret, person.id, password=PASSWORD)

    assert (state["password"], state["passkey"]) == (False, False)
    assert refused.status_code == 400


async def test_a_page_of_another_account_changes_nothing(
    async_client, db_async, clock, person
):
    row, secret = await Browser(db_async, person).open("hr")
    opened = row.last_used_at
    advance(clock, minutes=30)
    for path, body in (("state", {"active": True}), ("unlock", {"password": PASSWORD})):
        refused = await call(async_client, path, secret, uuid.uuid4(), **body)
        assert refused.status_code == 409
        assert refused.json()["code"] == "other_account"
    await db_async.refresh(row)
    assert row.last_used_at == opened


async def test_a_page_that_knows_nobody_yet_learns_whose_session_it_is(
    async_client, db_async, clock, person
):
    _, secret = await Browser(db_async, person).open("hr")
    advance(clock, minutes=61)
    answer = await async_client.post(
        f"{SESSIONS}/state", json={"session_token": secret, "active": True}
    )
    assert answer.json()["account"] == str(person.id)
    assert answer.json()["status"] == "locked"


@pytest.mark.parametrize("app_name", [None, "account", "events", "cms"])
async def test_only_a_staff_app_has_a_lock(async_client, db_async, person, app_name):
    _, secret = await Browser(db_async, person).open(app_name)
    refused = await call(async_client, "state", secret, person.id)
    assert refused.status_code == 404


async def test_a_signed_out_session_is_not_unlocked(
    async_client, db_async, clock, person
):
    _, secret = await Browser(db_async, person).open("hr")
    advance(clock, hours=2)
    await async_client.post(f"{SESSIONS}/logout", json={"session_token": secret})
    refused = await call(async_client, "unlock", secret, person.id, password=PASSWORD)
    assert refused.status_code == 401


# --- One sign-in, several staff apps ---------------------------------------------


async def test_work_in_one_app_keeps_the_others_and_one_unlock_opens_them(
    async_client, db_async, clock, person
):
    browser = Browser(db_async, person)
    _, hr = await browser.open("hr")
    _, ops = await browser.open("ops")
    for _ in range(3):
        advance(clock, minutes=40)
        assert (await exchange(async_client, hr)).status_code == 200
    state = (await call(async_client, "state", ops, person.id)).json()
    assert state["status"] == "open"

    advance(clock, minutes=61)
    for secret in (hr, ops):
        assert (await exchange(async_client, secret)).status_code == 401
    assert (
        await call(async_client, "unlock", hr, person.id, password=PASSWORD)
    ).status_code == 200
    assert (await exchange(async_client, ops)).status_code == 200


async def test_an_app_that_is_seconds_behind_goes_on_with_the_one_in_use(
    async_client, db_async, clock, person
):
    """Writes are spared for a minute, so one app of a sign-in can be a little behind."""
    browser = Browser(db_async, person)
    _, hr = await browser.open("hr")
    _, ops = await browser.open("ops")
    advance(clock, seconds=30)
    assert (await exchange(async_client, hr)).status_code == 200

    # Within the hour for the one, a few seconds past it for the other.
    advance(clock, minutes=59, seconds=45)
    assert (await exchange(async_client, hr)).status_code == 200

    assert (await exchange(async_client, ops)).status_code == 200


async def test_an_unlock_that_fails_half_way_opens_nothing(
    async_client, db_async, clock, person, monkeypatch
):
    browser = Browser(db_async, person)
    row, hr = await browser.open("hr")
    await browser.open("ops")
    opened = row.last_used_at
    advance(clock, minutes=61)

    async def broken(**_: Any) -> None:
        raise RuntimeError("the other apps could not be opened")

    monkeypatch.setattr(sessions, "share_activity", broken)
    with pytest.raises(RuntimeError):
        await call(async_client, "unlock", hr, person.id, password=PASSWORD)
    await db_async.rollback()

    await db_async.refresh(row)
    await db_async.refresh(person)
    assert row.last_used_at == opened
    assert session_lock.AUDIT_UNLOCKED not in await audited(db_async, person)


async def test_an_unlock_leaves_another_browser_locked(
    async_client, db_async, clock, person
):
    _, here = await Browser(db_async, person).open("hr")
    advance(clock, seconds=5)
    _, there = await Browser(db_async, person).open("hr")
    advance(clock, minutes=61)
    await call(async_client, "unlock", here, person.id, password=PASSWORD)
    assert (await exchange(async_client, here)).status_code == 200
    assert (await exchange(async_client, there)).status_code == 401


async def test_a_locked_sign_in_opens_no_other_staff_app(db_async, clock, person):
    """The account pages stay open for days, and looking at them renews nothing."""
    browser = Browser(db_async, person)
    account, _ = await browser.open(None)
    await browser.open("hr")
    hr = get_app("hr")
    advance(clock, minutes=59)
    await app_service._require_fresh_login(db_async, hr, account)

    advance(clock, minutes=2)
    await sessions.touch_session(session=db_async, db_session=account)

    with pytest.raises(AppException) as refused:
        await app_service._require_fresh_login(db_async, hr, account)
    assert refused.value.extra["code"] == "fresh_login_required"


async def test_a_privileged_account_session_comes_back_with_the_unlock(
    async_client, db_async, clock, person
):
    browser = Browser(db_async, person)
    account, account_secret = await browser.open(None)
    account.privileged = True
    db_async.add(account)
    await db_async.commit()
    _, hr = await browser.open("hr")
    advance(clock, minutes=61)
    idle = await exchange(async_client, account_secret)
    assert idle.json()["code"] == "session_idle"

    await call(async_client, "unlock", hr, person.id, password=PASSWORD)

    assert (await exchange(async_client, account_secret)).status_code == 200


async def test_log_out_of_a_staff_app_ends_this_browsers_sign_in_only(
    async_client, db_async, clock, person
):
    browser = Browser(db_async, person)
    _, account = await browser.open(None)
    _, hr = await browser.open("hr")
    _, ops = await browser.open("ops")
    advance(clock, seconds=5)
    _, elsewhere = await Browser(db_async, person).open("hr")

    for _ in range(2):  # pressing it twice is harmless
        done = await async_client.post(f"{SESSIONS}/logout", json={"session_token": hr})
        assert done.status_code == 200

    for secret in (account, hr, ops):
        assert (await exchange(async_client, secret)).status_code == 401
    assert (await exchange(async_client, elsewhere)).status_code == 200


@pytest.mark.parametrize("ended", ["hr", None])
async def test_ending_a_session_from_another_device_ends_the_sign_in_it_belongs_to(
    async_client, db_async, clock, person, ended
):
    """Left behind, the account session would open the app again without a proof."""
    lost = Browser(db_async, person)
    opened = {name: await lost.open(name) for name in (None, "hr", "ops")}
    advance(clock, seconds=5)
    _, here = await Browser(db_async, person).open("hr")

    await account_security.revoke_owned_session(db_async, person, opened[ended][0].id)

    for _, secret in opened.values():
        assert (await exchange(async_client, secret)).status_code == 401
    assert (await exchange(async_client, here)).status_code == 200


async def test_the_list_of_devices_marks_what_belongs_to_the_sign_in_that_asks(
    async_client, db_async, clock, person
):
    here = Browser(db_async, person)
    _, account = await here.open(None)
    await here.open("events")
    advance(clock, seconds=5)
    away = Browser(db_async, person)
    await away.open("ops")
    advance(clock, seconds=5)
    earlier = Browser(db_async, person)
    earlier.browser_id = here.browser_id
    earlier.signed_in_at = here.signed_in_at - timedelta(days=1)
    await earlier.open("bookings")
    await here.open("hr")  # the newest, so it stands before the other device
    token = (await exchange(async_client, account)).json()["access_token"]

    answer = await async_client.get(
        "/api/v1/auth/users/me/security", headers={"Authorization": f"Bearer {token}"}
    )

    assert answer.status_code == 200, answer.text
    marked = {
        row["app_name"]: row["current_sign_in"] for row in answer.json()["sessions"]
    }
    assert marked == {
        None: True,
        "bookings": True,
        "events": True,
        "hr": True,
        "ops": False,
    }


async def test_ending_an_everyday_app_from_another_device_ends_only_that_app(
    async_client, db_async, person
):
    browser = Browser(db_async, person)
    _, hr = await browser.open("hr")
    events, _ = await browser.open("events")

    await account_security.revoke_owned_session(db_async, person, events.id)

    assert (await exchange(async_client, hr)).status_code == 200


async def test_one_persons_tries_do_not_keep_a_colleague_locked(
    async_client, db_async, clock, person, monkeypatch
):
    monkeypatch.setattr(limiter, "enabled", True)
    limiter.reset()
    colleague = await make_user(db_async)
    colleague.hashed_password = person.hashed_password
    colleague.password_setup_pending = False
    db_async.add(colleague)
    await db_async.commit()
    _, tries = await Browser(db_async, person).open("hr")
    _, waits = await Browser(db_async, colleague).open("hr")
    advance(clock, minutes=61)
    for path in ("unlock", "unlock/options"):
        body = {"password": "not it"} if path == "unlock" else {}
        answers = [
            await call(async_client, path, tries, person.id, **body) for _ in range(31)
        ]
        assert answers[-1].status_code == 429

    opened = await call(async_client, "unlock", waits, colleague.id, password=PASSWORD)

    assert opened.status_code == 200, opened.text


async def test_asking_too_often_stops_that_session_only(
    async_client, db_async, person, monkeypatch
):
    monkeypatch.setattr(limiter, "enabled", True)
    limiter.reset()
    browser = Browser(db_async, person)
    _, busy = await browser.open("hr")
    _, other = await browser.open("ops")
    answers = [
        (await call(async_client, "state", busy, person.id)).status_code
        for _ in range(301)
    ]
    assert answers[:300] == [200] * 300
    assert answers[300] == 429
    assert (await call(async_client, "state", other, person.id)).status_code == 200


async def test_signing_out_of_an_idle_account_session_ends_its_staff_apps(
    async_client, db_async, clock, person
):
    """The sign-out page can stand open for longer than the hour."""
    person.is_superuser = True
    db_async.add(person)
    await db_async.commit()
    browser = Browser(db_async, person)
    _, account = await browser.open(None)
    _, hr = await browser.open("hr")
    advance(clock, minutes=61)
    assert (await exchange(async_client, account)).json()["code"] == "session_idle"

    await async_client.post(f"{SESSIONS}/logout", json={"session_token": account})

    refused = await call(async_client, "unlock", hr, person.id, password=PASSWORD)
    assert refused.status_code == 401


async def test_a_sign_in_that_is_replaced_takes_its_staff_apps_with_it(
    async_client, db_async, person
):
    before, after = Browser(db_async, person), Browser(db_async, person)
    after.signed_in_at = before.signed_in_at + timedelta(minutes=5)
    _, replaced = await before.open(None)
    _, beside = await before.open(None)
    _, gms = await before.open("gaa-admin")
    events, _ = await before.open("events")
    _, account = await after.open(None)
    _, hr = await after.open("hr")

    # What auth.barrels.gd does with the session its cookie held before.
    await async_client.post(f"{SESSIONS}/logout", json={"session_token": replaced})

    for secret in (replaced, beside, gms):
        assert (await exchange(async_client, secret)).status_code == 401
    for secret in (account, hr):
        assert (await exchange(async_client, secret)).status_code == 200
    await db_async.refresh(events)
    assert events.revoked_at is None


async def test_log_out_of_an_everyday_app_ends_only_that_app(
    async_client, db_async, person
):
    browser = Browser(db_async, person)
    _, account = await browser.open(None)
    _, events = await browser.open("events")
    await async_client.post(f"{SESSIONS}/logout", json={"session_token": events})
    assert (await exchange(async_client, account)).status_code == 200


# --- Browser and phone app sign-out (ADR-0086) ------------------------------------


async def is_open(db: Any, secret: str) -> bool:
    """Read from the row: the test person has no role in the everyday apps."""
    row = await sessions.get_session_by_secret(session=db, session_secret=secret)
    assert row is not None
    await db.refresh(row)
    return row.revoked_at is None


async def sign_out_here(client, secret: str) -> None:
    done = await client.post(
        f"{SESSIONS}/logout", json={"session_token": secret, "this_device": True}
    )
    assert done.status_code == 200, done.text


async def test_phone_sign_out_ends_only_the_phone_app_session(
    async_client, db_async, person
):
    browser = Browser(db_async, person)
    _, account = await browser.open(None)
    _, phone = await browser.open("salesbus")
    _, events = await browser.open("events")
    _, hr = await browser.open("hr")

    done = await async_client.post(f"{SESSIONS}/logout", json={"session_token": phone})

    assert done.status_code == 200, done.text
    assert not await is_open(db_async, phone)
    for secret in (account, events, hr):
        assert await is_open(db_async, secret)


@pytest.mark.parametrize("pressed_in", [None, "account", "events", "bookings", "hr"])
async def test_sign_out_in_a_browser_app_leaves_nothing_open_for_the_next_person(
    async_client, db_async, clock, person, pressed_in
):
    """The shared computer: the next person opens the account page, or any app."""
    browser = Browser(db_async, person)
    opened = {
        name: (await browser.open(name))[1]
        for name in (None, "account", "events", "bookings", "hr", "salesbus")
    }
    # Same sign-in time, different person.
    colleague = Browser(db_async, await make_user(db_async))
    _, theirs = await colleague.open(None)
    advance(clock, seconds=5)
    _, elsewhere = await Browser(db_async, person).open("events")

    await sign_out_here(async_client, opened[pressed_in])

    for name, secret in opened.items():
        assert not await is_open(db_async, secret), name
    assert await is_open(db_async, elsewhere)
    assert await is_open(db_async, theirs)


async def test_sign_out_reaches_an_app_opened_from_an_earlier_sign_in_here(
    async_client, db_async, clock, person
):
    """Staff sign in every day; Monday's Events page is still open on Tuesday."""
    _, monday = await sessions.create_session(
        session=db_async, user=person, enforce_approval=False
    )
    source = await sessions.get_session_by_secret(
        session=db_async, session_secret=monday
    )
    assert source is not None
    _, events = await sessions.create_session(
        session=db_async,
        user=person,
        app_name="events",
        enforce_approval=False,
        mfa_source_session=source,
        signed_in_at=source.signed_in_at,
    )
    advance(clock, hours=13)
    _, tuesday = await sessions.create_session(
        session=db_async, user=person, enforce_approval=False
    )
    advance(clock, minutes=1)
    _, phone = await sessions.create_session(
        session=db_async, user=person, enforce_approval=False
    )
    await async_client.post(
        f"{SESSIONS}/logout",
        json={"session_token": monday, "next_session_token": tuesday},
    )
    assert not await is_open(db_async, monday)
    assert await is_open(db_async, events)
    held = await sessions.get_session_by_secret(session=db_async, session_secret=events)
    assert held is not None
    _, events = await sessions.rotate_session(
        session=db_async, db_session=held, user=person
    )
    assert await is_open(db_async, events)

    await sign_out_here(async_client, tuesday)

    assert not await is_open(db_async, events)
    assert await is_open(db_async, phone)


async def opened_before(db: Any, person: User) -> tuple[str, str]:
    """An earlier sign-in in this browser, with an everyday app opened from it."""
    source, secret = await sessions.create_session(
        session=db, user=person, enforce_approval=False
    )
    _, events = await sessions.create_session(
        session=db,
        user=person,
        app_name="events",
        enforce_approval=False,
        mfa_source_session=source,
        signed_in_at=source.signed_in_at,
    )
    return secret, events


async def test_sign_out_reaches_what_a_sign_in_brought_along_since_it_was_read(
    async_client, db_async, clock, person
):
    before, events = await opened_before(db_async, person)
    advance(clock, minutes=1)
    _, now = await sessions.create_session(
        session=db_async, user=person, enforce_approval=False
    )
    async with async_session_factory() as other:
        read_early = await sessions.get_session_by_secret(
            session=other, session_secret=now
        )
        assert read_early is not None
        await async_client.post(
            f"{SESSIONS}/logout",
            json={"session_token": before, "next_session_token": now},
        )
        assert await is_open(db_async, events)

        await sessions.end_sign_in(
            session=other, db_session=read_early, this_device=True
        )
        await other.commit()

    assert not await is_open(db_async, now)
    assert not await is_open(db_async, events)


async def test_a_new_sign_in_keeps_the_apps_that_two_earlier_ones_opened(
    async_client, db_async, clock, person
):
    first, first_events = await opened_before(db_async, person)
    advance(clock, minutes=1)
    second, second_events = await opened_before(db_async, person)
    advance(clock, minutes=1)
    _, now = await sessions.create_session(
        session=db_async, user=person, enforce_approval=False
    )
    async with async_session_factory() as other:
        replaced = await sessions.get_session_by_secret(
            session=other, session_secret=second
        )
        read_early = await sessions.get_session_by_secret(
            session=other, session_secret=now
        )
        assert replaced is not None
        await async_client.post(
            f"{SESSIONS}/logout",
            json={"session_token": first, "next_session_token": now},
        )

        await sessions.replace_sign_in(
            session=other, db_session=replaced, successor=read_early
        )
        await other.commit()

    assert await is_open(db_async, first_events)
    assert await is_open(db_async, second_events)
    await sign_out_here(async_client, now)
    assert not await is_open(db_async, first_events)
    assert not await is_open(db_async, second_events)


async def test_an_ended_sign_in_cannot_sign_out_the_one_that_replaced_it(
    async_client, db_async, clock, person
):
    """Whoever kept an old secret must not end this browser's sign-in again and again."""
    source, old = await sessions.create_session(
        session=db_async, user=person, enforce_approval=False
    )
    _, bookings = await sessions.create_session(
        session=db_async,
        user=person,
        app_name="bookings",
        enforce_approval=False,
        mfa_source_session=source,
        signed_in_at=source.signed_in_at,
    )
    advance(clock, minutes=1)
    _, new = await sessions.create_session(
        session=db_async, user=person, enforce_approval=False
    )
    await async_client.post(
        f"{SESSIONS}/logout",
        json={"session_token": old, "next_session_token": new},
    )
    assert await is_open(db_async, bookings)
    recorded = (await audited(db_async, person)).count(SESSION_REVOKED)

    await sign_out_here(async_client, old)

    assert await is_open(db_async, new)
    # What the old secret did end is in the trail; when it ends nothing, nothing is.
    assert not await is_open(db_async, bookings)
    assert (await audited(db_async, person)).count(SESSION_REVOKED) == recorded + 1
    await sign_out_here(async_client, old)
    assert (await audited(db_async, person)).count(SESSION_REVOKED) == recorded + 1


async def test_another_person_who_signs_in_here_ends_all_of_the_one_before(
    async_client, db_async, person
):
    before = Browser(db_async, person)
    _, account = await before.open(None)
    _, events = await before.open("events")
    colleague = await make_user(db_async)
    _, theirs = await sessions.create_session(
        session=db_async, user=colleague, enforce_approval=False
    )

    await async_client.post(
        f"{SESSIONS}/logout",
        json={"session_token": account, "next_session_token": theirs},
    )

    assert not await is_open(db_async, events)
    assert await is_open(db_async, theirs)


async def test_a_successor_that_is_unknown_changes_no_rule(
    async_client, db_async, person
):
    browser = Browser(db_async, person)
    _, account = await browser.open(None)
    _, events = await browser.open("events")
    _, hr = await browser.open("hr")

    await async_client.post(
        f"{SESSIONS}/logout",
        json={"session_token": account, "next_session_token": "x" * 40},
    )

    assert not await is_open(db_async, hr)
    assert await is_open(db_async, events)


# --- Passkey ---------------------------------------------------------------------


@pytest.fixture
async def with_passkey(async_client, db_async, monkeypatch):
    from src.auth import account_notices

    monkeypatch.setattr(account_notices, "notify", lambda *_a, **_k: None)
    staff = await staff_person(db_async, mailbox=True)
    device = authenticator()
    made = await add_passkey(async_client, staff, device)
    assert made.status_code == 201, made.text
    return staff.user, device


def on_app(app_name: str) -> dict[str, str]:
    return {"origin": get_app(app_name).url.rstrip("/")}


async def test_a_passkey_unlocks_on_the_apps_own_page_and_works_once(
    async_client, db_async, clock, with_passkey
):
    user, device = with_passkey
    _, secret = await Browser(db_async, user).open("hr")
    advance(clock, minutes=61)
    state = (await call(async_client, "state", secret, user.id)).json()
    assert state["passkey"] is True
    options = (await call(async_client, "unlock/options", secret, user.id)).json()
    answer = {
        "ceremony_token": options["ceremony_token"],
        "credential": device.get(options["options"], **on_app("hr")),
    }

    opened = await call(async_client, "unlock", secret, user.id, **answer)

    assert opened.status_code == 200, opened.text
    advance(clock, minutes=61)
    again = await call(async_client, "unlock", secret, user.id, **answer)
    assert again.status_code == 400


async def test_wrong_passwords_from_outside_do_not_stop_the_passkey(
    async_client, db_async, clock, with_passkey
):
    user, device = with_passkey
    _, secret = await Browser(db_async, user).open("hr")
    advance(clock, minutes=61)
    for _ in range(auth_settings.LOGIN_MAX_FAILED_ATTEMPTS):
        await record_sign_in_failure(user.email, SIGNED_IN)
    password = await call(async_client, "unlock", secret, user.id, password=PASSWORD)
    assert password.status_code == 429

    options = (await call(async_client, "unlock/options", secret, user.id)).json()
    opened = await call(
        async_client,
        "unlock",
        secret,
        user.id,
        ceremony_token=options["ceremony_token"],
        credential=device.get(options["options"], **on_app("hr")),
    )

    assert opened.status_code == 200, opened.text


@pytest.mark.parametrize(
    "wrong",
    [
        {"origin": "https://evil.example"},
        {"origin": None},  # the auth site: right for signing in, not for this
        {"verified": False},
        {"cross_origin": True},
    ],
)
async def test_a_passkey_answer_from_another_page_is_refused(
    async_client, db_async, clock, with_passkey, wrong
):
    user, device = with_passkey
    _, secret = await Browser(db_async, user).open("hr")
    advance(clock, minutes=61)
    options = (await call(async_client, "unlock/options", secret, user.id)).json()
    credential = device.get(options["options"], **{**on_app("hr"), **wrong})

    refused = await call(
        async_client,
        "unlock",
        secret,
        user.id,
        ceremony_token=options["ceremony_token"],
        credential=credential,
    )

    assert refused.status_code == 400
    assert (await exchange(async_client, secret)).status_code == 401
    assert session_lock.AUDIT_UNLOCK_FAILED in await audited(db_async, user)


async def test_a_copied_passkey_is_refused_and_audited_as_a_failed_unlock(
    async_client, db_async, clock, with_passkey
):
    user, device = with_passkey
    _, secret = await Browser(db_async, user).open("hr")
    advance(clock, minutes=61)
    await db_async.execute(
        update(PasskeyCredential)
        .where(PasskeyCredential.user_id == user.id)
        .values(sign_count=9, tolerance_used=True)
    )
    await db_async.commit()
    options = (await call(async_client, "unlock/options", secret, user.id)).json()

    refused = await call(
        async_client,
        "unlock",
        secret,
        user.id,
        ceremony_token=options["ceremony_token"],
        credential=device.get(options["options"], sign_count=3, **on_app("hr")),
    )

    assert refused.status_code == 400
    assert (await exchange(async_client, secret)).status_code == 401
    assert session_lock.AUDIT_UNLOCK_FAILED in await audited(db_async, user)


async def test_a_challenge_belongs_to_the_session_that_asked(
    async_client, db_async, clock, with_passkey
):
    user, device = with_passkey
    _, here = await Browser(db_async, user).open("hr")
    advance(clock, seconds=5)
    _, there = await Browser(db_async, user).open("hr")
    advance(clock, minutes=61)
    options = (await call(async_client, "unlock/options", here, user.id)).json()

    refused = await call(
        async_client,
        "unlock",
        there,
        user.id,
        ceremony_token=options["ceremony_token"],
        credential=device.get(options["options"], **on_app("hr")),
    )

    assert refused.status_code == 400


async def test_two_devices_can_be_unlocked_with_the_passkey_at_once(
    async_client, db_async, clock, with_passkey
):
    user, device = with_passkey
    _, here = await Browser(db_async, user).open("hr")
    advance(clock, seconds=5)
    _, there = await Browser(db_async, user).open("hr")
    advance(clock, minutes=61)
    first = (await call(async_client, "unlock/options", here, user.id)).json()
    await call(async_client, "unlock/options", there, user.id)

    opened = await call(
        async_client,
        "unlock",
        here,
        user.id,
        ceremony_token=first["ceremony_token"],
        credential=device.get(first["options"], **on_app("hr")),
    )

    assert opened.status_code == 200, opened.text


async def test_an_open_session_starts_no_ceremony(async_client, db_async, with_passkey):
    user, _ = with_passkey
    _, secret = await Browser(db_async, user).open("hr")
    refused = await call(async_client, "unlock/options", secret, user.id)
    assert refused.status_code == 400


@pytest.mark.parametrize(
    "body", [{}, {"password": "x", "ceremony_token": "t" * 40, "credential": {}}]
)
async def test_exactly_one_proof_is_sent(async_client, db_async, person, body):
    _, secret = await Browser(db_async, person).open("hr")
    refused = await call(async_client, "unlock", secret, person.id, **body)
    assert refused.status_code == 422
