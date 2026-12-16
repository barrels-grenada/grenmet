"""WMO delivery figures from the eRegister send log (#1311)."""

from datetime import UTC, date, datetime, timedelta
from uuid import uuid4

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.config import auth_settings
from src.auth.models import User
from src.auth.utils import create_access_token
from src.eregister import deliveries
from src.eregister.deliveries import summarise
from src.eregister.models import ERegisterSend
from src.main import app
from tests.factories import assign_role, make_role_with_permission, make_user


def at(day: int, hour: int, minute: int = 0) -> datetime:
    return datetime(2026, 12, day, hour, minute, tzinfo=UTC)


def figures_for(rows: list[tuple[datetime, datetime]], now: datetime, days: int = 2):
    return {item.day: item for item in summarise(rows, now=now, days=days)}


def test_expected_hours_are_every_hour_of_the_day() -> None:
    assert tuple(range(24)) == deliveries.EXPECTED_HOURS_UTC


def test_all_on_time_day() -> None:
    rows = [(at(10, h), at(10, h, 5)) for h in deliveries.EXPECTED_HOURS_UTC]
    day = figures_for(rows, at(11, 12))[date(2026, 12, 10)]
    assert (day.expected, day.on_time, day.late, day.missing) == (24, 24, 0, 0)


def test_late_and_missing() -> None:
    rows = [
        (at(10, 0), at(10, 0, 30)),  # exactly at the limit is on time
        (at(10, 3), at(10, 3, 31)),  # one minute over is late
        (at(10, 6), at(10, 9)),  # hours late
    ]
    day = figures_for(rows, at(11, 12))[date(2026, 12, 10)]
    assert (day.expected, day.on_time, day.late, day.missing) == (24, 1, 2, 21)


def test_every_hour_counts() -> None:
    rows = [(at(10, 1), at(10, 1, 2)), (at(10, 4), at(10, 4, 2))]
    day = figures_for(rows, at(11, 12))[date(2026, 12, 10)]
    assert (day.expected, day.on_time, day.missing) == (24, 2, 22)


def test_earliest_send_of_an_hour_wins() -> None:
    rows = [(at(10, 0), at(10, 5)), (at(10, 0), at(10, 0, 10))]
    day = figures_for(rows, at(11, 12))[date(2026, 12, 10)]
    assert day.on_time == 1
    assert day.late == 0


def test_today_counts_only_hours_already_due() -> None:
    now = at(11, 6, 29)  # 06:00 is not due until 06:30
    today = figures_for([], now)[date(2026, 12, 11)]
    assert (today.expected, today.missing) == (6, 6)  # 00 to 05
    later = figures_for([], at(11, 6, 30))[date(2026, 12, 11)]
    assert later.expected == 7


def test_a_report_sent_before_its_deadline_counts_while_pending() -> None:
    now = at(11, 6, 10)
    today = figures_for([(at(11, 6), at(11, 6, 5))], now)[date(2026, 12, 11)]
    assert (today.expected, today.on_time, today.missing) == (7, 1, 6)


def test_a_late_send_counts_for_its_observation_hour_not_the_send_day() -> None:
    # The 23:00 report of the 10th left on the 11th: late on the 10th, and the
    # 11th must not gain a delivery from it.
    rows = [(at(10, 23), at(11, 5))]
    result = figures_for(rows, at(11, 12))
    tenth, eleventh = result[date(2026, 12, 10)], result[date(2026, 12, 11)]
    assert (tenth.late, tenth.missing, tenth.on_time) == (1, 23, 0)
    assert (eleventh.on_time, eleventh.late) == (0, 0)


def test_observation_time_is_rounded_down_to_its_hour() -> None:
    # 11:50 belongs to the 11:00 hour, and 12:00:30 to the 12:00 hour.
    rows = [
        (at(10, 11, 50), at(10, 11, 20)),
        (datetime(2026, 12, 10, 12, 0, 30, tzinfo=UTC), at(10, 12, 10)),
    ]
    day = figures_for(rows, at(11, 12))[date(2026, 12, 10)]
    assert (day.on_time, day.late) == (2, 0)


