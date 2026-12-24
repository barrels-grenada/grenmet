"""Open-Meteo reference forecast: client, storage and the verification read (#2426)."""

import math
from collections.abc import AsyncIterator
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.forecast_verification import open_meteo, service
from src.forecast_verification.config import ReferenceConfig, reference_settings
from src.forecast_verification.models import ReferenceFetch, ReferenceForecast
from tests.forecast_verification.test_service_and_route import (
    TODAY,
    URL,
    Sources,
    _forecast,
    _obs,
    _org,
    sources,  # noqa: F401  (fixture)
    today,  # noqa: F401  (fixture)
)
from tests.organisations.support import headers_for

pytestmark = pytest.mark.asyncio

ISSUED = date(2026, 12, 16)
ISSUED_AT = datetime(2026, 12, 14, 22, 0, tzinfo=UTC).replace(tzinfo=None)


def _payload(**extra: list) -> dict:
    daily = {
        "time": ["2026-12-16", "2026-12-17", "2026-12-18"],
        "temperature_2m_max": [30.1, 30.46, 29.0],
        "temperature_2m_min": [24.0, 24.2, None],
        "precipitation_sum": [0.0, 3.04, 1.0],
    }
    daily.update(extra)
    return {"daily": daily}


def _config(**extra: object) -> ReferenceConfig:
    return ReferenceConfig(_env_file=None, OPEN_METEO_ENABLED=True, **extra)


def _client(
    payload: object | None = None,
) -> tuple[httpx.AsyncClient, list[httpx.Request]]:
    seen: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json=_payload() if payload is None else payload)

    return httpx.AsyncClient(transport=httpx.MockTransport(respond)), seen


async def test_the_base_url_must_be_https() -> None:
    with pytest.raises(ValueError, match="https"):
        ReferenceConfig(_env_file=None, OPEN_METEO_BASE_URL="http://example.test/x")


async def test_a_huge_number_is_a_provider_error_not_an_overflow() -> None:
    with pytest.raises(open_meteo.ProviderError):
        open_meteo.parse_daily(_payload(temperature_2m_max=[10**400, 1.0, 1.0]))


async def test_deeply_nested_json_is_a_provider_error() -> None:
    nested = "[" * 100_000 + "]" * 100_000
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(200, text=nested))
    ) as client:
        with pytest.raises(open_meteo.ProviderError):
            await open_meteo.fetch_daily(client, _config())


async def test_it_is_off_by_default_and_points_at_the_fixed_host() -> None:
    config = ReferenceConfig(_env_file=None)
    assert config.OPEN_METEO_ENABLED is False
    assert config.OPEN_METEO_BASE_URL == "https://api.open-meteo.com/v1/forecast"


async def test_parse_rounds_and_drops_unusable_values() -> None:
    rows = open_meteo.parse_daily(
        _payload(
            temperature_2m_max=[math.nan, 30.46, 999],
            temperature_2m_min=[None, math.inf, True],
            precipitation_sum=[None, 3.04, -1],
        )
    )
    # The first and last days have nothing usable; the middle keeps what is finite.
    assert [r["day"] for r in rows] == [date(2026, 12, 17)]
    assert rows[0]["max_c"] == Decimal("30.5")
    assert rows[0]["min_c"] is None
    assert rows[0]["precipitation_mm"] == Decimal("3.0")


@pytest.mark.parametrize(
    "payload",
    [
        {},
        {"daily": None},
        {"daily": {"time": "x"}},
        _payload(temperature_2m_max=[1.0]),  # length differs
        _payload(time=["not-a-date", "2026-12-17", "2026-12-18"]),
    ],
)
async def test_parse_rejects_a_bad_shape(payload: object) -> None:
    with pytest.raises(open_meteo.ProviderError):
        open_meteo.parse_daily(payload)


async def test_client_never_redirects_and_has_every_timeout() -> None:
    client = open_meteo.make_client(_config())
    assert client.follow_redirects is False
    t = client.timeout
    assert None not in (t.connect, t.read, t.write, t.pool)


