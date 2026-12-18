"""USGS earthquakes: parsing, client, idempotent storage, endpoint (no network)."""

import json
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.environmental import service, usgs_quakes
from src.environmental.config import EnvironmentalConfig, environmental_settings
from src.environmental.models import Earthquake, QuakeFetch
from src.utils.datetime import utc_now

NOW = datetime(2026, 12, 17, 12, 0, tzinfo=UTC)
T1 = int(datetime(2026, 12, 15, 3, 0, tzinfo=UTC).timestamp() * 1000)
T2 = int(datetime(2026, 12, 16, 9, 30, tzinfo=UTC).timestamp() * 1000)


def _feature(
    event_id: str = "us7000aaaa",
    *,
    mag: object = 4.6,
    lon: object = -61.9,
    lat: object = 12.3,
    time: object = T1,
    depth: object = 35.2,
    kind: str = "earthquake",
) -> dict:
    return {
        "type": "Feature",
        "id": event_id,
        "properties": {
            "mag": mag,
            "magType": "mb",
            "place": "40 km N of Saint George's, Grenada",
            "time": time,
            "url": f"https://earthquake.usgs.gov/earthquakes/eventpage/{event_id}",
            "tsunami": 0,
            "type": kind,
        },
        "geometry": {"type": "Point", "coordinates": [lon, lat, depth]},
    }


def _payload(*features: dict) -> dict:
    return {"type": "FeatureCollection", "features": list(features)}


GOOD = _payload(
    _feature("us7000aaaa", time=T1),
    _feature("us7000bbbb", mag=5.1, time=T2),
)


def _config(**extra: object) -> EnvironmentalConfig:
    return EnvironmentalConfig(_env_file=None, USGS_QUAKES_ENABLED=True, **extra)


def _client() -> tuple[httpx.AsyncClient, list[httpx.Request]]:
    seen: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json=GOOD)

    return httpx.AsyncClient(transport=httpx.MockTransport(respond)), seen


def test_parse_orders_newest_first_and_adds_distance() -> None:
    rows = usgs_quakes.parse_events(GOOD, _config())
    assert [r["event_id"] for r in rows] == ["us7000bbbb", "us7000aaaa"]
    assert rows[1]["occurred_at"] == datetime(2026, 12, 15, 3, 0, tzinfo=UTC).replace(
        tzinfo=None
    )
    assert rows[1]["magnitude"] == 4.6
    assert 20 < rows[1]["distance_km"] < 60
    assert rows[1]["depth_km"] == 35.2
    assert rows[1]["tsunami"] is False


def test_parse_skips_bad_features_but_keeps_good_ones() -> None:
    payload = _payload(
        _feature("us1", mag=float("nan")),
        _feature("us2", lon=float("inf")),
        _feature("us3", time=None),
        _feature("us4", mag=3.2),  # below the configured minimum
        _feature("us5", lon=-40.0, lat=35.0),  # far outside the radius
        _feature("us6", kind="quarry blast"),
        _feature("us7", mag=True),
        {"id": "us8"},
        "junk",
        _feature("us9", depth=float("nan")),
    )
    rows = usgs_quakes.parse_events(payload, _config())
    assert [r["event_id"] for r in rows] == ["us9"]
    assert rows[0]["depth_km"] is None


@pytest.mark.parametrize("payload", [{}, [], {"features": {}}, "x", None])
def test_parse_rejects_malformed_payload(payload: object) -> None:
    with pytest.raises(usgs_quakes.ProviderError):
        usgs_quakes.parse_events(payload, _config())


def test_distance_is_zero_at_the_centre_and_large_far_away() -> None:
    assert usgs_quakes.distance_km(12.1, -61.7) == pytest.approx(0.0, abs=0.01)
    assert usgs_quakes.distance_km(12.1, -66.7) > 500


