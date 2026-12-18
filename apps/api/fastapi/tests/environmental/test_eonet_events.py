"""NASA EONET events: parsing, client, idempotent storage, endpoint (no network)."""

import json
from collections.abc import AsyncIterator
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.environmental import eonet_events, service
from src.environmental.config import EnvironmentalConfig, environmental_settings
from src.environmental.models import EonetFetch, NaturalEvent
from src.utils.datetime import utc_now


def _naive(*args: int) -> datetime:
    return datetime(*args, tzinfo=UTC).replace(tzinfo=None)


PAGE = "https://eonet.gsfc.nasa.gov/api/v3/events/"


def _event(
    event_id: str = "EONET_1",
    *,
    category: str = "volcanoes",
    lon: object = -62.0,
    lat: object = 12.3,
    date: object = "2026-12-15T03:00:00Z",
    closed: object = None,
    magnitude: object = None,
    link: object = None,
    geometry: object = None,
) -> dict:
    return {
        "id": event_id,
        "title": "Kick 'em Jenny",
        "description": None,
        "link": link if link is not None else f"{PAGE}{event_id}",
        "closed": closed,
        "categories": [{"id": category, "title": category.title()}],
        "sources": [{"id": "SIVolcano", "url": "https://evil.example/x"}],
        "geometry": geometry
        if geometry is not None
        else [
            {
                "magnitudeValue": magnitude,
                "magnitudeUnit": "kts" if magnitude else None,
                "date": date,
                "type": "Point",
                "coordinates": [lon, lat],
            }
        ],
    }


def _payload(*events: object) -> dict:
    return {"title": "EONET Events", "events": list(events)}


GOOD = _payload(
    _event("EONET_1"),
    _event(
        "EONET_2",
        category="severeStorms",
        date="2026-12-16T09:30:00Z",
        lon=-60.0,
        lat=14.0,
        magnitude=65,
    ),
)


def _config(**extra: object) -> EnvironmentalConfig:
    return EnvironmentalConfig(_env_file=None, EONET_ENABLED=True, **extra)


def _client(payload: dict = GOOD) -> tuple[httpx.AsyncClient, list[httpx.Request]]:
    seen: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json=payload)

    return httpx.AsyncClient(transport=httpx.MockTransport(respond)), seen


def test_parse_orders_newest_first_and_adds_distance() -> None:
    rows = eonet_events.parse_events(GOOD, _config())
    assert [r["event_id"] for r in rows] == ["EONET_2", "EONET_1"]
    assert rows[1]["event_date"] == _naive(2026, 12, 15, 3, 0)
    assert rows[1]["category_id"] == "volcanoes"
    assert rows[1]["closed_at"] is None
    assert 20 < rows[1]["distance_km"] < 60
    assert rows[0]["magnitude_value"] == 65
    assert rows[0]["magnitude_unit"] == "kts"
    assert rows[1]["source_id"] == "SIVolcano"


def test_parse_uses_the_newest_point_and_skips_polygons() -> None:
    track = [
        {"date": "2026-12-14T00:00:00Z", "type": "Point", "coordinates": [-61.0, 13.0]},
        {"date": "2026-12-16T00:00:00Z", "type": "Point", "coordinates": [-60.5, 13.5]},
        {"date": "2026-12-17T00:00:00Z", "type": "Polygon", "coordinates": [[[0, 0]]]},
    ]
    row = eonet_events.parse_events(_payload(_event(geometry=track)), _config())[0]
    assert row["latitude"] == 13.5
    assert row["event_date"] == _naive(2026, 12, 16)
    only_polygon = [{"date": "2026-12-17T00:00:00Z", "type": "Polygon"}]
    assert (
        eonet_events.parse_events(_payload(_event(geometry=only_polygon)), _config())
        == []
    )


def test_parse_reads_closed_date() -> None:
    row = eonet_events.parse_events(
        _payload(_event(closed="2026-12-16T12:00:00Z")), _config()
    )[0]
    assert row["closed_at"] == _naive(2026, 12, 16, 12, 0)


def test_parse_skips_bad_events_but_keeps_good_ones() -> None:
    long_title = _event("E_LONG")
    long_title["title"] = "x" * 900
    payload = _payload(
        _event("E1", lat=float("nan")),
        _event("E2", lon=float("inf")),
        _event("E3", date="not a date"),
        _event("E4", date=None),
        _event("E5", lon=-20.0, lat=40.0),  # far outside the radius
        _event("E6", lat=True),
        _event("x" * 41),
        {"id": "E8"},
        "junk",
        {**_event("E9"), "categories": []},
        _event("E10", magnitude=float("nan")),
        long_title,
    )
    rows = eonet_events.parse_events(payload, _config())
    assert sorted(r["event_id"] for r in rows) == ["E10", "E_LONG"]
    assert next(r for r in rows if r["event_id"] == "E10")["magnitude_value"] is None
    assert len(next(r for r in rows if r["event_id"] == "E_LONG")["title"]) == 300


