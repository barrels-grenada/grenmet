"""Idempotent phone clock-in (#3309): a retried punch never records twice."""

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.exceptions import AppException, AuthorizationError
from src.hr.attendance import clock_router, clock_service
from src.hr.attendance.clock_schemas import ClockRequest
from src.hr.attendance.models import ClockPunch, ClockPunchKey
from tests.hr.test_clock_in import _setup, _site_token, _user, utc
from tests.naive_time import naive_utc

KEY = "outbox-key-0001"


async def _count(db: AsyncSession) -> int:
    return (await db.scalar(select(func.count()).select_from(ClockPunch))) or 0


async def test_same_key_replays_the_original_result_without_a_second_punch(
    db_async: AsyncSession,
) -> None:
    employee = await _setup(db_async)
    token = await _site_token(db_async, employee)
    _, first, *_ = await clock_service.clock(
        session=db_async,
        current_user=employee,
        token=token,
        now=utc(9, 40),
        idempotency_key=KEY,
    )
    before = await _count(db_async)

    # Long after the double-scan window, so only the key can explain the answer.
    again = await clock_service.replay(
        session=db_async,
        user_id=employee.id,
        idempotency_key=KEY,
        now=utc(12, 0),
    )
    assert again is not None
    action, punch, site, *_ = again
    assert (action, punch.id, site.name) == ("ARRIVED", first.id, "Main gate")
    assert await _count(db_async) == before