def test_config_is_off_by_default_with_usgs_url() -> None:
    config = EnvironmentalConfig(_env_file=None)
    assert config.USGS_QUAKES_ENABLED is False
    assert config.USGS_QUAKES_BASE_URL.startswith("https://earthquake.usgs.gov/")
    assert config.USGS_QUAKES_RADIUS_KM == 500
    assert config.USGS_QUAKES_MIN_MAGNITUDE == 4.0


def test_client_ignores_environment_and_never_redirects() -> None:
    client = usgs_quakes.make_client(_config())
    assert client.follow_redirects is False
    t = client.timeout
    assert None not in (t.connect, t.read, t.write, t.pool)


async def test_fetch_sends_grenada_radius_and_magnitude() -> None:
    client, seen = _client()
    async with client:
        rows = await usgs_quakes.fetch_events(client, _config(), start=NOW)
    assert len(rows) == 2
    params = dict(seen[0].url.params)
    assert params["format"] == "geojson"
    assert params["latitude"] == "12.1"
    assert params["longitude"] == "-61.7"
    assert params["maxradiuskm"] == "500.0"
    assert params["minmagnitude"] == "4.0"
    assert params["starttime"] == "2026-12-17T12:00:00"


@pytest.mark.parametrize("status", [429, 500, 404])
async def test_fetch_http_error_raises(status: int) -> None:
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(status))
    ) as client:
        with pytest.raises(usgs_quakes.ProviderError):
            await usgs_quakes.fetch_events(client, _config(), start=NOW)


async def test_fetch_timeout_and_bad_json_raise() -> None:
    def timeout(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(timeout)) as client:
        with pytest.raises(usgs_quakes.ProviderError):
            await usgs_quakes.fetch_events(client, _config(), start=NOW)
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(200, text="<html>"))
    ) as client:
        with pytest.raises(usgs_quakes.ProviderError):
            await usgs_quakes.fetch_events(client, _config(), start=NOW)


async def test_fetch_stops_reading_an_oversized_body(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(usgs_quakes, "MAX_BYTES", 1000)
    pulled: list[int] = []

    class Endless(httpx.AsyncByteStream):
        async def __aiter__(self) -> AsyncIterator[bytes]:
            for _ in range(10_000):
                pulled.append(1)
                yield b"x" * 400

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(200, stream=Endless()))
    ) as client:
        with pytest.raises(usgs_quakes.ProviderError, match="too large"):
            await usgs_quakes.fetch_events(client, _config(), start=NOW)
    assert len(pulled) <= 4


async def test_refresh_is_noop_when_disabled(db_async: AsyncSession) -> None:
    config = EnvironmentalConfig(_env_file=None)
    assert await service.refresh_earthquakes(db_async, config=config, now=NOW) == 0


async def test_refresh_is_idempotent_and_overwrites_revisions(
    db_async: AsyncSession,
) -> None:
    config = _config()
    client, seen = _client()
    async with client:
        assert (
            await service.refresh_earthquakes(
                db_async, config=config, client=client, now=NOW
            )
            == 2
        )
    assert len(seen) == 1

    revised = _payload(_feature("us7000aaaa", mag=4.4, time=T1))
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(200, json=revised))
    ) as client:
        await service.refresh_earthquakes(
            db_async, config=config, client=client, now=NOW
        )
    total = await db_async.execute(select(func.count()).select_from(Earthquake))
    assert total.scalar_one() == 2
    row = await db_async.get(Earthquake, "us7000aaaa")
    assert row is not None
    assert row.magnitude == 4.4


async def test_failed_fetch_leaves_previous_rows(db_async: AsyncSession) -> None:
    config = _config()
    client, _ = _client()
    async with client:
        await service.refresh_earthquakes(
            db_async, config=config, client=client, now=NOW
        )
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(503))
    ) as bad:
        with pytest.raises(usgs_quakes.ProviderError):
            await service.refresh_earthquakes(
                db_async, config=config, client=bad, now=NOW
            )
    total = await db_async.execute(select(func.count()).select_from(Earthquake))
    assert total.scalar_one() == 2