async def test_fetch_asks_for_the_mbia_point_in_grenada_time() -> None:
    client, seen = _client()
    async with client:
        rows = await open_meteo.fetch_daily(client, _config())
    assert len(rows) == 3
    params = dict(seen[0].url.params)
    assert params["latitude"] == "12.0042"
    assert params["longitude"] == "-61.7862"
    assert params["timezone"] == "America/Grenada"
    assert params["forecast_days"] == "3"
    assert seen[0].url.host == "api.open-meteo.com"


@pytest.mark.parametrize("status", [301, 429, 500])
async def test_fetch_http_error_and_redirect_raise(status: int) -> None:
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(status))
    ) as client:
        with pytest.raises(open_meteo.ProviderError):
            await open_meteo.fetch_daily(client, _config())


async def test_fetch_timeout_and_bad_json_raise() -> None:
    def timeout(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(timeout)) as client:
        with pytest.raises(open_meteo.ProviderError):
            await open_meteo.fetch_daily(client, _config())
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(200, text="<html>"))
    ) as client:
        with pytest.raises(open_meteo.ProviderError):
            await open_meteo.fetch_daily(client, _config())


async def test_fetch_stops_reading_an_oversized_body(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(open_meteo, "MAX_BYTES", 1000)
    pulled: list[int] = []

    class Endless(httpx.AsyncByteStream):
        async def __aiter__(self) -> AsyncIterator[bytes]:
            for _ in range(10_000):
                pulled.append(1)
                yield b"x" * 400

    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(200, stream=Endless()))
    ) as client:
        with pytest.raises(open_meteo.ProviderError, match="too large"):
            await open_meteo.fetch_daily(client, _config())
    assert len(pulled) <= 4


async def _stored(db: AsyncSession) -> list[ReferenceForecast]:
    rows = (await db.execute(select(ReferenceForecast))).scalars()
    return sorted(rows, key=lambda r: (r.issued_on, r.day))


async def test_refresh_is_a_noop_when_disabled(db_async: AsyncSession) -> None:
    config = ReferenceConfig(_env_file=None)
    assert await service.refresh_reference(db_async, today=ISSUED, config=config) == 0
    assert await _stored(db_async) == []


async def test_refresh_stores_only_days_ahead_and_marks_the_feed(
    db_async: AsyncSession,
) -> None:
    client, _ = _client()
    async with client:
        stored = await service.refresh_reference(
            db_async, today=ISSUED, config=_config(), client=client
        )
    assert stored == 2
    rows = await _stored(db_async)
    assert [(r.day, r.issued_on) for r in rows] == [
        (date(2026, 12, 17), ISSUED),
        (date(2026, 12, 18), ISSUED),
    ]
    assert rows[0].max_c == Decimal("30.5")
    assert rows[1].min_c is None
    fetch = (await db_async.execute(select(ReferenceFetch))).scalar_one()
    assert fetch.feed == "open-meteo"


async def test_a_rerun_overwrites_its_day_and_never_rewrites_an_earlier_issue(
    db_async: AsyncSession,
) -> None:
    first, _ = _client()
    async with first:
        await service.refresh_reference(
            db_async, today=ISSUED, config=_config(), client=first
        )
    revised, _ = _client(_payload(temperature_2m_max=[30.0, 28.0, 29.0]))
    async with revised:
        await service.refresh_reference(
            db_async, today=ISSUED, config=_config(), client=revised
        )
        await service.refresh_reference(
            db_async,
            today=ISSUED + timedelta(days=1),
            config=_config(),
            client=revised,
        )
    rows = await _stored(db_async)
    assert len(rows) == 3  # two for the first issue, one for the next
    issued_first = [r for r in rows if r.issued_on == ISSUED]
    assert [r.max_c for r in issued_first] == [Decimal("28.0"), Decimal("29.0")]


