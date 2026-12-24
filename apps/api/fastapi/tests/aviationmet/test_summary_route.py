"""GET /aviationmet/public/aerodrome-weather: public, raw reports always, summary only when on."""

import json
from collections.abc import AsyncIterator
from datetime import datetime, timedelta

import httpx
import pytest
from fakeredis import FakeAsyncRedis
from pydantic import SecretStr
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from src import aerodrome_reports
from src.aerodrome_reports import AerodromeReport
from src.aviationmet import summary, summary_client, summary_store
from src.aviationmet.config import aviationmet_settings
from src.aviationmet.schemas_summary import SummaryText
from src.feature_flags import service as flag_service
from src.feature_flags.keys import AVIATIONMET_PLAIN_SUMMARY
from src.feature_flags.models import FeatureFlag
from src.utils.datetime import utc_now
from tests.aviationmet.test_gmspro_tafs import _begin, _issuer_is
from tests.aviationmet.test_taf import _issued
from tests.aviationmet.test_warning_routes import _world
from tests.naive_time import naive_utc

pytestmark = pytest.mark.asyncio

URL = "/api/v1/aviationmet/public/aerodrome-weather"
METAR = "METAR TGPY 191600Z 06012KT 9999 FEW018 SCT100 28/23 Q1013 NOSIG="


@pytest.fixture(autouse=True)
def station(monkeypatch: pytest.MonkeyPatch) -> None:
    """One METAR 20 minutes old, and Redis in memory; nothing else is reachable."""
    # Fixed once: deriving it from each request's clock made reported_at and
    # valid_until move between two reads and flaked the equality assertions.
    observed_at = utc_now() - timedelta(minutes=20)

    async def nearest(station: str, at: datetime) -> AerodromeReport | None:
        assert station == "TGPY"
        del at  # the report time is fixed above, not derived from the request clock
        return AerodromeReport(station=station, observed_at=observed_at, text=METAR)

    monkeypatch.setattr(aerodrome_reports, "nearest", nearest)
    client = FakeAsyncRedis(decode_responses=True)
    monkeypatch.setattr(summary_store, "_get_client", lambda: client)
    monkeypatch.setattr(
        aviationmet_settings, "AVIATIONMET_ANTHROPIC_API_KEY", SecretStr("")
    )


@pytest.fixture
async def flag_on(db_async: AsyncSession) -> AsyncIterator[None]:
    db_async.add(
        FeatureFlag(
            key=AVIATIONMET_PLAIN_SUMMARY, enabled=True, audience={"everyone": True}
        )
    )
    await db_async.commit()
    flag_service.clear_cache()
    yield
    await db_async.execute(
        delete(FeatureFlag).where(FeatureFlag.key == AVIATIONMET_PLAIN_SUMMARY)
    )
    await db_async.commit()
    flag_service.clear_cache()


class Spy:
    def __init__(self) -> None:
        self.calls = 0

    async def __call__(
        self, *, api_key: str, taf: str, metar: str
    ) -> summary_client.Generation:
        del api_key, taf, metar
        self.calls += 1
        return summary_client.Generation(
            SummaryText(
                headline="Fine weather",
                now="Light winds and good visibility.",
                next_hours=[],
                hazards=["Thunderstorms and cumulonimbus in the forecast"],
            ),
            "ok",
        )