@pytest.mark.parametrize("payload", [{}, [], {"events": {}}, "x", None])
def test_parse_rejects_malformed_payload(payload: object) -> None:
    with pytest.raises(eonet_events.ProviderError):
        eonet_events.parse_events(payload, _config())


def test_bbox_covers_the_radius_around_grenada() -> None:
    west, north, east, south = (float(v) for v in eonet_events.bbox(1000).split(","))
    assert west < -61.7 < east
    assert south < 12.1 < north
    assert 8 < north - 12.1 < 10


def test_config_is_off_by_default_with_nasa_url() -> None:
    config = EnvironmentalConfig(_env_file=None)
    assert config.EONET_ENABLED is False
    assert config.EONET_BASE_URL.startswith("https://eonet.gsfc.nasa.gov/")
    assert config.EONET_RADIUS_KM == 1000


def test_client_ignores_environment_and_never_redirects() -> None:
    client = eonet_events.make_client(_config())
    assert client.follow_redirects is False
    t = client.timeout
    assert None not in (t.connect, t.read, t.write, t.pool)


async def test_fetch_sends_window_and_box() -> None:
    client, seen = _client()
    async with client:
        rows = await eonet_events.fetch_events(client, _config())
    assert len(rows) == 2
    assert str(seen[0].url).startswith("https://eonet.gsfc.nasa.gov/api/v3/events?")
    params = dict(seen[0].url.params)
    assert params["status"] == "all"
    assert params["days"] == "30"
    assert params["bbox"] == eonet_events.bbox(1000)


@pytest.mark.parametrize("status", [301, 429, 500, 404])
async def test_fetch_http_error_or_redirect_raises(status: int) -> None:
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(status))
    ) as client:
        with pytest.raises(eonet_events.ProviderError):
            await eonet_events.fetch_events(client, _config())


async def test_fetch_timeout_and_bad_json_raise() -> None:
    def timeout(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(timeout)) as client:
        with pytest.raises(eonet_events.ProviderError):
            await eonet_events.fetch_events(client, _config())
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(200, text="<html>"))
    ) as client:
        with pytest.raises(eonet_events.ProviderError):
            await eonet_events.fetch_events(client, _config())


async def test_fetch_stops_reading_an_oversized_body(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(eonet_events, "MAX_BYTES", 1000)
    pulled: list[int] = []

    class Endless(httpx.AsyncByteStream):
        async def __aiter__(self) -> AsyncIterator[bytes]:
            for _ in range(10_000):
                pulled.append(1)
                yield b"x" * 400

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(200, stream=Endless()))
    ) as client:
        with pytest.raises(eonet_events.ProviderError, match="too large"):
            await eonet_events.fetch_events(client, _config())
    assert len(pulled) <= 4


async def test_refresh_is_noop_when_disabled(db_async: AsyncSession) -> None:
    config = EnvironmentalConfig(_env_file=None)
    assert await service.refresh_natural_events(db_async, config=config) == 0


async def test_refresh_is_idempotent_and_overwrites_revisions(
    db_async: AsyncSession,
) -> None:
    config = _config()
    client, seen = _client()
    async with client:
        assert (
            await service.refresh_natural_events(db_async, config=config, client=client)
            == 2
        )
    assert len(seen) == 1

    revised = _payload(_event("EONET_1", closed="2026-12-16T12:00:00Z"))
    client, _ = _client(revised)
    async with client:
        await service.refresh_natural_events(db_async, config=config, client=client)
    total = await db_async.execute(select(func.count()).select_from(NaturalEvent))
    assert total.scalar_one() == 2
    row = await db_async.get(NaturalEvent, "EONET_1")
    assert row is not None
    await db_async.refresh(row)
    assert row.closed_at == _naive(2026, 12, 16, 12, 0)


async def test_failed_fetch_leaves_previous_rows(db_async: AsyncSession) -> None:
    config = _config()
    client, _ = _client()
    async with client:
        await service.refresh_natural_events(db_async, config=config, client=client)
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(503))
    ) as bad:
        with pytest.raises(eonet_events.ProviderError):
            await service.refresh_natural_events(db_async, config=config, client=bad)
    total = await db_async.execute(select(func.count()).select_from(NaturalEvent))
    assert total.scalar_one() == 2