async def test_a_failed_fetch_keeps_the_stored_rows_and_the_fetch_time(
    db_async: AsyncSession,
) -> None:
    ok, _ = _client()
    async with ok:
        await service.refresh_reference(
            db_async, today=ISSUED, config=_config(), client=ok
        )
    before = (await db_async.execute(select(ReferenceFetch))).scalar_one().fetched_at
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(503))
    ) as bad:
        with pytest.raises(open_meteo.ProviderError):
            await service.refresh_reference(
                db_async, today=ISSUED, config=_config(), client=bad
            )
    db_async.expire_all()
    assert len(await _stored(db_async)) == 2
    after = (await db_async.execute(select(ReferenceFetch))).scalar_one().fetched_at
    assert after == before


async def _reference(
    db: AsyncSession,
    day: date,
    issued_on: date,
    max_c: str,
    min_c: str | None,
    source: str = "open-meteo",
) -> None:
    db.add(
        ReferenceForecast(
            source=source,
            station_id=service.MBIA_STATION,
            day=day,
            issued_on=issued_on,
            max_c=Decimal(max_c),
            min_c=None if min_c is None else Decimal(min_c),
            precipitation_mm=Decimal("1.5"),
            fetched_at=ISSUED_AT,
        )
    )


@pytest.mark.usefixtures("today")
async def test_the_read_shows_the_reference_beside_ours_at_the_same_lead(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    sources: Sources,  # noqa: F811
) -> None:
    d1, d2, d3 = (TODAY - timedelta(days=n) for n in (1, 2, 3))
    sources.forecasts = [
        _forecast(d1, "31", "24", True, tonight_min_c=Decimal("24")),
        _forecast(d2, "31", "24", True, tonight_min_c=Decimal("24")),
        _forecast(d3, "31", "24", True, tonight_min_c=Decimal("24")),
    ]
    sources.observed = [_obs(d1, "30", "24", "2"), _obs(d2, "32", "26", "0")]
    await service.score_recent(db_async, today=TODAY)
    # d1: issued the day before (counts). d2: issued two days before (never stands
    # in for the day-before issue). d3: no observation, so no error.
    await _reference(db_async, d1, d1 - timedelta(days=1), "29.4", "23.0")
    await _reference(db_async, d2, d2 - timedelta(days=2), "32.0", "26.0")
    await _reference(db_async, d3, d3 - timedelta(days=1), "31.0", None)
    await db_async.commit()
    org, owner, _ = await _org(db_async)
    response = await async_client.get(URL, headers=headers_for(owner, org.id))
    assert response.status_code == 200, response.text
    body = response.json()
    by_day = {d["day"]: d for d in body["days"]}
    ref = by_day[d1.isoformat()]["reference"]
    assert ref["source"] == "open-meteo"
    assert ref["issued_on"] == (d1 - timedelta(days=1)).isoformat()
    assert ref["max_abs_error_c"] == pytest.approx(0.6)
    assert ref["min_abs_error_c"] == pytest.approx(1.0)
    assert ref["precipitation_mm"] == 1.5
    assert by_day[d2.isoformat()]["reference"] is None
    unobserved = by_day[d3.isoformat()]["reference"]
    assert unobserved["max_c"] == 31.0
    assert unobserved["max_abs_error_c"] is None
    summary = body["summary"]["reference"]
    # Only d1 has an error on both sides.
    assert summary["max_compared_days"] == 1
    assert summary["published_max_mae_c"] == 1.0
    assert summary["reference_max_mae_c"] == pytest.approx(0.6)
    assert summary["published_min_mae_c"] == 0.0
    assert summary["reference_min_mae_c"] == pytest.approx(1.0)
    # One day: bias is the signed error, RMSE its magnitude.
    assert summary["published_max_bias_c"] == pytest.approx(1.0)
    assert summary["reference_max_bias_c"] == pytest.approx(-0.6)
    assert summary["reference_max_rmse_c"] == pytest.approx(0.6)
    assert summary["published_min_bias_c"] == 0.0
    assert summary["reference_min_bias_c"] == pytest.approx(-1.0)