async def test_off_by_default_returns_the_raw_reports_and_no_summary(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    spy = Spy()
    monkeypatch.setattr(summary_client, "generate", spy)
    world = await _world(db_async)
    _issuer_is(monkeypatch, world)
    await _issued(async_client, world)
    await _begin(db_async)

    response = await async_client.get(URL)  # no authentication

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["aerodrome"] == "TGPY"
    assert body["taf"]["text"].startswith("TAF TGPY ")
    assert body["metar"]["text"] == METAR
    assert body["last_metar_at"] is None
    assert body["summary"] is None
    assert body["summary_status"] == "off"
    assert spy.calls == 0
    assert response.headers["cache-control"] == "public, max-age=60"
    assert str(world.forecaster.id) not in response.text


@pytest.mark.usefixtures("flag_on")
async def test_flag_on_without_a_key_stays_off(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    spy = Spy()
    monkeypatch.setattr(summary_client, "generate", spy)
    world = await _world(db_async)
    _issuer_is(monkeypatch, world)
    await _issued(async_client, world)
    await _begin(db_async)
    body = (await async_client.get(URL)).json()
    assert body["summary"] is None
    assert body["summary_status"] == "off"
    assert body["taf"] is not None
    assert spy.calls == 0


@pytest.mark.usefixtures("flag_on")
async def test_on_returns_the_summary_beside_the_official_reports(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    spy = Spy()
    monkeypatch.setattr(summary_client, "generate", spy)
    monkeypatch.setattr(
        aviationmet_settings, "AVIATIONMET_ANTHROPIC_API_KEY", SecretStr("sk-test")
    )
    world = await _world(db_async)
    _issuer_is(monkeypatch, world)
    await _issued(async_client, world)
    await _begin(db_async)

    # The read returns the reports at once and queues the summary: no model call.
    pending = (await async_client.get(URL)).json()
    assert pending["summary"] is None
    assert pending["summary_status"] == "pending"
    assert pending["taf"] is not None
    assert pending["metar"]["text"] == METAR
    assert spy.calls == 0
    assert await summary.generate_queued(db_async) == 1

    first = (await async_client.get(URL)).json()
    second = (await async_client.get(URL)).json()

    assert first["summary_status"] == "ready"
    assert first["summary"]["headline"] == "Fine weather"
    assert first["summary"]["hazards"] == [
        "Thunderstorms and cumulonimbus in the forecast"
    ]
    assert set(first["summary"]) == {
        "headline",
        "now",
        "next_hours",
        "hazards",
        "generated_at",
    }
    assert first["metar"]["text"] == METAR
    assert second == first
    assert spy.calls == 1


@pytest.mark.usefixtures("flag_on")
async def test_no_current_taf_means_no_summary(
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    spy = Spy()
    monkeypatch.setattr(summary_client, "generate", spy)
    monkeypatch.setattr(
        aviationmet_settings, "AVIATIONMET_ANTHROPIC_API_KEY", SecretStr("sk-test")
    )
    monkeypatch.setattr(aviationmet_settings, "AVIATIONMET_ISSUER_ORGANISATION_ID", "")
    body = (await async_client.get(URL)).json()
    assert body["taf"] is None
    assert body["metar"]["text"] == METAR
    assert body["summary"] is None
    assert spy.calls == 0


@pytest.mark.usefixtures("db_async")
async def test_an_old_metar_is_not_current(
    async_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def old(station: str, at: datetime) -> AerodromeReport | None:
        del at
        return AerodromeReport(
            station=station, observed_at=utc_now() - timedelta(hours=2), text=METAR
        )

    monkeypatch.setattr(aerodrome_reports, "nearest", old)
    observed = naive_utc(2026, 12, 24, 13, 0)

    async def last(station: str, at: datetime) -> datetime | None:
        del at
        assert station == "TGPY"
        return observed

    monkeypatch.setattr(aerodrome_reports, "last_observed", last)
    body = (await async_client.get(URL)).json()
    assert body["metar"] is None
    # Since when it is missing, and nothing of what the old report said.
    assert body["last_metar_at"] == "2026-12-24T13:00:00Z"
    assert METAR not in json.dumps(body)


@pytest.mark.usefixtures("flag_on")
async def test_a_fault_in_the_summary_never_hides_the_reports(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def boom(digest: str) -> object:
        del digest
        raise RuntimeError("redis returned nonsense")

    monkeypatch.setattr(
        aviationmet_settings, "AVIATIONMET_ANTHROPIC_API_KEY", SecretStr("sk-test")
    )
    monkeypatch.setattr(summary_store, "load", boom)
    world = await _world(db_async)
    _issuer_is(monkeypatch, world)
    await _issued(async_client, world)
    await _begin(db_async)
    response = await async_client.get(URL)
    assert response.status_code == 200
    body = response.json()
    assert body["taf"] is not None
    assert body["metar"]["text"] == METAR
    assert body["summary"] is None
