"""QMS metrics: GMS quality targets measured from the register and send log."""

from datetime import UTC, date, datetime, timedelta
from uuid import uuid4

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.browser import get_browser_or_token_user
from src.auth.config import auth_settings
from src.auth.models import User
from src.auth.utils import create_access_token
from src.eregister import qms
from src.eregister.models import ERegisterSend
from src.eregister.schemas import QmsMetric
from src.main import app
from src.monitoring.models import UptimeCheck
from tests import test_eregister_send as send_tests
from tests.factories import make_role_with_permission, make_user
from tests.test_eregister_send import register_exec

send_client = send_tests.send_client

Client = tuple[httpx.AsyncClient, User]
URL = "/api/v1/eregister/org/qms-metrics"


def at(day: int, hour: int, minute: int = 0) -> datetime:
    return datetime(2026, 12, day, hour, minute, tzinfo=UTC)


def by_key(metrics: list[QmsMetric]) -> dict[str, QmsMetric]:
    return {metric.key: metric for metric in metrics}


def test_products_on_time_counts_hours_sent_within_the_window() -> None:
    rows = [(at(10, h), at(10, h, 5)) for h in range(20)]  # 20 on time, 4 missing
    metric = qms.products_on_time(
        rows, now=at(11, 12), first=date(2026, 12, 10), last=date(2026, 12, 10)
    )
    assert (metric.numerator, metric.denominator) == (20, 24)
    assert metric.value_percent == 83.33
    assert metric.status == "not_met"
    assert metric.unmeasured_reason is None


def test_products_on_time_meets_the_target() -> None:
    # 21 hours (00 to 20 UTC) are due at 20:30.
    now, day = at(10, 20, 30), date(2026, 12, 10)
    nineteen = [(at(10, h), at(10, h, 1)) for h in range(19)]
    low = qms.products_on_time(nineteen, now=now, first=day, last=day)
    assert (low.numerator, low.denominator) == (19, 21)  # 90.47%
    assert low.status == "not_met"
    full = qms.products_on_time(
        [(at(10, h), at(10, h, 1)) for h in range(21)], now=now, first=day, last=day
    )
    assert full.value_percent == 100.0
    assert full.status == "met"


def test_a_value_just_under_target_is_not_rounded_into_met() -> None:
    assert qms._percent(94_999, 100_000) == 94.99


def test_nothing_due_is_unmeasured_not_zero() -> None:
    metric = qms.products_on_time(
        [], now=at(10, 0, 10), first=date(2026, 12, 10), last=date(2026, 12, 10)
    )
    assert metric.value_percent is None
    assert metric.status == "unmeasured"
    assert metric.unmeasured_reason == qms.NOTHING_DUE


def test_archive_completeness_counts_ended_hours_with_a_record() -> None:
    held = [at(10, h, 20) for h in range(10)] + [at(10, 3, 50)]  # two in hour 03
    metric = qms.archive_completeness(
        held, now=at(10, 12, 30), first=date(2026, 12, 10), last=date(2026, 12, 10)
    )
    # Hours 00 to 11 have ended: 12 due, 10 held.
    assert (metric.numerator, metric.denominator) == (10, 12)
    assert metric.status == "not_met"


def test_archive_completeness_ignores_the_running_hour() -> None:
    metric = qms.archive_completeness(
        [at(10, h) for h in range(3)],
        now=at(10, 3, 59),
        first=date(2026, 12, 10),
        last=date(2026, 12, 10),
    )
    assert (metric.numerator, metric.denominator) == (3, 3)
    assert metric.status == "met"


def test_unmeasurable_targets_are_null_with_a_reason() -> None:
    metrics = by_key(qms.unmeasured_targets())
    assert set(metrics) == {"metar_availability"}
    metric = metrics["metar_availability"]
    assert metric.value_percent is None
    assert metric.status == "unmeasured"
    assert metric.unmeasured_reason
    assert metric.target_percent == 98.0


def test_uptime_metrics_are_percent_of_passing_probes() -> None:
    metrics = by_key(
        qms.uptime_metrics({"gms_website": (200, 199), "cap_feed": (10, 10)})
    )
    assert list(metrics) == ["website_availability", "cap_feed_availability"]
    website = metrics["website_availability"]
    assert (website.numerator, website.denominator, website.unit) == (
        199,
        200,
        "checks",
    )
    assert website.value_percent == 99.5
    assert website.status == "met"
    assert website.target_percent == 99.5
    assert metrics["cap_feed_availability"].value_percent == 100.0
    assert metrics["cap_feed_availability"].target_percent == 99.9


def test_uptime_below_target_is_not_met() -> None:
    metrics = by_key(
        qms.uptime_metrics({"gms_website": (1000, 994), "cap_feed": (1000, 998)})
    )
    assert metrics["website_availability"].status == "not_met"
    assert metrics["cap_feed_availability"].status == "not_met"


def test_uptime_with_no_probe_data_is_no_data_not_one_hundred() -> None:
    metrics = qms.uptime_metrics({"gms_website": (0, 0)})
    assert len(metrics) == 2  # a target with no row at all is also reported
    for metric in metrics:
        assert metric.value_percent is None
        assert metric.status == "unmeasured"
        assert metric.numerator is None
        assert metric.unmeasured_reason == qms.NO_PROBES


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


