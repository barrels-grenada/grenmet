"""The AI summary service: off by default, queued for the worker, capped.

A read never calls the model: it returns what is stored or queues the report pair for
the worker job (``summary.generate_queued``). The Anthropic client is replaced
everywhere; no test reaches the network or is billed.
"""

import asyncio
from collections.abc import AsyncIterator
from datetime import timedelta

import pytest
from fakeredis import FakeAsyncRedis
from pydantic import SecretStr
from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from src.aviationmet import summary, summary_check, summary_client, summary_store
from src.aviationmet.config import aviationmet_settings
from src.aviationmet.schemas_summary import (
    AerodromeReportPublic,
    PlainSummary,
    SummaryStatus,
    SummaryText,
)
from src.feature_flags import service as flag_service
from src.feature_flags.keys import AVIATIONMET_PLAIN_SUMMARY
from src.feature_flags.models import FeatureFlag
from src.utils.datetime import utc_now
from tests.utils.lock_waits import wait_until

pytestmark = pytest.mark.asyncio

METAR = "METAR TGPY 191600Z 06012KT 9999 FEW018 SCT100 28/23 Q1013 NOSIG="
TAF = (
    "TAF TGPY 191100Z 1912/2012 07010KT 9999 FEW020 SCT250 "
    "BECMG 1922/2000 05006KT TEMPO 2006/2010 SHRA SCT018="
)


