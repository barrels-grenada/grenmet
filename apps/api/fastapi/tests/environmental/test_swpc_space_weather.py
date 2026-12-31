"""NOAA SWPC space weather: parsing, client, storage, endpoint (no network)."""

from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.environmental import service, swpc_space_weather
from src.environmental.config import EnvironmentalConfig, environmental_settings
from src.environmental.models import (
    SpaceWeatherAlert,
    SpaceWeatherFetch,
    SpaceWeatherScale,
)

NOW = datetime(2026, 12, 17, 12, 0, tzinfo=UTC)


def _scales(g: object = "2", s: object = "0", r: object = "1") -> dict:
    return {
        "0": {
            "DateStamp": "2026-12-17",
            "TimeStamp": "11:50:00",
            "R": {"Scale": r, "Text": "minor", "MinorProb": "30", "MajorProb": "5"},
            "S": {"Scale": s, "Text": "none", "Prob": "1"},
            "G": {"Scale": g, "Text": "moderate"},
        },
        "-1": {},
    }


def _alert(
    product: str = "ALTK06", issued: str = "2026-12-17 09:30:12.123", **extra: object
) -> dict:
    return {
        "product_id": product,
        "issue_datetime": issued,
        "message": (
            "Space Weather Message Code: ALTK06\r\nSerial Number: 1\r\n"
            "Issue Time: 2026 Dec 17 0930 UTC\r\n\r\n"
            "ALERT: Geomagnetic K-index of 6\r\nThreshold Reached: 2026 Dec 17 0929 UTC"
        ),
        **extra,
    }


ALERTS = [
    _alert(),
    _alert("WARK05", "2026-12-16 20:00:00.000"),
]


def _config(**extra: object) -> EnvironmentalConfig:
    return EnvironmentalConfig(_env_file=None, SWPC_ENABLED=True, **extra)


def _client(
    scales: object = None, alerts: object = None
) -> tuple[httpx.AsyncClient, list[httpx.Request]]:
    seen: list[httpx.Request] = []
    bodies = {
        "noaa-scales.json": _scales() if scales is None else scales,
        "alerts.json": ALERTS if alerts is None else alerts,
    }

    def respond(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json=bodies[request.url.path.rsplit("/", 1)[-1]])

    return httpx.AsyncClient(transport=httpx.MockTransport(respond)), seen


def test_parse_scales_reads_g_s_r_and_time() -> None:
    row = swpc_space_weather.parse_scales(_scales())
    assert (row["geomagnetic"], row["solar_radiation"], row["radio_blackout"]) == (
        2,
        0,
        1,
    )
    assert row["geomagnetic_text"] == "moderate"
    assert row["observed_at"] == datetime(2026, 12, 17, 11, 50, tzinfo=UTC).replace(
        tzinfo=None
    )


def test_parse_scales_skips_bad_levels_but_keeps_good_ones() -> None:
    payload = _scales(g="nan", s=3, r="9")
    payload["0"]["S"]["Text"] = "x" * 99
    row = swpc_space_weather.parse_scales(payload)
    assert row["geomagnetic"] is None
    assert row["geomagnetic_text"] is None
    assert row["radio_blackout"] is None
    assert row["solar_radiation"] == 3
    assert len(row["solar_radiation_text"]) == 40


@pytest.mark.parametrize(
    "payload",
    [
        {},
        [],
        "x",
        None,
        {"0": []},
        _scales(g="inf", s=None, r=2.5),
    ],
)
def test_parse_scales_rejects_unusable_payload(payload: object) -> None:
    with pytest.raises(swpc_space_weather.ProviderError):
        swpc_space_weather.parse_scales(payload)


def test_parse_alerts_orders_newest_first_with_headline() -> None:
    rows = swpc_space_weather.parse_alerts(list(reversed(ALERTS)))
    assert [r["product_id"] for r in rows] == ["ALTK06", "WARK05"]
    assert rows[0]["headline"] == "ALERT: Geomagnetic K-index of 6"
    assert rows[0]["issued_at"] == datetime(
        2026, 12, 17, 9, 30, 12, tzinfo=UTC
    ).replace(tzinfo=None)
    assert rows[0]["alert_id"] == "ALTK06-20261217T093012"


