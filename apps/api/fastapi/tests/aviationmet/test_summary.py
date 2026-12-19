"""The AI summary service: off by default, one call per distinct report pair, capped.

The Anthropic client is replaced everywhere; no test reaches the network or is billed.
"""

import asyncio
from collections.abc import AsyncIterator
from datetime import timedelta

import pytest
from fakeredis import FakeAsyncRedis
from pydantic import SecretStr
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from src.aviationmet import summary, summary_client, summary_store
from src.aviationmet.config import aviationmet_settings
from src.aviationmet.schemas_summary import AerodromeReportPublic, SummaryText
from src.db_io import assert_no_open_transaction
from src.feature_flags import service as flag_service
from src.feature_flags.keys import AVIATIONMET_PLAIN_SUMMARY
from src.feature_flags.models import FeatureFlag
from src.utils.datetime import utc_now

pytestmark = pytest.mark.asyncio

METAR = "METAR TGPY 191600Z 06012KT 9999 FEW018 SCT100 28/23 Q1013 NOSIG="
TAF = (
    "TAF TGPY 191100Z 1912/2012 07010KT 9999 FEW020 SCT250 "
    "BECMG 1922/2000 05006KT TEMPO 2006/2010 SHRA SCT018="
)


def good_text() -> SummaryText:
    return SummaryText(
        headline="Fine, with a steady breeze",
        now="Wind from 060 degrees at 12 knots, visibility 10 km or more, 28 degrees.",
        next_hours=["From 22:00 UTC wind easing to 6 knots."],
        hazards=[],
    )


def reports(
    *, valid_for: timedelta = timedelta(hours=3), taf: str = TAF, metar: str = METAR
) -> tuple[AerodromeReportPublic, AerodromeReportPublic]:
    now = utc_now()
    return (
        AerodromeReportPublic(
            text=taf, reported_at=now - timedelta(hours=1), valid_until=now + valid_for
        ),
        AerodromeReportPublic(
            text=metar,
            reported_at=now - timedelta(minutes=20),
            valid_until=now + timedelta(minutes=70),
        ),
    )


class FakeModel:
    """Stands in for ``summary_client.generate``; counts the billed calls it would make."""

    def __init__(self) -> None:
        self.calls = 0
        self.result = summary_client.Generation(good_text(), "ok")
        self.delay = 0.0
        self.session: AsyncSession | None = None

    async def __call__(
        self, *, api_key: str, taf: str, metar: str
    ) -> summary_client.Generation:
        del taf, metar
        self.calls += 1
        assert api_key == "sk-test"
        if self.session is not None:
            assert_no_open_transaction(self.session)
        if self.delay:
            await asyncio.sleep(self.delay)
        return self.result


@pytest.fixture
def model(monkeypatch: pytest.MonkeyPatch) -> FakeModel:
    fake = FakeModel()
    monkeypatch.setattr(summary_client, "generate", fake)
    return fake


@pytest.fixture(autouse=True)
def redis(monkeypatch: pytest.MonkeyPatch) -> FakeAsyncRedis:
    client = FakeAsyncRedis(decode_responses=True)
    monkeypatch.setattr(summary_store, "_get_client", lambda: client)
    monkeypatch.setattr(summary, "POLL_SECONDS", 0.01)
    return client