@pytest.mark.usefixtures("db_async")
async def test_endpoint_unavailable_when_disabled(
    async_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(environmental_settings, "USGS_QUAKES_ENABLED", False)
    response = await async_client.get("/api/v1/environment/public/earthquakes")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["available"] is False
    assert body["events"] == []
    assert body["is_gms_product"] is False
    assert "USGS" in body["attribution"]


async def test_endpoint_serves_stored_events_with_credit(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(environmental_settings, "USGS_QUAKES_ENABLED", True)
    client, _ = _client()
    async with client:
        await service.refresh_earthquakes(
            db_async, config=environmental_settings, client=client, now=NOW
        )
    response = await async_client.get(
        "/api/v1/environment/public/earthquakes?days=365&limit=10"
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["available"] is True
    assert body["is_gms_product"] is False
    assert body["provenance"]["status"] == "external"
    assert body["provenance"]["source"].startswith("USGS")
    assert "official warnings" in body["attribution"]
    assert [e["id"] for e in body["events"]] == ["us7000bbbb", "us7000aaaa"]
    assert body["events"][0]["magnitude"] == 5.1
    assert body["events"][0]["time"].startswith("2026-12-16T09:30")
    assert body["radius_km"] == 500
    assert "s-maxage" in response.headers["cache-control"]
    json.dumps(body)
    # A higher floor filters, and the minimum never drops below the stored 4.0.
    strong = await async_client.get(
        "/api/v1/environment/public/earthquakes?days=365&min_magnitude=5"
    )
    assert [e["id"] for e in strong.json()["events"]] == ["us7000bbbb"]
    low = await async_client.get(
        "/api/v1/environment/public/earthquakes?days=365&min_magnitude=0"
    )
    assert low.json()["min_magnitude"] == 4.0


@pytest.mark.usefixtures("db_async")
async def test_endpoint_validates_query(async_client: httpx.AsyncClient) -> None:
    base = "/api/v1/environment/public/earthquakes"
    assert (await async_client.get(f"{base}?days=0")).status_code == 422
    assert (await async_client.get(f"{base}?days=99999")).status_code == 422
    assert (await async_client.get(f"{base}?limit=0")).status_code == 422
    assert (await async_client.get(f"{base}?limit=5000")).status_code == 422
    assert (await async_client.get(f"{base}?min_magnitude=11")).status_code == 422


async def _refresh(db: AsyncSession, payload: dict, now: datetime) -> None:
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(200, json=payload))
    ) as client:
        await service.refresh_earthquakes(db, config=_config(), client=client, now=now)


async def _list(db: AsyncSession, now: datetime):
    return await service.get_earthquakes(
        db, days=30, min_magnitude=4.0, limit=50, config=_config(), now=now
    )


async def test_quiet_window_with_a_fresh_fetch_is_available_and_empty(
    db_async: AsyncSession,
) -> None:
    await _refresh(db_async, _payload(), utc_now().replace(tzinfo=UTC))
    result = await _list(db_async, datetime.now(UTC))
    assert result.available is True
    assert result.events == []
    assert result.stale is False


async def test_no_fetch_ever_is_unavailable(db_async: AsyncSession) -> None:
    result = await _list(db_async, datetime.now(UTC))
    assert result.available is False
    assert result.events == []


async def test_old_fetch_is_available_but_stale(db_async: AsyncSession) -> None:
    now = datetime.now(UTC)
    await _refresh(db_async, GOOD, now - timedelta(hours=5))
    # The fetch time is the wall clock at refresh, so age it by moving "now" on.
    result = await _list(db_async, now + timedelta(hours=5))
    assert result.available is True
    assert result.stale is True


async def test_fetch_failure_does_not_refresh_the_fetch_time(
    db_async: AsyncSession,
) -> None:
    await _refresh(db_async, _payload(), datetime.now(UTC))
    before = await db_async.get(QuakeFetch, "usgs_quakes")
    assert before is not None
    first = before.fetched_at
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(503))
    ) as bad:
        with pytest.raises(usgs_quakes.ProviderError):
            await service.refresh_earthquakes(db_async, config=_config(), client=bad)
    await db_async.refresh(before)
    assert before.fetched_at == first


