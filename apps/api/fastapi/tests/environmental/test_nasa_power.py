"""NASA POWER daily climate: parsing, client, idempotent storage, endpoint (no network)."""

import json
from collections.abc import AsyncIterator
from datetime import date

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.environmental import nasa_power, service
from src.environmental.config import EnvironmentalConfig, environmental_settings
from src.environmental.models import ClimateDaily
from src.environmental.points import POINT_IDS, POINTS

TODAY = date(2026, 12, 16)


def _payload(rain: dict[str, float], sun: dict[str, float]) -> dict:
    return {
        "type": "Feature",
        "properties": {
            "parameter": {"PRECTOTCORR": rain, "ALLSKY_SFC_SW_DWN": sun},
        },
    }


GOOD = _payload(
    {"20261213": 0.0, "20261214": 12.5, "20261215": -999.0},
    {"20261213": 5.1, "20261214": 4.2, "20261215": -999.0},
)


def _config() -> EnvironmentalConfig:
    return EnvironmentalConfig(_env_file=None, NASA_POWER_ENABLED=True)


def _client(
    handler: httpx.MockTransport | None = None,
) -> tuple[httpx.AsyncClient, list[httpx.Request]]:
    seen: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json=GOOD)

    return httpx.AsyncClient(transport=handler or httpx.MockTransport(respond)), seen


def test_parse_drops_fill_values_and_empty_days() -> None:
    rows = nasa_power.parse_daily(GOOD)
    assert rows == [
        {"day": date(2026, 12, 13), "precipitation_mm": 0.0, "solar_kwh_m2": 5.1},
        {"day": date(2026, 12, 14), "precipitation_mm": 12.5, "solar_kwh_m2": 4.2},
    ]


def test_parse_keeps_a_day_with_one_value() -> None:
    rows = nasa_power.parse_daily(
        _payload({"20261214": 3.0, "20261215": -999.0}, {"20261214": -999.0})
    )
    assert rows == [
        {"day": date(2026, 12, 14), "precipitation_mm": 3.0, "solar_kwh_m2": None}
    ]


@pytest.mark.parametrize(
    "payload",
    [{}, {"properties": {}}, {"properties": {"parameter": {"PRECTOTCORR": []}}}],
)
def test_parse_rejects_malformed_payload(payload: dict) -> None:
    with pytest.raises(nasa_power.ProviderError):
        nasa_power.parse_daily(payload)


def test_parse_rejects_bad_date_key() -> None:
    with pytest.raises(nasa_power.ProviderError):
        nasa_power.parse_daily(_payload({"not-a-day": 1.0}, {}))


def test_config_is_off_by_default_with_nasa_url() -> None:
    config = EnvironmentalConfig(_env_file=None)
    assert config.NASA_POWER_ENABLED is False
    assert config.NASA_POWER_BASE_URL.startswith("https://power.larc.nasa.gov/")


def test_client_ignores_environment_and_never_redirects() -> None:
    client = nasa_power.make_client(_config())
    assert client.follow_redirects is False
    t = client.timeout
    assert None not in (t.connect, t.read, t.write, t.pool)


async def test_fetch_daily_sends_point_and_window() -> None:
    client, seen = _client()
    async with client:
        rows = await nasa_power.fetch_daily(
            client, _config(), POINTS[0], start=date(2026, 12, 13), end=TODAY
        )
    assert len(rows) == 2
    params = dict(seen[0].url.params)
    assert params["start"] == "20261213"
    assert params["end"] == "20261216"
    assert params["latitude"] == str(POINTS[0].lat)
    assert params["longitude"] == str(POINTS[0].lon)
    assert params["parameters"] == "PRECTOTCORR,ALLSKY_SFC_SW_DWN"
    assert params["community"] == "RE"
    assert params["format"] == "JSON"


@pytest.mark.parametrize("status", [429, 500, 404])
async def test_fetch_daily_http_error_raises(status: int) -> None:
    client = httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(status))
    )
    async with client:
        with pytest.raises(nasa_power.ProviderError):
            await nasa_power.fetch_daily(
                client, _config(), POINTS[0], start=TODAY, end=TODAY
            )


async def test_fetch_daily_timeout_and_bad_json_raise() -> None:
    def timeout(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(timeout)) as client:
        with pytest.raises(nasa_power.ProviderError):
            await nasa_power.fetch_daily(
                client, _config(), POINTS[0], start=TODAY, end=TODAY
            )
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(200, text="<html>"))
    ) as client:
        with pytest.raises(nasa_power.ProviderError):
            await nasa_power.fetch_daily(
                client, _config(), POINTS[0], start=TODAY, end=TODAY
            )