async def _archive(hour: datetime, state: str, kind: str = "SYNOP") -> None:
    await register_exec(
        "INSERT INTO register_observations (id, station_id, kind, observed_at, body,"
        " state, actor_id) VALUES (:id, '78958', CAST(:kind AS observation_kind), :at,"
        " CAST('{}' AS jsonb), CAST(:state AS register_state), 'x')",
        id=uuid4(),
        at=hour,
        state=state,
        kind=kind,
    )


async def test_route_reads_the_send_log_and_the_register(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    headers = await _grant(db_async, "eregister.qms.read")
    day = datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    yesterday = day - timedelta(days=1)
    for hour in range(24):
        valid = yesterday + timedelta(hours=hour)
        db_async.add(
            ERegisterSend(
                observation_id=uuid4(),
                station_id="78958",
                observed_at=valid.replace(tzinfo=None),
                target="wis2",
                status="sent",
                sent_at=(valid + timedelta(minutes=2)).replace(tzinfo=None),
            )
        )
        if hour % 2 == 0:
            await _archive(valid, "accepted")
    await _archive(yesterday + timedelta(hours=1), "historical")
    await _archive(yesterday + timedelta(hours=3), "rejected")
    await _archive(yesterday + timedelta(hours=5), "accepted", kind="METAR")
    await db_async.commit()

    response = await client.get(
        URL,
        params={
            "start": yesterday.date().isoformat(),
            "end": yesterday.date().isoformat(),
        },
        headers=headers,
    )

    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "private, no-store"
    body = response.json()
    assert body["station_id"] == "78958"
    metrics = {m["key"]: m for m in body["metrics"]}
    assert metrics["products_on_time"]["value_percent"] == 100.0
    assert metrics["products_on_time"]["status"] == "met"
    # 12 even hours plus the historical hour 01; rejected and METAR rows do not count.
    assert (
        metrics["archive_completeness"]["numerator"],
        metrics["archive_completeness"]["denominator"],
    ) == (13, 24)
    assert metrics["archive_completeness"]["status"] == "not_met"
    assert metrics["metar_availability"]["value_percent"] is None
    # No probe ran in the range: no data, never 100%.
    assert metrics["website_availability"]["value_percent"] is None
    assert metrics["website_availability"]["status"] == "unmeasured"
    assert metrics["website_availability"]["unmeasured_reason"] == qms.NO_PROBES
    assert metrics["cap_feed_availability"]["value_percent"] is None


async def test_route_reports_uptime_over_the_range(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    headers = await _grant(db_async, "eregister.qms.read")
    day = datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    yesterday = (day - timedelta(days=1)).replace(tzinfo=None)

    def probe(target: str, minutes: int, ok: bool) -> UptimeCheck:
        return UptimeCheck(
            target=target,
            checked_at=yesterday + timedelta(minutes=minutes),
            ok=ok,
            status=200 if ok else 500,
            latency_ms=5,
        )

    db_async.add_all(
        [probe("gms_website", m, m != 10) for m in range(0, 100, 5)]  # 19 of 20
        + [probe("cap_feed", 0, True)]
        # Outside the requested day: must not count.
        + [probe("cap_feed", -5, False), probe("gms_website", 24 * 60, False)]
    )
    await db_async.commit()

    response = await client.get(
        URL,
        params={
            "start": yesterday.date().isoformat(),
            "end": yesterday.date().isoformat(),
        },
        headers=headers,
    )

    assert response.status_code == 200, response.text
    metrics = {m["key"]: m for m in response.json()["metrics"]}
    website = metrics["website_availability"]
    assert (website["numerator"], website["denominator"]) == (19, 20)
    assert website["unit"] == "checks"
    assert website["value_percent"] == 95.0
    assert website["status"] == "not_met"
    assert metrics["cap_feed_availability"]["value_percent"] == 100.0
    assert metrics["cap_feed_availability"]["status"] == "met"


async def test_route_needs_the_qms_key(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    headers = await _grant(db_async, "eregister.observe")
    assert (await client.get(URL, headers=headers)).status_code == 403


async def test_route_needs_sign_in(send_client: Client) -> None:
    client, _ = send_client
    app.dependency_overrides.pop(get_browser_or_token_user, None)
    assert (await client.get(URL)).status_code == 401


@pytest.mark.parametrize(
    "query",
    [
        {"start": "2026-12-10", "end": "2026-12-01"},
        {"start": "2024-01-01", "end": "2026-12-01"},
        {"start": "2999-01-01", "end": "2999-01-02"},
        {"start": "not-a-date"},
        {"end": "0001-01-05"},
        {"start": "0001-01-01", "end": "0001-01-05"},
        {"end": "9999-12-31"},
        {"start": "9999-12-30", "end": "9999-12-31"},
    ],
)
async def test_route_rejects_bad_ranges(
    send_client: Client, db_async: AsyncSession, query: dict[str, str]
) -> None:
    client, _ = send_client
    headers = await _grant(db_async, "eregister.qms.read")
    assert (await client.get(URL, params=query, headers=headers)).status_code == 422


async def test_route_defaults_to_the_last_30_days(
    send_client: Client, db_async: AsyncSession
) -> None:
    client, _ = send_client
    headers = await _grant(db_async, "eregister.qms.read")
    body = (await client.get(URL, headers=headers)).json()
    assert (
        date.fromisoformat(body["end"]) - date.fromisoformat(body["start"])
    ).days == 29