@pytest.mark.usefixtures("today")
async def test_without_a_reference_the_read_is_unchanged(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    sources: Sources,  # noqa: F811
) -> None:
    day = TODAY - timedelta(days=1)
    sources.forecasts = [_forecast(day, "31", "24", True)]
    await service.score_recent(db_async, today=TODAY)
    await db_async.commit()
    org, owner, _ = await _org(db_async)
    body = (await async_client.get(URL, headers=headers_for(owner, org.id))).json()
    assert body["days"][0]["reference"] is None
    assert body["summary"]["reference"] is None


async def test_the_job_is_a_noop_while_the_flag_is_off(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.forecast_verification import jobs

    monkeypatch.setattr(reference_settings, "OPEN_METEO_ENABLED", False)
    assert await jobs.fetch_reference_forecast({}) == 0


@pytest.mark.usefixtures("today")
async def test_bias_and_rmse_keep_the_sign_and_weight_large_misses(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    sources: Sources,  # noqa: F811
) -> None:
    d1, d2 = (TODAY - timedelta(days=n) for n in (1, 2))
    sources.forecasts = [
        _forecast(d1, "32", "24", True),
        _forecast(d2, "30", "24", True),
    ]
    sources.observed = [_obs(d1, "30", "24", "2"), _obs(d2, "31", "24", "0")]
    await service.score_recent(db_async, today=TODAY)
    await _reference(db_async, d1, d1 - timedelta(days=1), "28.0", "24.0")
    await _reference(db_async, d2, d2 - timedelta(days=1), "32.0", "24.0")
    await db_async.commit()
    org, owner, _ = await _org(db_async)
    response = await async_client.get(URL, headers=headers_for(owner, org.id))
    summary = response.json()["summary"]["reference"]
    assert summary["max_compared_days"] == 2
    # Ours: +2, -1. Reference: -2, +1. Opposite signs cancel in bias, not in MAE.
    assert summary["published_max_bias_c"] == pytest.approx(0.5)
    assert summary["reference_max_bias_c"] == pytest.approx(-0.5)
    assert summary["published_max_mae_c"] == pytest.approx(1.5)
    assert summary["published_max_rmse_c"] == pytest.approx(1.581)
    assert summary["reference_max_rmse_c"] == pytest.approx(1.581)


def _ecmwf_config(**extra: object) -> ReferenceConfig:
    return ReferenceConfig(
        _env_file=None, OPEN_METEO_ENABLED=True, ECMWF_ENABLED=True, **extra
    )


async def test_ecmwf_is_off_by_default() -> None:
    assert ReferenceConfig(_env_file=None).ECMWF_ENABLED is False


async def test_the_ecmwf_fetch_asks_for_the_ifs_model_and_nothing_else_changes() -> (
    None
):
    client, seen = _client()
    async with client:
        await open_meteo.fetch_daily(
            client, _ecmwf_config(), model=open_meteo.ECMWF_MODEL
        )
        await open_meteo.fetch_daily(client, _ecmwf_config())
    assert dict(seen[0].url.params)["models"] == "ecmwf_ifs025"
    assert "models" not in dict(seen[1].url.params)
    assert seen[0].url.host == "api.open-meteo.com"
    assert dict(seen[0].url.params)["latitude"] == "12.0042"


@pytest.mark.parametrize(
    "config",
    [
        ReferenceConfig(_env_file=None, OPEN_METEO_ENABLED=True),
        ReferenceConfig(_env_file=None, ECMWF_ENABLED=True),
    ],
)
async def test_refresh_ecmwf_needs_both_flags(
    db_async: AsyncSession, config: ReferenceConfig
) -> None:
    client, seen = _client()
    async with client:
        stored = await service.refresh_ecmwf(
            db_async, today=ISSUED, config=config, client=client
        )
    assert stored == 0
    assert seen == []
    assert await _stored(db_async) == []


async def test_refresh_ecmwf_stores_under_its_own_source_and_feed(
    db_async: AsyncSession,
) -> None:
    client, seen = _client()
    async with client:
        stored = await service.refresh_ecmwf(
            db_async, today=ISSUED, config=_ecmwf_config(), client=client
        )
    assert stored == 2
    assert dict(seen[0].url.params)["models"] == "ecmwf_ifs025"
    rows = await _stored(db_async)
    assert {r.source for r in rows} == {"ecmwf-ifs025"}
    fetch = (await db_async.execute(select(ReferenceFetch))).scalar_one()
    assert fetch.feed == "ecmwf-ifs025"


async def test_a_failed_ecmwf_fetch_raises_and_writes_nothing(
    db_async: AsyncSession,
) -> None:
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(503))
    ) as bad:
        with pytest.raises(open_meteo.ProviderError):
            await service.refresh_ecmwf(
                db_async, today=ISSUED, config=_ecmwf_config(), client=bad
            )
    assert await _stored(db_async) == []
    assert (await db_async.execute(select(ReferenceFetch))).first() is None