def test_parse_alerts_skips_bad_items_and_truncates() -> None:
    rows = swpc_space_weather.parse_alerts(
        [
            "junk",
            {"product_id": "A", "issue_datetime": "soon", "message": "m"},
            {"product_id": "", "issue_datetime": "2026-12-17 01:00:00", "message": "m"},
            {"product_id": "B", "issue_datetime": "2026-12-17 01:00:00", "message": ""},
            {"product_id": "C", "issue_datetime": None, "message": "m"},
            {
                "product_id": "L" * 30,
                "issue_datetime": "2026-12-17 01:00:00",
                "message": "m",
            },
            _alert("D", "2026-12-17 01:00:00")
            | {"message": "WARNING: " + "w" * 900 + "\n" + "z" * 5000},
            _alert("D", "2026-12-17 01:00:00"),
        ]
    )
    assert [r["product_id"] for r in rows] == ["D"]
    assert len(rows[0]["message"]) <= 2000


@pytest.mark.parametrize("payload", [{}, "x", None, 5])
def test_parse_alerts_rejects_malformed_payload(payload: object) -> None:
    with pytest.raises(swpc_space_weather.ProviderError):
        swpc_space_weather.parse_alerts(payload)


def test_only_swpc_urls_are_accepted() -> None:
    for good in (
        "https://www.swpc.noaa.gov/x",
        "https://services.swpc.noaa.gov/products/alerts.json",
    ):
        assert swpc_space_weather.safe_url(good) == good
    for bad in (
        "http://services.swpc.noaa.gov/x",
        "https://services.swpc.noaa.gov.evil.example/x",
        "https://evil.example/https://www.swpc.noaa.gov/",
        "javascript:alert(1)",
        None,
        5,
    ):
        assert swpc_space_weather.safe_url(bad) is None


def test_config_is_off_by_default_with_swpc_url() -> None:
    config = EnvironmentalConfig(_env_file=None)
    assert config.SWPC_ENABLED is False
    assert swpc_space_weather.safe_url(config.SWPC_BASE_URL) is not None


def test_client_ignores_environment_and_never_redirects() -> None:
    client = swpc_space_weather.make_client(_config())
    assert client.follow_redirects is False
    t = client.timeout
    assert None not in (t.connect, t.read, t.write, t.pool)


async def test_fetch_requests_both_documents_from_swpc() -> None:
    client, seen = _client()
    async with client:
        scales, alerts = await swpc_space_weather.fetch_space_weather(client, _config())
    assert len(alerts) == 2
    assert scales["geomagnetic"] == 2
    assert [str(r.url) for r in seen] == [
        "https://services.swpc.noaa.gov/products/noaa-scales.json",
        "https://services.swpc.noaa.gov/products/alerts.json",
    ]


async def test_fetch_refuses_a_base_url_off_swpc() -> None:
    client, seen = _client()
    async with client:
        with pytest.raises(swpc_space_weather.ProviderError, match="SWPC host"):
            await swpc_space_weather.fetch_space_weather(
                client, _config(SWPC_BASE_URL="https://evil.example/products/")
            )
    assert seen == []


@pytest.mark.parametrize("status", [429, 500, 404, 302])
async def test_fetch_http_error_or_redirect_raises(status: int) -> None:
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(status))
    ) as client:
        with pytest.raises(swpc_space_weather.ProviderError):
            await swpc_space_weather.fetch_space_weather(client, _config())


async def test_fetch_timeout_and_bad_json_raise() -> None:
    def timeout(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(timeout)) as client:
        with pytest.raises(swpc_space_weather.ProviderError):
            await swpc_space_weather.fetch_space_weather(client, _config())
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(200, text="<html>"))
    ) as client:
        with pytest.raises(swpc_space_weather.ProviderError):
            await swpc_space_weather.fetch_space_weather(client, _config())


async def test_fetch_stops_reading_an_oversized_body(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(swpc_space_weather, "MAX_BYTES", 1000)
    pulled: list[int] = []

    class Endless(httpx.AsyncByteStream):
        async def __aiter__(self) -> AsyncIterator[bytes]:
            for _ in range(10_000):
                pulled.append(1)
                yield b"x" * 400

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(200, stream=Endless()))
    ) as client:
        with pytest.raises(swpc_space_weather.ProviderError, match="too large"):
            await swpc_space_weather.fetch_space_weather(client, _config())
    assert len(pulled) <= 4


async def _refresh(
    db: AsyncSession,
    scales: object = None,
    alerts: object = None,
    now: datetime | None = None,
) -> int:
    client, _ = _client(scales, alerts)
    async with client:
        return await service.refresh_space_weather(
            db, config=_config(), client=client, now=now or datetime.now(UTC)
        )