def test_only_usgs_urls_are_kept() -> None:
    good = "https://earthquake.usgs.gov/earthquakes/eventpage/us1"
    assert usgs_quakes.safe_url(good) == good
    for bad in (
        "http://earthquake.usgs.gov/x",
        "https://earthquake.usgs.gov.evil.example/x",
        "https://evil.example/https://earthquake.usgs.gov/",
        "javascript:alert(1)",
        None,
        5,
    ):
        assert usgs_quakes.safe_url(bad) is None
    feature = _feature("us9")
    feature["properties"]["url"] = "https://evil.example/x"
    rows = usgs_quakes.parse_events(_payload(feature), _config())
    assert rows[0]["url"] is None


async def test_stored_foreign_url_is_not_returned(db_async: AsyncSession) -> None:
    await _refresh(db_async, GOOD, datetime.now(UTC))
    row = await db_async.get(Earthquake, "us7000aaaa")
    assert row is not None
    row.url = "https://evil.example/x"
    await db_async.commit()
    result = await _list(db_async, datetime.now(UTC) + timedelta(days=1))
    assert all(
        e.url is None or e.url.startswith("https://earthquake.usgs.gov/")
        for e in result.events
    )
    assert any(e.id == "us7000aaaa" and e.url is None for e in result.events)


def test_huge_integer_number_is_not_an_overflow() -> None:
    payload = _payload(_feature("us1", mag=10**400), _feature("us2"))
    rows = usgs_quakes.parse_events(payload, _config())
    assert [r["event_id"] for r in rows] == ["us2"]


@pytest.mark.parametrize("body", ["[" * 200_000, "1" * 5000], ids=["deep", "digits"])
async def test_hostile_json_raises_provider_error(body: str) -> None:
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(200, text=body))
    ) as client:
        with pytest.raises(usgs_quakes.ProviderError):
            await usgs_quakes.fetch_events(client, _config(), start=NOW)


def test_place_with_nul_or_lone_surrogate_is_dropped() -> None:
    nul = _feature("us1")
    nul["properties"]["place"] = "near\x00here"
    sur = _feature("us2")
    sur["properties"]["place"] = "near \ud800 here"
    rows = usgs_quakes.parse_events(_payload(nul, sur), _config())
    assert [r["place"] for r in rows] == [None, None]


def test_repeated_event_id_keeps_the_last_occurrence() -> None:
    rows = usgs_quakes.parse_events(
        _payload(
            _feature("us7000aaaa", mag=4.2, time=T1),
            _feature("us7000bbbb", time=T2),
            _feature("us7000aaaa", mag=4.9, time=T1),
        ),
        _config(),
    )
    assert sorted(r["event_id"] for r in rows) == ["us7000aaaa", "us7000bbbb"]
    assert next(r for r in rows if r["event_id"] == "us7000aaaa")["magnitude"] == 4.9


def test_event_id_with_nul_or_lone_surrogate_is_skipped() -> None:
    rows = usgs_quakes.parse_events(
        _payload(_feature("us\x001"), _feature("us\ud800"), _feature("us3")),
        _config(),
    )
    assert [r["event_id"] for r in rows] == ["us3"]


def test_url_with_nul_or_lone_surrogate_is_dropped() -> None:
    base = "https://earthquake.usgs.gov/earthquakes/eventpage/"
    assert usgs_quakes.safe_url(base + "a\x00b") is None
    assert usgs_quakes.safe_url(base + "a\ud800b") is None
    feature = _feature("us9")
    feature["properties"]["url"] = base + "x\x00"
    rows = usgs_quakes.parse_events(_payload(feature), _config())
    assert rows[0]["url"] is None