@pytest.mark.usefixtures("db_async")
async def test_endpoint_unavailable_when_disabled(
    async_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(environmental_settings, "EONET_ENABLED", False)
    response = await async_client.get("/api/v1/environment/public/natural-events")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["available"] is False
    assert body["events"] == []
    assert body["is_gms_product"] is False
    assert "NASA" in body["attribution"]


async def test_endpoint_serves_stored_events_with_credit(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(environmental_settings, "EONET_ENABLED", True)
    client, _ = _client()
    async with client:
        await service.refresh_natural_events(
            db_async, config=environmental_settings, client=client
        )
    response = await async_client.get(
        "/api/v1/environment/public/natural-events?days=365&limit=10"
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["available"] is True
    assert body["is_gms_product"] is False
    assert body["provenance"]["status"] == "external"
    assert body["provenance"]["source"].startswith("NASA")
    assert "official warnings" in body["attribution"]
    assert [e["id"] for e in body["events"]] == ["EONET_2", "EONET_1"]
    assert body["events"][0]["category"] == "severeStorms"
    assert body["events"][0]["time"].startswith("2026-12-16T09:30")
    assert body["events"][0]["url"] == f"{PAGE}EONET_2"
    assert body["radius_km"] == 1000
    assert "s-maxage" in response.headers["cache-control"]
    json.dumps(body)
    volcanoes = await async_client.get(
        "/api/v1/environment/public/natural-events?days=365&category=volcanoes"
    )
    assert [e["id"] for e in volcanoes.json()["events"]] == ["EONET_1"]


@pytest.mark.usefixtures("db_async")
async def test_endpoint_validates_query(async_client: httpx.AsyncClient) -> None:
    base = "/api/v1/environment/public/natural-events"
    assert (await async_client.get(f"{base}?days=0")).status_code == 422
    assert (await async_client.get(f"{base}?days=99999")).status_code == 422
    assert (await async_client.get(f"{base}?limit=0")).status_code == 422
    assert (await async_client.get(f"{base}?limit=5000")).status_code == 422
    assert (await async_client.get(f"{base}?category=a%20b")).status_code == 422
    assert (await async_client.get(f"{base}?category={'a' * 41}")).status_code == 422


async def _refresh(db: AsyncSession, payload: dict) -> None:
    client, _ = _client(payload)
    async with client:
        await service.refresh_natural_events(db, config=_config(), client=client)


async def _list(db: AsyncSession, now: datetime):
    return await service.get_natural_events(
        db, days=30, category=None, limit=50, config=_config(), now=now
    )


async def test_quiet_window_with_a_fresh_fetch_is_available_and_empty(
    db_async: AsyncSession,
) -> None:
    await _refresh(db_async, _payload())
    result = await _list(db_async, datetime.now(UTC))
    assert result.available is True
    assert result.events == []
    assert result.stale is False


async def test_no_fetch_ever_is_unavailable(db_async: AsyncSession) -> None:
    result = await _list(db_async, datetime.now(UTC))
    assert result.available is False
    assert result.events == []


async def test_old_fetch_is_available_but_stale(db_async: AsyncSession) -> None:
    await _refresh(db_async, GOOD)
    result = await _list(db_async, datetime.now(UTC) + timedelta(hours=9))
    assert result.available is True
    assert result.stale is True


async def test_fetch_failure_does_not_refresh_the_fetch_time(
    db_async: AsyncSession,
) -> None:
    await _refresh(db_async, _payload())
    before = await db_async.get(EonetFetch, "nasa_eonet")
    assert before is not None
    first = before.fetched_at
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(503))
    ) as bad:
        with pytest.raises(eonet_events.ProviderError):
            await service.refresh_natural_events(db_async, config=_config(), client=bad)
    await db_async.refresh(before)
    assert before.fetched_at == first
    assert first <= utc_now()


def test_only_eonet_urls_are_kept() -> None:
    good = f"{PAGE}EONET_1"
    assert eonet_events.safe_url(good) == good
    for bad in (
        "http://eonet.gsfc.nasa.gov/x",
        "https://eonet.gsfc.nasa.gov.evil.example/x",
        "https://evil.example/https://eonet.gsfc.nasa.gov/",
        "javascript:alert(1)",
        None,
        5,
    ):
        assert eonet_events.safe_url(bad) is None
    row = eonet_events.parse_events(
        _payload(_event("E1", link="https://evil.example/x")), _config()
    )[0]
    assert row["url"] is None


async def test_stored_foreign_url_is_not_returned(db_async: AsyncSession) -> None:
    await _refresh(db_async, GOOD)
    row = await db_async.get(NaturalEvent, "EONET_1")
    assert row is not None
    row.url = "https://evil.example/x"
    await db_async.commit()
    result = await _list(db_async, datetime.now(UTC) + timedelta(days=1))
    assert all(
        e.url is None or e.url.startswith("https://eonet.gsfc.nasa.gov/")
        for e in result.events
    )
    assert any(e.id == "EONET_1" and e.url is None for e in result.events)


@pytest.mark.parametrize(
    "date", ["0001-01-01T00:00:00+01:00", "9999-12-31T23:00:00-05:00"]
)
def test_out_of_range_dates_skip_only_that_event(date: str) -> None:
    rows = eonet_events.parse_events(
        _payload(_event("E1", date=date), _event("E2")), _config()
    )
    assert [r["event_id"] for r in rows] == ["E2"]
    assert eonet_events._when(date) is None
    assert (
        eonet_events.parse_events(_payload(_event("E3", closed=date)), _config())[0][
            "closed_at"
        ]
        is None
    )


def test_huge_numbers_are_invalid_not_fatal() -> None:
    assert eonet_events._number(10**400) is None
    rows = eonet_events.parse_events(
        _payload(_event("E1", lat=10**400), _event("E2", magnitude=10**400)),
        _config(),
    )
    assert [r["event_id"] for r in rows] == ["E2"]
    assert rows[0]["magnitude_value"] is None


async def test_deeply_nested_json_is_a_provider_error() -> None:
    body = "[" * 200_000
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(200, text=body))
    ) as client:
        with pytest.raises(eonet_events.ProviderError):
            await eonet_events.fetch_events(client, _config())


