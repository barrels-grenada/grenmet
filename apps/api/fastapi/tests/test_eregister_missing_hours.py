"""Missing-hour view of a station (#1309, first slice)."""

from datetime import UTC, date, datetime, timedelta
from uuid import uuid4

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.browser import get_browser_or_token_user
from src.auth.config import auth_settings
from src.auth.models import User
from src.auth.utils import create_access_token
from src.eregister import missing_hours
from src.eregister.models import ERegisterSend
from src.main import app
from tests import test_eregister_send as send_tests
from tests.factories import make_role_with_permission, make_user
from tests.test_eregister_send import register_exec

send_client = send_tests.send_client

Client = tuple[httpx.AsyncClient, User]
URL = "/api/v1/eregister/org/missing-hours"
KEY = "eregister.missing_hours.read"
DAY = date(2026, 12, 10)
NOW = datetime(2026, 12, 10, 12, 10, tzinfo=UTC)


def at(hour: int, minute: int = 0) -> datetime:
    return datetime(2026, 12, 10, hour, minute, tzinfo=UTC)


def statuses(hours: list[missing_hours.HourFigure]) -> list[str]:
    return [figure.status for figure in hours]


def test_each_hour_has_one_status() -> None:
    figures = missing_hours.hour_figures(
        expected_hours=range(24),
        sent=[(at(0), at(0, 5)), (at(1), at(1, 45)), (at(2), at(2, 5))],
        recorded=[(at(2), "accepted"), (at(3), "draft"), (at(4), "historical")],
        now=NOW,
        first=DAY,
        last=DAY,
    )
    got = statuses(figures)
    assert got[:6] == ["sent", "late", "sent", "recorded", "recorded", "missing"]
    # Hour 11 (deadline 11:30) is past, hour 12 (12:30) is not.
    assert got[11] == "missing"
    assert got[12] == "pending"
    assert got[23] == "pending"
    assert figures[1].sent_at == at(1, 45)
    assert figures[3].observation_state == "draft"


def test_the_first_send_of_an_hour_decides_and_naive_times_are_utc() -> None:
    naive = at(5, 50).replace(tzinfo=None)
    figures = missing_hours.hour_figures(
        expected_hours=[5],
        sent=[(at(5), naive), (at(5), at(5, 4))],
        recorded=[],
        now=NOW,
        first=DAY,
        last=DAY,
    )
    assert statuses(figures) == ["sent"]


def test_only_expected_hours_over_several_days() -> None:
    figures = missing_hours.hour_figures(
        expected_hours=[12, 0],
        sent=[],
        recorded=[],
        now=NOW + timedelta(days=5),
        first=DAY,
        last=DAY + timedelta(days=1),
    )
    assert [f.hour.hour for f in figures] == [0, 12, 0, 12]
    assert set(statuses(figures)) == {"missing"}


async def _grant(db: AsyncSession, *keys: str) -> dict[str, str]:
    app.dependency_overrides.pop(get_browser_or_token_user, None)
    user = await make_user(db)
    if keys:
        role, _ = await make_role_with_permission(db, *keys)
        user.roles = [role]
        await db.commit()
    token = create_access_token(
        user.id,
        expires_delta=timedelta(minutes=auth_settings.ACCESS_TOKEN_EXPIRE_MINUTES),
    )
    return {"Authorization": f"Bearer {token}"}


async def _record(hour: datetime, state: str, kind: str = "SYNOP") -> None:
    await register_exec(
        "INSERT INTO register_observations (id, station_id, kind, observed_at, body,"
        " state, actor_id) VALUES (:id, '78958', CAST(:kind AS observation_kind), :at,"
        " CAST('{}' AS jsonb), CAST(:state AS register_state), 'x')",
        id=uuid4(),
        at=hour,
        state=state,
        kind=kind,
    )


async def test_route_reads_the_register_and_the_send_log(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    headers = await _grant(db_async, KEY)
    day = (datetime.now(UTC) - timedelta(days=2)).replace(
        hour=0, minute=0, second=0, microsecond=0
    )
    for hour, minutes in ((0, 2), (1, 50)):
        valid = day + timedelta(hours=hour)
        db_async.add(
            ERegisterSend(
                observation_id=uuid4(),
                station_id="78958",
                observed_at=valid.replace(tzinfo=None),
                target="wis2",
                status="sent",
                sent_at=(valid + timedelta(minutes=minutes)).replace(tzinfo=None),
            )
        )
    # A failed send and another station's send are not deliveries.
    db_async.add(
        ERegisterSend(
            observation_id=uuid4(),
            station_id="78958",
            observed_at=(day + timedelta(hours=2)).replace(tzinfo=None),
            target="wis2",
            status="failed",
        )
    )
    await db_async.commit()
    await _record(day + timedelta(hours=2), "accepted")
    await _record(day + timedelta(hours=3), "rejected")  # not live
    await _record(day + timedelta(hours=4), "accepted", kind="METAR")  # not a SYNOP

    response = await client.get(
        URL,
        params={
            "station_id": "78958",
            "start": day.date().isoformat(),
            "end": day.date().isoformat(),
        },
        headers=headers,
    )

    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "private, no-store"
    body = response.json()
    assert body["station_id"] == "78958"
    assert body["expected_hours_utc"] == list(range(24))
    got = [h["status"] for h in body["hours"]]
    assert got[:5] == ["sent", "late", "recorded", "missing", "missing"]
    assert body["hours"][2]["observation_state"] == "accepted"
    assert body["counts"] == {
        "sent": 1,
        "late": 1,
        "recorded": 1,
        "missing": 21,
        "pending": 0,
    }


@pytest.mark.parametrize(
    ("params", "status"),
    [
        ({"station_id": "78958", "start": "2026-12-10", "end": "2026-12-09"}, 422),
        ({"station_id": "78958", "start": "2026-12-01", "end": "2026-12-31"}, 200),
        ({"station_id": "78958", "start": "2026-12-01", "end": "2027-01-01"}, 422),
        ({"station_id": "99999", "start": "2026-12-01", "end": "2026-12-02"}, 404),
        ({"station_id": "78958", "start": "1999-12-01", "end": "2026-12-02"}, 422),
        ({"station_id": "78958", "end": "2026-12-02"}, 422),
        ({"start": "2026-12-01", "end": "2026-12-02"}, 422),
        ({"station_id": "bad id", "start": "2026-12-01", "end": "2026-12-02"}, 422),
    ],
)
async def test_the_range_and_station_are_checked(
    send_client: Client,
    db_async: AsyncSession,
    params: dict[str, str],
    status: int,
) -> None:
    client, _ = send_client
    headers = await _grant(db_async, KEY)
    response = await client.get(URL, params=params, headers=headers)
    assert response.status_code == status, response.text


async def test_the_route_needs_its_own_key(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    params = {"station_id": "78958", "start": "2026-12-01", "end": "2026-12-02"}
    for keys in ((), ("eregister.qms.read", "eregister.qc_limits.read")):
        headers = await _grant(db_async, *keys)
        assert (
            await client.get(URL, params=params, headers=headers)
        ).status_code == 403
    app.dependency_overrides.pop(get_browser_or_token_user, None)
    assert (await client.get(URL, params=params)).status_code == 401