async def _read(db: AsyncSession, now: datetime, hours: int = 24):
    return await service.get_space_weather(
        db, hours=hours, limit=20, config=_config(), now=now
    )


async def test_refresh_is_noop_when_disabled(db_async: AsyncSession) -> None:
    config = EnvironmentalConfig(_env_file=None)
    assert await service.refresh_space_weather(db_async, config=config) == 0
    assert await db_async.get(SpaceWeatherFetch, "noaa_swpc") is None


async def test_refresh_is_idempotent_and_replaces_scales(
    db_async: AsyncSession,
) -> None:
    # ALERTS has fixed dates and old alerts are dropped, so the clock is fixed too.
    assert await _refresh(db_async, now=NOW) == 2
    assert await _refresh(db_async, scales=_scales(g="4", r="0"), now=NOW) == 2
    total = await db_async.execute(select(func.count()).select_from(SpaceWeatherAlert))
    assert total.scalar_one() == 2
    row = await db_async.get(SpaceWeatherScale, "current")
    assert row is not None
    assert (row.geomagnetic, row.radio_blackout) == (4, 0)


async def test_old_alerts_are_pruned(db_async: AsyncSession) -> None:
    old = _alert(
        "OLD", (datetime.now(UTC) - timedelta(days=9)).strftime("%Y-%m-%d %H:%M:%S")
    )
    await _refresh(
        db_async,
        alerts=[old, _alert("NEW", datetime.now(UTC).strftime("%Y-%m-%d %H:%M:%S"))],
    )
    ids = (await db_async.execute(select(SpaceWeatherAlert.product_id))).scalars().all()
    assert ids == ["NEW"]


async def test_failed_fetch_leaves_previous_rows_and_fetch_time(
    db_async: AsyncSession,
) -> None:
    await _refresh(db_async)
    before = await db_async.get(SpaceWeatherFetch, "noaa_swpc")
    assert before is not None
    first = before.fetched_at
    for bodies in ((200, 503), (503, 200)):
        calls = iter(bodies)

        def flaky(request: httpx.Request, calls=calls) -> httpx.Response:
            code = next(calls)
            if code != 200:
                return httpx.Response(code)
            return httpx.Response(
                200, json=_scales(g="5") if "scales" in request.url.path else ALERTS
            )

        async with httpx.AsyncClient(transport=httpx.MockTransport(flaky)) as bad:
            with pytest.raises(swpc_space_weather.ProviderError):
                await service.refresh_space_weather(
                    db_async, config=_config(), client=bad
                )
    await db_async.refresh(before)
    assert before.fetched_at == first
    row = await db_async.get(SpaceWeatherScale, "current")
    assert row is not None
    assert row.geomagnetic == 2


async def test_no_fetch_ever_is_unavailable(db_async: AsyncSession) -> None:
    result = await _read(db_async, datetime.now(UTC))
    assert result.available is False
    assert result.alerts == []
    assert result.geomagnetic is None


async def test_quiet_window_with_a_fresh_fetch_is_available_and_empty(
    db_async: AsyncSession,
) -> None:
    await _refresh(db_async, alerts=[])
    result = await _read(db_async, datetime.now(UTC))
    assert result.available is True
    assert result.alerts == []
    assert result.stale is False
    assert result.geomagnetic is not None
    assert result.geomagnetic.scale == 2


async def test_old_fetch_is_available_but_stale(db_async: AsyncSession) -> None:
    await _refresh(db_async)
    result = await _read(db_async, datetime.now(UTC) + timedelta(hours=2))
    assert result.available is True
    assert result.stale is True