async def test_router_marks_a_repeat_duplicate_and_does_not_flip_to_departed(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(clock_service, "utc_now", lambda: utc(9, 40))
    employee = await _setup(db_async)
    token = await _site_token(db_async, employee)
    request = ClockRequest(token=token, idempotency_key=KEY)
    first = await clock_router.clock(
        session=db_async, current_user=employee, payload=request
    )
    second = await clock_router.clock(
        session=db_async, current_user=employee, payload=request
    )
    assert first.duplicate is False
    assert second.duplicate is True
    assert second.action == first.action == "ARRIVED"
    assert second.punch.id == first.punch.id
    assert await _count(db_async) == 1


async def test_a_key_is_scoped_to_its_user(db_async: AsyncSession) -> None:
    employee = await _setup(db_async)
    token = await _site_token(db_async, employee)
    await clock_service.clock(
        session=db_async,
        current_user=employee,
        token=token,
        now=utc(9, 40),
        idempotency_key=KEY,
    )
    other = await _user(db_async)
    assert (
        await clock_service.replay(
            session=db_async, user_id=other.id, idempotency_key=KEY, now=utc(9, 41)
        )
        is None
    )


async def test_no_key_behaves_as_before(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    employee = await _setup(db_async)
    token = await _site_token(db_async, employee)
    _, punch, *_ = await clock_service.clock(
        session=db_async, current_user=employee, token=token, now=utc(9, 40)
    )
    monkeypatch.setattr(clock_service, "utc_now", lambda: utc(12, 0))
    assert punch.idempotency_key is None
    assert punch.device_time is None
    assert punch.location_accuracy_m is None
    result = await clock_router.clock(
        session=db_async,
        current_user=employee,
        payload=ClockRequest(token=token),
    )
    assert result.duplicate is False


async def test_device_time_and_accuracy_are_stored_but_never_the_punch_time(
    db_async: AsyncSession,
) -> None:
    employee = await _setup(db_async)
    token = await _site_token(db_async, employee)
    phone_clock = datetime(2026, 7, 6, 5, 0, tzinfo=UTC)
    _, punch, *_ = await clock_service.clock(
        session=db_async,
        current_user=employee,
        token=token,
        now=utc(9, 40),
        idempotency_key=KEY,
        device_time=phone_clock,
        location_accuracy_m=12.5,
    )
    assert punch.punched_at == utc(9, 40)
    assert punch.device_time == naive_utc(2026, 7, 6, 5, 0)
    assert punch.location_accuracy_m == 12.5


async def test_keys_are_forgotten_after_the_window(db_async: AsyncSession) -> None:
    employee = await _setup(db_async)
    token = await _site_token(db_async, employee)
    _, punch, *_ = await clock_service.clock(
        session=db_async,
        current_user=employee,
        token=token,
        now=utc(9, 40),
        idempotency_key=KEY,
    )
    later = punch.created_at + clock_service.IDEMPOTENCY_WINDOW + timedelta(minutes=1)
    assert (
        await clock_service.replay(
            session=db_async, user_id=employee.id, idempotency_key=KEY, now=later
        )
        is None
    )
    assert (await db_async.scalar(select(func.count()).select_from(ClockPunchKey))) == 0


def test_a_short_or_odd_key_is_refused() -> None:
    for bad in ("short", "has spaces in it", "x" * 101):
        with pytest.raises(ValueError, match="idempotency_key"):
            ClockRequest(token="site-token-01", idempotency_key=bad)


async def test_the_same_key_race_returns_the_original_after_a_rollback(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    employee = await _setup(db_async)
    token = await _site_token(db_async, employee)
    _, first, *_ = await clock_service.clock(
        session=db_async,
        current_user=employee,
        token=token,
        now=utc(9, 40),
        idempotency_key=KEY,
    )
    # The pre-check misses (a concurrent request has not committed yet), so the
    # insert hits the unique key, rolls back, and the fallback finds the winner.
    real = clock_service.replay
    calls = {"n": 0}

    async def miss_once(**kwargs: Any) -> Any:
        calls["n"] += 1
        return None if calls["n"] == 1 else await real(**kwargs)

    monkeypatch.setattr(clock_service, "replay", miss_once)
    outcome, duplicate = await clock_service.clock_checked(
        session=db_async,
        current_user=employee,
        token=token,
        now=utc(12, 0),
        idempotency_key=KEY,
    )
    assert duplicate is True
    assert outcome[0] == "ARRIVED"
    assert outcome[1].id == first.id
    assert await _count(db_async) == 1


async def test_a_retry_after_the_double_scan_window_is_a_duplicate_with_no_flip(
    db_async: AsyncSession,
) -> None:
    employee = await _setup(db_async)
    token = await _site_token(db_async, employee)
    _, first, *_ = await clock_service.clock(
        session=db_async, current_user=employee, token=token, now=utc(9, 40)
    )
    # Within 60 s the scan is answered with the existing punch; the key is kept.
    await clock_service.clock(
        session=db_async,
        current_user=employee,
        token=token,
        now=utc(9, 40).replace(second=30),
        idempotency_key=KEY,
    )
    outcome, duplicate = await clock_service.clock_checked(
        session=db_async,
        current_user=employee,
        token=token,
        now=utc(12, 0),
        idempotency_key=KEY,
    )
    assert duplicate is True
    assert (outcome[0], outcome[1].id) == ("ARRIVED", first.id)
    assert await _count(db_async) == 1


async def test_a_reused_key_at_another_clock_point_is_refused(
    db_async: AsyncSession,
) -> None:
    employee = await _setup(db_async)
    token = await _site_token(db_async, employee)
    _, other_token = await clock_service.create_site(
        session=db_async,
        current_user=employee,
        department_id="dept_clock",
        name="Side gate",
    )
    await clock_service.clock(
        session=db_async,
        current_user=employee,
        token=token,
        now=utc(9, 40),
        idempotency_key=KEY,
    )
    with pytest.raises(AppException) as raised:
        await clock_service.clock_checked(
            session=db_async,
            current_user=employee,
            token=other_token,
            now=utc(12, 0),
            idempotency_key=KEY,
        )
    assert raised.value.status_code == 409
    assert raised.value.extra == {"code": "key_used_at_other_clock_point"}
    assert await _count(db_async) == 1


async def test_a_replay_is_refused_when_the_token_is_bad_or_permission_is_lost(
    db_async: AsyncSession,
) -> None:
    employee = await _setup(db_async)
    token = await _site_token(db_async, employee)
    await clock_service.clock(
        session=db_async,
        current_user=employee,
        token=token,
        now=utc(9, 40),
        idempotency_key=KEY,
    )
    with pytest.raises(AppException) as raised:
        await clock_service.clock_checked(
            session=db_async,
            current_user=employee,
            token="not-a-real-token",
            now=utc(12, 0),
            idempotency_key=KEY,
        )
    assert raised.value.status_code == 404

    employee.is_superuser = False
    await db_async.commit()
    await db_async.refresh(employee, ["roles"])
    with pytest.raises(AuthorizationError):
        await clock_service.clock_checked(
            session=db_async,
            current_user=employee,
            token=token,
            now=utc(12, 0),
            idempotency_key=KEY,
        )


KEY_B = "outbox-key-0002"


async def _first_punch_with_second_key(
    db: AsyncSession,
) -> tuple[Any, str, ClockPunch]:
    employee = await _setup(db)
    token = await _site_token(db, employee)
    _, first, *_ = await clock_service.clock(
        session=db,
        current_user=employee,
        token=token,
        now=utc(9, 40),
        idempotency_key=KEY,
    )
    # Key B inside the 60 s double-scan window answers A's punch.
    outcome, duplicate = await clock_service.clock_checked(
        session=db,
        current_user=employee,
        token=token,
        now=utc(9, 40).replace(second=30),
        idempotency_key=KEY_B,
    )
    assert duplicate is False  # a new key on a repeat scan, as documented
    assert (outcome[0], outcome[1].id) == ("ARRIVED", first.id)
    return employee, token, first


async def test_a_second_key_inside_the_window_is_kept_and_replayed_later(
    db_async: AsyncSession,
) -> None:
    employee, token, first = await _first_punch_with_second_key(db_async)
    # Both keys are stored against the one punch.
    keys = set(await db_async.scalars(select(ClockPunchKey.key)))
    assert keys == {KEY, KEY_B}
    # Retry of B long after the window answers A, records nothing, no flip.
    outcome, duplicate = await clock_service.clock_checked(
        session=db_async,
        current_user=employee,
        token=token,
        now=utc(12, 0),
        idempotency_key=KEY_B,
    )
    assert duplicate is True
    assert (outcome[0], outcome[1].id) == ("ARRIVED", first.id)
    assert await _count(db_async) == 1


async def test_a_second_key_at_another_clock_point_is_refused(
    db_async: AsyncSession,
) -> None:
    employee, _, _ = await _first_punch_with_second_key(db_async)
    _, other_token = await clock_service.create_site(
        session=db_async,
        current_user=employee,
        department_id="dept_clock",
        name="Side gate",
    )
    with pytest.raises(AppException) as raised:
        await clock_service.clock_checked(
            session=db_async,
            current_user=employee,
            token=other_token,
            now=utc(12, 0),
            idempotency_key=KEY_B,
        )
    assert raised.value.status_code == 409


async def test_another_users_identical_second_key_is_independent(
    db_async: AsyncSession,
) -> None:
    await _first_punch_with_second_key(db_async)
    other = await _user(db_async)
    assert (
        await clock_service.replay(
            session=db_async, user_id=other.id, idempotency_key=KEY_B, now=utc(9, 41)
        )
        is None
    )


async def test_cleanup_removes_every_key_after_48_hours(
    db_async: AsyncSession,
) -> None:
    employee, _, first = await _first_punch_with_second_key(db_async)
    later = first.created_at + clock_service.IDEMPOTENCY_WINDOW + timedelta(minutes=1)
    for key in (KEY, KEY_B):
        assert (
            await clock_service.replay(
                session=db_async, user_id=employee.id, idempotency_key=key, now=later
            )
            is None
        )
    assert (await db_async.scalar(select(func.count()).select_from(ClockPunchKey))) == 0


async def test_a_keyed_double_scan_at_another_clock_point_is_refused_and_stores_no_key(
    db_async: AsyncSession,
) -> None:
    """#3321: the latest punch belongs to another clock point, so the scan is
    refused (409) and its key is not stored on that punch. A retry later gets the
    same refusal while the window lasts, never a new punch or a replay of it."""
    employee = await _setup(db_async)
    token = await _site_token(db_async, employee)
    await clock_service.clock(
        session=db_async, current_user=employee, token=token, now=utc(9, 40)
    )
    _, other_token = await clock_service.create_site(
        session=db_async,
        current_user=employee,
        department_id="dept_clock",
        name="Side gate",
    )
    for seconds in (20, 40):
        with pytest.raises(AppException) as raised:
            await clock_service.clock_checked(
                session=db_async,
                current_user=employee,
                token=other_token,
                now=utc(9, 40).replace(second=seconds),
                idempotency_key=KEY,
            )
        assert raised.value.status_code == 409
        assert raised.value.extra == {"code": "clocked_elsewhere_recently"}
    assert await db_async.scalar(select(func.count()).select_from(ClockPunchKey)) == 0
    assert await _count(db_async) == 1