def good_text() -> SummaryText:
    return SummaryText(
        headline="Fine, with a steady breeze",
        now=(
            "Wind from 060 degrees at 12 knots, visibility 10 km or more, "
            "28 degrees Celsius."
        ),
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
        self.gate: asyncio.Event | None = None

    async def __call__(
        self, *, api_key: str, taf: str, metar: str
    ) -> summary_client.Generation:
        del taf, metar
        self.calls += 1
        assert api_key == "sk-test"
        if self.gate is not None:
            await self.gate.wait()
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
    return client


@pytest.fixture(autouse=True)
def key_and_cap(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        aviationmet_settings, "AVIATIONMET_ANTHROPIC_API_KEY", SecretStr("sk-test")
    )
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


async def _ask(
    db: AsyncSession,
    taf: AerodromeReportPublic | None = None,
    metar: AerodromeReportPublic | None = None,
) -> tuple[SummaryStatus, PlainSummary | None]:
    default_taf, default_metar = reports()
    return await summary.request_summary(
        db, taf=taf or default_taf, metar=metar or default_metar
    )


async def _work(db: AsyncSession) -> int:
    return await summary.generate_queued(db)


@pytest.mark.usefixtures("flag_on")
async def test_a_read_never_calls_the_model_and_returns_pending(
    db_async: AsyncSession, model: FakeModel
) -> None:
    assert await _ask(db_async) == (SummaryStatus.PENDING, None)
    assert model.calls == 0
    # Asking again before the worker runs queues nothing more.
    assert (await _ask(db_async))[0] == SummaryStatus.PENDING
    assert await _work(db_async) == 1
    assert model.calls == 1


@pytest.mark.usefixtures("flag_on")
async def test_the_worker_writes_one_summary_and_the_next_read_has_it(
    db_async: AsyncSession, model: FakeModel
) -> None:
    await _ask(db_async)
    await _work(db_async)
    status, result = await _ask(db_async)
    assert status == SummaryStatus.READY
    assert result is not None
    assert result.headline == "Fine, with a steady breeze"
    assert model.calls == 1


@pytest.mark.usefixtures("flag_on")
async def test_cache_hit_makes_no_call_and_equals_the_first_answer(
    db_async: AsyncSession, model: FakeModel
) -> None:
    await _ask(db_async)
    await _work(db_async)
    first = await _ask(db_async)
    again = await _ask(db_async)
    assert first == again
    assert await _work(db_async) == 0
    assert model.calls == 1


@pytest.mark.usefixtures("flag_on")
async def test_the_same_report_in_other_spacing_is_the_same_cache_entry(
    db_async: AsyncSession, model: FakeModel
) -> None:
    await _ask(db_async)
    await _work(db_async)
    taf, metar = reports(taf=TAF.lower().replace(" ", "  "), metar=METAR.rstrip("="))
    assert (await _ask(db_async, taf, metar))[0] == SummaryStatus.READY
    assert model.calls == 1


@pytest.mark.usefixtures("flag_on")
async def test_a_taf_that_ends_at_midnight_may_name_the_next_day(
    db_async: AsyncSession, model: FakeModel
) -> None:
    """The end of the TAF as stored reaches the check through the queue."""
    midnight = (utc_now() + timedelta(days=1, hours=3)).replace(
        hour=0, minute=0, second=0, microsecond=0
    )
    day = midnight - timedelta(days=1)
    taf, metar = reports(
        taf=f"TAF TGPY {day:%d}0000Z {day:%d}00/{day:%d}24 07010KT 9999="
    )
    taf = taf.model_copy(update={"valid_until": midnight})
    model.result = summary_client.Generation(
        good_text().model_copy(
            update={
                "next_hours": [
                    f"Wind of 10 knots until 00:00 UTC on day {midnight.day}."
                ]
            }
        ),
        "ok",
    )
    await _ask(db_async, taf, metar)
    await _work(db_async)
    assert (await _ask(db_async, taf, metar))[0] == SummaryStatus.READY


@pytest.mark.usefixtures("flag_on")
async def test_a_taf_that_ends_with_its_month_may_name_the_first(
    db_async: AsyncSession, model: FakeModel
) -> None:
    """Hour 24 of the last day is hour 00 of day 1. Only the stored end says so, and it
    travels through the queue; day 32 is not in the text and not in the month."""
    midnight = (utc_now().replace(day=28) + timedelta(days=5)).replace(
        day=1, hour=0, minute=0, second=0, microsecond=0
    )
    day = midnight - timedelta(days=1)
    taf, metar = reports(
        taf=f"TAF TGPY {day:%d}0400Z {day:%d}06/{day:%d}24 07010KT 9999="
    )
    taf = taf.model_copy(update={"valid_until": midnight})
    text = "Wind of 10 knots until 00:00 UTC on day 1."
    model.result = summary_client.Generation(
        good_text().model_copy(update={"next_hours": [text]}), "ok"
    )
    await _ask(db_async, taf, metar)
    queued = await summary_store.take()
    assert queued is not None
    assert queued[1]["taf_ends"] == midnight.isoformat()
    await summary_store.queue(*queued)
    await _work(db_async)
    assert (await _ask(db_async, taf, metar))[0] == SummaryStatus.READY


@pytest.mark.usefixtures("flag_on")
async def test_a_new_report_is_summarised_again(
    db_async: AsyncSession, model: FakeModel
) -> None:
    await _ask(db_async)
    await _work(db_async)
    taf, metar = reports(metar=METAR.replace("06012KT", "06010KT"))
    assert (await _ask(db_async, taf, metar))[0] == SummaryStatus.PENDING
    await _work(db_async)
    assert model.calls == 2


async def test_concurrent_workers_for_one_report_make_one_call(
    model: FakeModel,
) -> None:
    model.gate = asyncio.Event()
    taf, metar = reports()
    digest = "d" * 64
    workers = [
        asyncio.create_task(
            summary._generate(
                digest,
                api_key="sk-test",
                taf=taf.text,
                metar=metar.text,
                taf_ends=taf.valid_until,
                ttl=600,
            )
        )
        for _ in range(8)
    ]
    # The lock holder is inside the model call; the other seven give up meanwhile.
    await wait_until(lambda: model.calls == 1 and sum(w.done() for w in workers) == 7)
    model.gate.set()
    done = await asyncio.gather(*workers)
    assert model.calls == 1
    assert done.count(True) == 1


@pytest.mark.usefixtures("flag_on")
async def test_daily_cap_counts_attempts_and_stops_calls(
    db_async: AsyncSession, model: FakeModel, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(aviationmet_settings, "AVIATIONMET_SUMMARY_DAILY_CALL_CAP", 1)
    await _ask(db_async)
    await _work(db_async)
    taf, metar = reports(metar=METAR.replace("06012KT", "06011KT"))
    await _ask(db_async, taf, metar)
    assert await _work(db_async) == 0
    assert model.calls == 1
    # The cap answer is remembered briefly: the page says so and asks no more.
    assert (await _ask(db_async, taf, metar))[0] == SummaryStatus.UNAVAILABLE


@pytest.mark.usefixtures("flag_on")
async def test_a_failed_attempt_still_uses_its_place_under_the_cap(
    db_async: AsyncSession, model: FakeModel, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(aviationmet_settings, "AVIATIONMET_SUMMARY_DAILY_CALL_CAP", 1)
    model.result = summary_client.Generation(None, "timeout", transient=True)
    await _ask(db_async)
    await _work(db_async)
    taf, metar = reports(metar=METAR.replace("06012KT", "06011KT"))
    await _ask(db_async, taf, metar)
    assert await _work(db_async) == 0
    assert model.calls == 1


@pytest.mark.usefixtures("flag_on")
async def test_a_cap_of_zero_never_calls(
    db_async: AsyncSession, model: FakeModel, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(aviationmet_settings, "AVIATIONMET_SUMMARY_DAILY_CALL_CAP", 0)
    await _ask(db_async)
    await _work(db_async)
    assert model.calls == 0


async def test_flag_off_means_off_and_nothing_queued_or_called(
    db_async: AsyncSession, model: FakeModel
) -> None:
    await db_async.execute(
        delete(FeatureFlag).where(FeatureFlag.key == AVIATIONMET_PLAIN_SUMMARY)
    )
    await db_async.commit()
    flag_service.clear_cache()
    assert await _ask(db_async) == (SummaryStatus.OFF, None)
    assert await summary_store.take() is None
    assert model.calls == 0


@pytest.mark.usefixtures("flag_on")
async def test_the_worker_drops_the_queue_when_switched_off_meanwhile(
    db_async: AsyncSession, model: FakeModel, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _ask(db_async)
    monkeypatch.setattr(
        aviationmet_settings, "AVIATIONMET_ANTHROPIC_API_KEY", SecretStr("")
    )
    assert await _work(db_async) == 0
    assert model.calls == 0
    assert await summary_store.take() is None


@pytest.mark.usefixtures("flag_on")
async def test_missing_key_means_off(
    db_async: AsyncSession, model: FakeModel, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(
        aviationmet_settings, "AVIATIONMET_ANTHROPIC_API_KEY", SecretStr("")
    )
    assert await _ask(db_async) == (SummaryStatus.OFF, None)
    assert model.calls == 0


@pytest.mark.usefixtures("flag_on", "model")
async def test_a_stray_sdk_variable_is_not_the_setting(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ANTHROPIC_API_KEY", "sk-stray")
    monkeypatch.setattr(
        aviationmet_settings, "AVIATIONMET_ANTHROPIC_API_KEY", SecretStr("")
    )
    assert (await _ask(db_async))[0] == SummaryStatus.OFF


@pytest.mark.usefixtures("flag_on", "model")
async def test_expired_or_missing_report_gets_no_summary(
    db_async: AsyncSession,
) -> None:
    taf, metar = reports(valid_for=timedelta(seconds=-1))
    assert (await _ask(db_async, taf, metar))[0] == SummaryStatus.OFF
    fresh_taf, fresh_metar = reports()
    off = (SummaryStatus.OFF, None)
    assert await summary.request_summary(db_async, taf=None, metar=fresh_metar) == off
    assert await summary.request_summary(db_async, taf=fresh_taf, metar=None) == off
    assert await summary_store.take() is None


@pytest.mark.usefixtures("flag_on", "model")
async def test_a_cached_summary_is_not_shown_once_its_report_has_expired(
    db_async: AsyncSession,
) -> None:
    await _ask(db_async)
    await _work(db_async)
    taf, metar = reports()
    later = utc_now() + timedelta(hours=4)
    assert await summary.request_summary(db_async, taf=taf, metar=metar, now=later) == (
        SummaryStatus.OFF,
        None,
    )


@pytest.mark.usefixtures("flag_on")
async def test_the_worker_skips_a_report_that_expired_while_queued(
    db_async: AsyncSession, model: FakeModel, monkeypatch: pytest.MonkeyPatch
) -> None:
    taf, metar = reports(valid_for=timedelta(seconds=1))
    await _ask(db_async, taf, metar)
    later = utc_now() + timedelta(seconds=5)
    monkeypatch.setattr(summary, "utc_now", lambda: later)
    assert await _work(db_async) == 0
    assert model.calls == 0


@pytest.mark.usefixtures("flag_on")
async def test_an_invented_value_is_rejected_and_not_asked_again(
    db_async: AsyncSession, model: FakeModel
) -> None:
    model.result = summary_client.Generation(
        good_text().model_copy(update={"now": "Wind 35 knots from 060 degrees."}), "ok"
    )
    await _ask(db_async)
    await _work(db_async)
    assert (await _ask(db_async))[0] == SummaryStatus.UNAVAILABLE
    assert model.calls == 1


@pytest.mark.usefixtures("flag_on")
@pytest.mark.parametrize("outcome", ["refusal", "max_tokens", "api_error", "timeout"])
async def test_a_failed_call_gives_no_summary_and_is_not_repeated(
    db_async: AsyncSession, model: FakeModel, outcome: str
) -> None:
    model.result = summary_client.Generation(
        None, outcome, transient=outcome == "timeout"
    )
    await _ask(db_async)
    await _work(db_async)
    assert (await _ask(db_async))[0] == SummaryStatus.UNAVAILABLE
    assert model.calls == 1


@pytest.mark.usefixtures("flag_on", "model")
async def test_a_corrupt_cache_entry_is_a_miss_not_an_error(
    db_async: AsyncSession, redis: FakeAsyncRedis
) -> None:
    taf, metar = reports()
    digest = summary_check.fingerprint(taf.text, metar.text)
    for junk in ("not json", "{}", '{"summary": {"headline": 1}}'):
        await redis.set(f"{summary_store.PREFIX}:result:{digest}", junk)
        assert (await _ask(db_async, taf, metar))[0] == SummaryStatus.PENDING


@pytest.mark.usefixtures("flag_on", "model")
async def test_an_unexpected_fault_never_breaks_the_request(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def boom(digest: str) -> object:
        del digest
        raise RuntimeError("redis returned nonsense")

    monkeypatch.setattr(summary_store, "load", boom)
    assert await _ask(db_async) == (SummaryStatus.OFF, None)


@pytest.mark.usefixtures("flag_on")
async def test_without_redis_nothing_is_queued_or_called(
    db_async: AsyncSession, model: FakeModel, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(summary_store, "_get_client", lambda: None)
    assert await _ask(db_async) == (SummaryStatus.OFF, None)
    assert model.calls == 0


async def test_a_ttl_below_one_second_is_clamped(redis: FakeAsyncRedis) -> None:
    await summary_store.save("t" * 64, None, ttl=0)
    assert await redis.ttl(f"{summary_store.PREFIX}:result:{'t' * 64}") >= 0
    assert (await summary_store.load("t" * 64))[0] == "none"


async def test_release_lock_only_deletes_its_own_lock(redis: FakeAsyncRedis) -> None:
    digest = "l" * 64
    mine = await summary_store.acquire_lock(digest)
    assert mine is not None
    assert await summary_store.acquire_lock(digest) is None
    await summary_store.release_lock(digest, "someone-elses-token")
    assert await redis.exists(f"{summary_store.PREFIX}:lock:{digest}")
    await summary_store.release_lock(digest, mine)
    assert not await redis.exists(f"{summary_store.PREFIX}:lock:{digest}")
    assert await summary_store.acquire_lock(digest) is not None