async def test_refresh_is_noop_when_disabled(db_async: AsyncSession) -> None:
    config = EnvironmentalConfig(_env_file=None)
    assert await service.refresh_climate(db_async, config=config, today=TODAY) == 0


async def test_refresh_is_idempotent(db_async: AsyncSession) -> None:
    config = _config()
    client, seen = _client()
    async with client:
        first = await service.refresh_climate(
            db_async, config=config, client=client, today=TODAY
        )
    assert first == 2 * len(POINT_IDS)
    assert len(seen) == len(POINTS)

    # A second run with a revised value updates the day, adds nothing.
    revised = _payload({"20261213": 1.0, "20261214": 12.5}, {"20261213": 5.1})
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(200, json=revised))
    ) as client:
        await service.refresh_climate(
            db_async, config=config, client=client, today=TODAY
        )
    total = await db_async.execute(select(func.count()).select_from(ClimateDaily))
    assert total.scalar_one() == 2 * len(POINT_IDS)
    row = await db_async.get(ClimateDaily, ("carriacou", date(2026, 12, 13)))
    assert row is not None
    assert row.precipitation_mm == 1.0


async def test_failed_fetch_leaves_previous_rows(db_async: AsyncSession) -> None:
    config = _config()
    client, _ = _client()
    async with client:
        await service.refresh_climate(
            db_async, config=config, client=client, today=TODAY
        )
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(503))
    ) as bad:
        with pytest.raises(nasa_power.ProviderError):
            await service.refresh_climate(
                db_async, config=config, client=bad, today=TODAY
            )
    total = await db_async.execute(select(func.count()).select_from(ClimateDaily))
    assert total.scalar_one() == 2 * len(POINT_IDS)


@pytest.mark.usefixtures("db_async")
async def test_endpoint_unavailable_when_disabled(
    async_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(environmental_settings, "NASA_POWER_ENABLED", False)
    response = await async_client.get(
        "/api/v1/environment/public/climate-daily?point=carriacou"
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["available"] is False
    assert body["series"] == []
    assert body["is_gms_product"] is False
    assert "NASA" in body["attribution"]


async def test_endpoint_serves_stored_days_with_credit(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(environmental_settings, "NASA_POWER_ENABLED", True)
    client, _ = _client()
    async with client:
        await service.refresh_climate(
            db_async, config=environmental_settings, client=client, today=TODAY
        )
    response = await async_client.get(
        "/api/v1/environment/public/climate-daily?point=carriacou&days=365"
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["available"] is True
    assert body["is_gms_product"] is False
    assert body["provenance"]["status"] == "external"
    assert body["provenance"]["source"].startswith("NASA POWER")
    assert "NASA" in body["attribution"]
    assert "Langley" in body["attribution"]
    assert [r["date"] for r in body["series"]] == ["2026-12-13", "2026-12-14"]
    assert body["series"][1] == {
        "date": "2026-12-14",
        "precipitation_mm": 12.5,
        "solar_kwh_m2": 4.2,
    }
    assert "s-maxage" in response.headers["cache-control"]
    json.dumps(body)


@pytest.mark.usefixtures("db_async")
async def test_endpoint_validates_point_and_days(
    async_client: httpx.AsyncClient,
) -> None:
    base = "/api/v1/environment/public/climate-daily"
    assert (await async_client.get(f"{base}?point=nowhere")).status_code == 422
    assert (await async_client.get(base)).status_code == 422
    assert (await async_client.get(f"{base}?point=carriacou&days=0")).status_code == 422
    assert (
        await async_client.get(f"{base}?point=carriacou&days=99999")
    ).status_code == 422


def test_parse_drops_non_finite_values() -> None:
    rows = nasa_power.parse_daily(
        _payload(
            {"20261213": float("nan"), "20261214": float("inf"), "20261215": 2.0},
            {"20261213": float("-inf"), "20261214": 4.0, "20261215": 1.0},
        )
    )
    assert rows == [
        {"day": date(2026, 12, 14), "precipitation_mm": None, "solar_kwh_m2": 4.0},
        {"day": date(2026, 12, 15), "precipitation_mm": 2.0, "solar_kwh_m2": 1.0},
    ]


async def test_fetch_daily_stops_reading_an_oversized_body(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(nasa_power, "MAX_BYTES", 1000)
    pulled: list[int] = []

    class Endless(httpx.AsyncByteStream):
        async def __aiter__(self) -> AsyncIterator[bytes]:
            for _ in range(10_000):
                pulled.append(1)
                yield b"x" * 400

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(200, stream=Endless()))
    ) as client:
        with pytest.raises(nasa_power.ProviderError, match="too large"):
            await nasa_power.fetch_daily(
                client, _config(), POINTS[0], start=TODAY, end=TODAY
            )
    assert len(pulled) <= 4