async def test_duplicate_event_ids_are_stored_once(db_async: AsyncSession) -> None:
    older = _event("EONET_D", date="2026-12-10T00:00:00Z")
    newer = _event("EONET_D", date="2026-12-12T00:00:00Z")
    rows = eonet_events.parse_events(_payload(older, newer), _config())
    assert len(rows) == 1
    assert rows[0]["event_date"] == _naive(2026, 12, 12)
    await _refresh(db_async, _payload(older, newer))
    row = await db_async.get(NaturalEvent, "EONET_D")
    assert row is not None


@pytest.mark.parametrize(
    "bad",
    [
        "https://evil.example/api/v3/events",
        "http://eonet.gsfc.nasa.gov/api/v3/events",
        "https://eonet.gsfc.nasa.gov.evil.example/api/v3/events",
    ],
)
def test_config_refuses_a_base_url_off_the_eonet_host(bad: str) -> None:
    with pytest.raises(ValueError, match="EONET_BASE_URL"):
        EnvironmentalConfig(_env_file=None, EONET_BASE_URL=bad)


async def test_fetch_refuses_a_base_url_off_the_eonet_host() -> None:
    config = EnvironmentalConfig.model_construct(
        EONET_BASE_URL="https://evil.example/events",
        EONET_RADIUS_KM=1000.0,
        EONET_LOOKBACK_DAYS=30,
    )
    client, seen = _client()
    async with client:
        with pytest.raises(eonet_events.ProviderError, match="EONET host"):
            await eonet_events.fetch_events(client, config)
    assert seen == []


@pytest.mark.parametrize("bad", ["EONET\x00_1", "EONET_\ud800"])
def test_event_id_with_nul_or_lone_surrogate_is_dropped(bad: str) -> None:
    rows = eonet_events.parse_events(
        _payload(_event(bad), _event("EONET_OK")), _config()
    )
    assert [r["event_id"] for r in rows] == ["EONET_OK"]


@pytest.mark.parametrize("bad", ["Kick\x00 em", "Kick \ud800 em"])
def test_title_with_nul_or_lone_surrogate_drops_the_event(bad: str) -> None:
    event = _event("EONET_T")
    event["title"] = bad
    assert eonet_events.parse_events(_payload(event), _config()) == []


@pytest.mark.parametrize("bad", [f"{PAGE}a\x00b", f"{PAGE}a\ud800b"])
def test_url_with_nul_or_lone_surrogate_is_dropped(bad: str) -> None:
    rows = eonet_events.parse_events(_payload(_event("EONET_U", link=bad)), _config())
    assert rows[0]["url"] is None


def test_category_text_with_nul_is_cleaned_or_event_dropped() -> None:
    event = _event("EONET_C")
    event["categories"] = [{"id": "vol\x00canoes", "title": "V\ud800"}]
    assert eonet_events.parse_events(_payload(event), _config()) == []