@pytest.mark.usefixtures("db_async")
async def test_endpoint_unavailable_when_disabled(
    async_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(environmental_settings, "SWPC_ENABLED", False)
    response = await async_client.get("/api/v1/environment/public/space-weather")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["available"] is False
    assert body["alerts"] == []
    assert body["is_gms_product"] is False
    assert "NOAA" in body["attribution"]
    assert body["source_url"] == "https://www.swpc.noaa.gov/"


async def test_endpoint_serves_scales_and_alerts_with_credit(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(environmental_settings, "SWPC_ENABLED", True)
    now = datetime.now(UTC)
    fresh = _alert("ALTK06", (now - timedelta(hours=1)).strftime("%Y-%m-%d %H:%M:%S"))
    older = _alert("WARK05", (now - timedelta(hours=30)).strftime("%Y-%m-%d %H:%M:%S"))
    await _refresh(db_async, alerts=[fresh, older])
    response = await async_client.get("/api/v1/environment/public/space-weather")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["available"] is True
    assert body["is_gms_product"] is False
    assert body["provenance"]["status"] == "external"
    assert body["provenance"]["source"].startswith("NOAA")
    assert "official warnings" in body["attribution"]
    assert body["geomagnetic"] == {"scale": 2, "text": "moderate"}
    assert body["radio_blackout"]["scale"] == 1
    assert body["solar_radiation"]["scale"] == 0
    assert body["observed_at"].startswith("2026-12-17T11:50")
    assert [a["product_id"] for a in body["alerts"]] == ["ALTK06"]
    assert body["alerts"][0]["headline"].startswith("ALERT:")
    assert "s-maxage" in response.headers["cache-control"]
    wide = await async_client.get("/api/v1/environment/public/space-weather?hours=72")
    assert [a["product_id"] for a in wide.json()["alerts"]] == ["ALTK06", "WARK05"]


@pytest.mark.usefixtures("db_async")
async def test_endpoint_validates_query(async_client: httpx.AsyncClient) -> None:
    base = "/api/v1/environment/public/space-weather"
    assert (await async_client.get(f"{base}?hours=0")).status_code == 422
    assert (await async_client.get(f"{base}?hours=9999")).status_code == 422
    assert (await async_client.get(f"{base}?limit=0")).status_code == 422
    assert (await async_client.get(f"{base}?limit=5000")).status_code == 422


def test_huge_integer_scale_is_skipped_not_an_overflow() -> None:
    row = swpc_space_weather.parse_scales(_scales(g=10**400, s="1" * 400, r="1"))
    assert row["geomagnetic"] is None
    assert row["solar_radiation"] is None
    assert row["radio_blackout"] == 1


@pytest.mark.parametrize(
    "body",
    ["[" * 200_000, "1" * 5000, '{"0": ' * 50_000],
    ids=["deep", "digits", "nest"],
)
async def test_hostile_json_raises_provider_error(body: str) -> None:
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(200, text=body))
    ) as client:
        with pytest.raises(swpc_space_weather.ProviderError):
            await swpc_space_weather.fetch_space_weather(client, _config())


def test_alert_with_nul_or_lone_surrogate_is_skipped_and_others_kept() -> None:
    bad_message = _alert("NUL1", "2026-12-17 09:00:00") | {"message": "ALERT: a\x00b"}
    bad_surrogate = _alert("SUR1", "2026-12-17 09:01:00") | {
        "message": "ALERT: \ud800 broken"
    }
    bad_product = _alert("P\x00", "2026-12-17 09:02:00")
    rows = swpc_space_weather.parse_alerts(
        [bad_message, bad_surrogate, bad_product, _alert("OK1", "2026-12-17 09:03:00")]
    )
    assert [r["product_id"] for r in rows] == ["OK1"]
    for row in rows:
        row["message"].encode("utf-8")


def test_scale_text_with_nul_is_dropped() -> None:
    payload = _scales()
    payload["0"]["G"]["Text"] = "mod\x00erate"
    row = swpc_space_weather.parse_scales(payload)
    assert row["geomagnetic"] == 2
    assert row["geomagnetic_text"] is None


def test_alert_issued_more_than_five_minutes_ahead_is_skipped() -> None:
    now = datetime(2026, 12, 17, 12, 0, tzinfo=UTC).replace(tzinfo=None)
    rows = swpc_space_weather.parse_alerts(
        [
            _alert("SOON", "2026-12-17 12:04:00"),
            _alert("FAR", "2026-12-17 12:06:00"),
            _alert("DAY", "2026-12-18 12:00:00"),
        ],
        now=now,
    )
    assert [r["product_id"] for r in rows] == ["SOON"]


def test_scales_observed_more_than_five_minutes_ahead_have_no_time() -> None:
    now = datetime(2026, 12, 17, 11, 50 - 20, tzinfo=UTC).replace(tzinfo=None)
    row = swpc_space_weather.parse_scales(_scales(), now=now)
    assert row["observed_at"] is None
    assert row["geomagnetic"] == 2
    near = datetime(2026, 12, 17, 11, 46, tzinfo=UTC).replace(tzinfo=None)
    assert swpc_space_weather.parse_scales(_scales(), now=near)["observed_at"]