def test_day_boundary_is_utc() -> None:
    # 21:00 UTC on the 10th is the 10th's last report even when sent after midnight
    # (late), and 00:00 UTC on the 11th belongs to the 11th.
    rows = [(at(10, 21), at(11, 0, 40)), (at(11, 0), at(11, 0, 4))]
    result = figures_for(rows, at(11, 12))
    assert result[date(2026, 12, 10)].late == 1
    assert result[date(2026, 12, 11)].on_time == 1


def test_window_is_days_long_ending_today() -> None:
    result = summarise([], now=at(15, 10), days=30)
    assert len(result) == 30
    assert result[-1].day == date(2026, 12, 15)
    assert result[0].day == date(2026, 11, 16)


async def _send(
    session: AsyncSession,
    observed: datetime,
    sent: datetime | None,
    *,
    status: str = "sent",
    target: str = "wis2",
    station: str = "78958",
) -> None:
    session.add(
        ERegisterSend(
            observation_id=uuid4(),
            station_id=station,
            observed_at=observed.replace(tzinfo=None),
            target=target,
            status=status,
            sent_at=sent.replace(tzinfo=None) if sent else None,
        )
    )
    await session.commit()


async def test_loader_counts_only_sent_wis2_rows_for_the_station(
    db_async: AsyncSession,
) -> None:
    now = datetime.now(UTC).replace(hour=12, minute=0, second=0, microsecond=0)
    day = now.replace(hour=0)
    await _send(db_async, day, day + timedelta(minutes=2))
    await _send(db_async, day + timedelta(hours=3), None, status="failed")
    await _send(
        db_async,
        day + timedelta(hours=6),
        day + timedelta(hours=6, minutes=1),
        target="email",
    )
    await _send(
        db_async,
        day + timedelta(hours=9),
        day + timedelta(hours=9, minutes=1),
        station="99999",
    )
    result = await deliveries.daily_figures(
        db_async, station_id="78958", now=now, days=1
    )
    assert len(result) == 1
    assert result[0].on_time == 1
    assert result[0].missing == 11  # 01 to 11 are due; 12:00 is not past its grace


async def _holder(db_async: AsyncSession, key: str) -> User:
    user = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, key)
    await assign_role(db_async, user=user, role=role)
    return user


@pytest.fixture
async def reader(db_async: AsyncSession) -> User:
    return await _holder(db_async, "eregister.observe")


async def _get(
    user: User | None, query: str = "", *, app_key: str | None = None
) -> httpx.Response:
    headers = {}
    if user is not None:
        token = create_access_token(
            user.id,
            expires_delta=timedelta(minutes=auth_settings.ACCESS_TOKEN_EXPIRE_MINUTES),
            app=app_key,
        )
        headers = {"Authorization": f"Bearer {token}"}
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        return await client.get(
            f"/api/v1/eregister/wmo-deliveries{query}", headers=headers
        )


async def test_route_returns_figures_and_note(reader: User) -> None:
    response = await _get(reader, "?days=3")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["station_id"] == "78958"
    assert body["on_time_minutes"] == 30
    assert len(body["days"]) == 3
    assert "send log" in body["source_note"]
    assert response.headers["cache-control"] == "private, no-store"


async def test_route_refuses_a_user_without_register_access(
    db_async: AsyncSession,
) -> None:
    plain = await make_user(db_async)
    response = await _get(plain)
    assert response.status_code == 403


async def test_route_needs_sign_in() -> None:
    response = await _get(None)
    assert response.status_code == 401


async def test_route_rejects_out_of_range_days(reader: User) -> None:
    assert (await _get(reader, "?days=0")).status_code == 422
    assert (await _get(reader, "?days=91")).status_code == 422


@pytest.mark.parametrize("key", ["eregister.qc", "eregister.send"])
async def test_route_accepts_each_register_key(
    db_async: AsyncSession, key: str
) -> None:
    holder = await _holder(db_async, key)
    assert (await _get(holder, "?days=1")).status_code == 200


async def test_route_refuses_an_app_scoped_token(reader: User) -> None:
    # A gmsdash session token must not reach the register, key or no key.
    response = await _get(reader, app_key="gmsdash")
    assert response.status_code == 401