@pytest.fixture(autouse=True)
def key_and_cap(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(aviationmet_settings, "ANTHROPIC_API_KEY", SecretStr("sk-test"))
    monkeypatch.setattr(aviationmet_settings, "AVIATIONMET_SUMMARY_DAILY_CALL_CAP", 200)


@pytest.fixture
async def flag_on(db_async: AsyncSession) -> AsyncIterator[None]:
    await db_async.execute(
        delete(FeatureFlag).where(FeatureFlag.key == AVIATIONMET_PLAIN_SUMMARY)
    )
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


@pytest.mark.usefixtures("flag_on")
async def test_happy_path_writes_one_summary_outside_a_transaction(
    db_async: AsyncSession, model: FakeModel
) -> None:
    model.session = db_async
    taf, metar = reports()
    result = await summary.summarise(db_async, taf=taf, metar=metar)
    assert result is not None
    assert result.headline == "Fine, with a steady breeze"
    assert model.calls == 1


@pytest.mark.usefixtures("flag_on")
async def test_cache_hit_makes_no_call(
    db_async: AsyncSession, model: FakeModel
) -> None:
    taf, metar = reports()
    first = await summary.summarise(db_async, taf=taf, metar=metar)
    again = await summary.summarise(db_async, taf=taf, metar=metar)
    assert first is not None
    assert again == first
    assert model.calls == 1


@pytest.mark.usefixtures("flag_on")
async def test_the_same_report_in_other_spacing_is_the_same_cache_entry(
    db_async: AsyncSession, model: FakeModel
) -> None:
    await summary.summarise(db_async, taf=reports()[0], metar=reports()[1])
    taf, metar = reports(taf=TAF.lower().replace(" ", "  "), metar=METAR.rstrip("="))
    assert await summary.summarise(db_async, taf=taf, metar=metar) is not None
    assert model.calls == 1


@pytest.mark.usefixtures("flag_on")
async def test_a_new_report_is_summarised_again(
    db_async: AsyncSession, model: FakeModel
) -> None:
    await summary.summarise(db_async, taf=reports()[0], metar=reports()[1])
    taf, metar = reports(metar=METAR.replace("06012KT", "06010KT"))
    await summary.summarise(db_async, taf=taf, metar=metar)
    assert model.calls == 2


async def test_concurrent_requests_for_one_report_make_one_call(
    model: FakeModel,
) -> None:
    model.delay = 0.1
    taf, metar = reports()
    digest = "d" * 64
    results = await asyncio.gather(
        *(
            summary._cached_or_generate(
                digest, api_key="sk-test", taf=taf.text, metar=metar.text, ttl=600
            )
            for _ in range(8)
        )
    )
    assert model.calls == 1
    assert all(r is not None and r.headline == good_text().headline for r in results)


@pytest.mark.usefixtures("flag_on")
async def test_daily_cap_stops_calls_and_returns_no_summary(
    db_async: AsyncSession, model: FakeModel, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(aviationmet_settings, "AVIATIONMET_SUMMARY_DAILY_CALL_CAP", 1)
    first = await summary.summarise(db_async, taf=reports()[0], metar=reports()[1])
    taf, metar = reports(metar=METAR.replace("06012KT", "06011KT"))
    second = await summary.summarise(db_async, taf=taf, metar=metar)
    assert first is not None
    assert second is None
    assert model.calls == 1
    # The cap answer is remembered briefly: asking again does not touch the counter.
    assert await summary.summarise(db_async, taf=taf, metar=metar) is None
    assert model.calls == 1


@pytest.mark.usefixtures("flag_on")
async def test_a_cap_of_zero_never_calls(
    db_async: AsyncSession, model: FakeModel, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(aviationmet_settings, "AVIATIONMET_SUMMARY_DAILY_CALL_CAP", 0)
    taf, metar = reports()
    assert await summary.summarise(db_async, taf=taf, metar=metar) is None
    assert model.calls == 0


async def test_flag_off_means_no_summary_and_no_call(
    db_async: AsyncSession, model: FakeModel
) -> None:
    await db_async.execute(
        delete(FeatureFlag).where(FeatureFlag.key == AVIATIONMET_PLAIN_SUMMARY)
    )
    await db_async.commit()
    flag_service.clear_cache()
    taf, metar = reports()
    assert await summary.summarise(db_async, taf=taf, metar=metar) is None
    assert model.calls == 0


@pytest.mark.usefixtures("flag_on")
async def test_missing_key_means_no_summary_and_no_call(
    db_async: AsyncSession, model: FakeModel, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(aviationmet_settings, "ANTHROPIC_API_KEY", SecretStr(""))
    taf, metar = reports()
    assert await summary.summarise(db_async, taf=taf, metar=metar) is None
    assert model.calls == 0


@pytest.mark.usefixtures("flag_on")
async def test_expired_or_missing_report_gets_no_summary(
    db_async: AsyncSession, model: FakeModel
) -> None:
    taf, metar = reports(valid_for=timedelta(seconds=-1))
    assert await summary.summarise(db_async, taf=taf, metar=metar) is None
    fresh_taf, fresh_metar = reports()
    assert await summary.summarise(db_async, taf=None, metar=fresh_metar) is None
    assert await summary.summarise(db_async, taf=fresh_taf, metar=None) is None
    assert model.calls == 0


@pytest.mark.usefixtures("flag_on")
async def test_a_cached_summary_is_not_shown_once_its_report_has_expired(
    db_async: AsyncSession, model: FakeModel
) -> None:
    taf, metar = reports()
    assert await summary.summarise(db_async, taf=taf, metar=metar) is not None
    later = utc_now() + timedelta(hours=4)
    assert await summary.summarise(db_async, taf=taf, metar=metar, now=later) is None
    assert model.calls == 1


@pytest.mark.usefixtures("flag_on")
async def test_an_invented_value_is_rejected_and_not_asked_again(
    db_async: AsyncSession, model: FakeModel
) -> None:
    model.result = summary_client.Generation(
        good_text().model_copy(update={"now": "Wind 35 knots from 060 degrees."}), "ok"
    )
    taf, metar = reports()
    assert await summary.summarise(db_async, taf=taf, metar=metar) is None
    assert await summary.summarise(db_async, taf=taf, metar=metar) is None
    assert model.calls == 1


@pytest.mark.usefixtures("flag_on")
@pytest.mark.parametrize("outcome", ["refusal", "max_tokens", "api_error", "timeout"])
async def test_a_failed_call_gives_no_summary_and_is_not_repeated(
    db_async: AsyncSession, model: FakeModel, outcome: str
) -> None:
    model.result = summary_client.Generation(
        None, outcome, transient=outcome == "timeout"
    )
    taf, metar = reports()
    assert await summary.summarise(db_async, taf=taf, metar=metar) is None
    assert await summary.summarise(db_async, taf=taf, metar=metar) is None
    assert model.calls == 1


@pytest.mark.usefixtures("flag_on")
async def test_without_redis_no_call_is_made(
    db_async: AsyncSession, model: FakeModel, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(summary_store, "_get_client", lambda: None)
    taf, metar = reports()
    assert await summary.summarise(db_async, taf=taf, metar=metar) is None
    assert model.calls == 0