async def test_the_ecmwf_job_is_a_noop_while_its_flag_is_off(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.forecast_verification import jobs

    monkeypatch.setattr(reference_settings, "OPEN_METEO_ENABLED", True)
    monkeypatch.setattr(reference_settings, "ECMWF_ENABLED", False)
    assert await jobs.fetch_ecmwf_reference_forecast({}) == 0


@pytest.mark.usefixtures("today")
async def test_the_read_shows_ecmwf_beside_open_meteo_and_ours(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    sources: Sources,  # noqa: F811
) -> None:
    d1, d2 = (TODAY - timedelta(days=n) for n in (1, 2))
    sources.forecasts = [
        _forecast(d1, "31", "24", True, tonight_min_c=Decimal("24")),
        _forecast(d2, "31", "24", True, tonight_min_c=Decimal("24")),
    ]
    sources.observed = [_obs(d1, "30", "24", "2"), _obs(d2, "30", "24", "0")]
    await service.score_recent(db_async, today=TODAY)
    await _reference(db_async, d1, d1 - timedelta(days=1), "29.0", "24.0")
    await _reference(
        db_async, d1, d1 - timedelta(days=1), "30.4", "23.0", "ecmwf-ifs025"
    )
    # An older issue never stands in for the day-before issue.
    await _reference(
        db_async, d2, d2 - timedelta(days=2), "30.0", "24.0", "ecmwf-ifs025"
    )
    await db_async.commit()
    org, owner, _ = await _org(db_async)
    body = (await async_client.get(URL, headers=headers_for(owner, org.id))).json()
    by_day = {d["day"]: d for d in body["days"]}
    day = by_day[d1.isoformat()]
    assert day["reference"]["source"] == "open-meteo"
    assert day["reference"]["max_c"] == 29.0
    assert day["ecmwf_reference"]["source"] == "ecmwf-ifs025"
    assert day["ecmwf_reference"]["max_abs_error_c"] == pytest.approx(0.4)
    assert day["ecmwf_reference"]["min_abs_error_c"] == pytest.approx(1.0)
    assert by_day[d2.isoformat()]["ecmwf_reference"] is None
    summary = body["summary"]
    assert summary["ecmwf_reference"]["source"] == "ecmwf-ifs025"
    assert summary["ecmwf_reference"]["max_compared_days"] == 1
    assert summary["ecmwf_reference"]["reference_max_bias_c"] == pytest.approx(0.4)
    assert summary["reference"]["reference_max_bias_c"] == pytest.approx(-1.0)


@pytest.mark.usefixtures("today")
async def test_without_ecmwf_the_new_fields_are_null(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    sources: Sources,  # noqa: F811
) -> None:
    day = TODAY - timedelta(days=1)
    sources.forecasts = [_forecast(day, "31", "24", True)]
    await service.score_recent(db_async, today=TODAY)
    await db_async.commit()
    org, owner, _ = await _org(db_async)
    body = (await async_client.get(URL, headers=headers_for(owner, org.id))).json()
    assert body["days"][0]["ecmwf_reference"] is None
    assert body["summary"]["ecmwf_reference"] is None
