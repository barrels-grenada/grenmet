"""The nightly rollup preserves successful source/day counts on a partial failure."""

import logging
from asyncio import CancelledError
from datetime import UTC, date, datetime, timedelta

import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from src.analytics import jobs, service, sources
from src.analytics.models import DailyCount
from src.database import async_session_factory
from src.organisations.service import BARRELS_ORGANISATION_ID
from src.telemetry import scrub_sentry_event
from src.worker import cron_monitor

NOW = datetime(2026, 12, 12, tzinfo=UTC)
YESTERDAY = NOW.date() - timedelta(days=1)
PREVIOUS_DAY = YESTERDAY - timedelta(days=1)
PRIVATE_VALUE = "private-row@example.test"


@pytest.mark.parametrize("failure", ["python_first", "database_last"])
@pytest.mark.usefixtures("db_async")
async def test_partial_failure_commits_and_the_next_run_repairs_it(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    failure: str,
) -> None:
    broken = True
    checkins: list[str] = []

    def checkin(*, status: str, **_kwargs: object) -> str:
        checkins.append(status)
        return "analytics-test"

    async def healthy(_session: AsyncSession, _day: date) -> list[sources.CountRow]:
        return [sources.CountRow(BARRELS_ORGANISATION_ID, "test", "healthy", 6)]

    async def intermittent(session: AsyncSession, day: date) -> list[sources.CountRow]:
        row = sources.CountRow(BARRELS_ORGANISATION_ID, "test", "intermittent", 7)
        if broken and day == YESTERDAY:
            if failure == "python_first":
                await service.upsert_counts(session, day=day, rows=[row])
                raise ValueError(PRIVATE_VALUE)
            # A real PostgreSQL foreign-key failure in the rollup's upsert.
            return [sources.CountRow(PRIVATE_VALUE, "test", "intermittent", 7)]
        return [row]

    ordered_sources = [("intermittent", intermittent), ("healthy", healthy)]
    if failure == "database_last":
        ordered_sources.reverse()
    monkeypatch.setattr(sources, "registered", lambda: dict(ordered_sources))
    monkeypatch.setattr("src.utils.datetime.utc_now", lambda: NOW)
    monkeypatch.setattr(cron_monitor, "_active", lambda: True)
    monkeypatch.setattr(cron_monitor, "capture_checkin", checkin)

    async def committed_counts() -> dict[tuple[date, str], int]:
        async with async_session_factory() as reader:
            rows = await reader.execute(
                select(DailyCount.day, DailyCount.event, DailyCount.count).where(
                    DailyCount.app == "test"
                )
            )
            return {(day, event): count for day, event, count in rows}

    with pytest.raises(
        RuntimeError, match="Daily analytics rollup failed for: intermittent"
    ) as failed_run:
        await jobs.rollup_daily_counts({})

    good_counts = {
        (YESTERDAY, "healthy"): 6,
        (PREVIOUS_DAY, "healthy"): 6,
        (PREVIOUS_DAY, "intermittent"): 7,
    }
    assert await committed_counts() == good_counts
    assert (
        scrub_sentry_event(
            {}, {"exc_info": (type(failed_run.value), failed_run.value, None)}
        )
        is None
    )
    assert checkins == ["in_progress", "error"]
    errors = [record for record in caplog.records if record.levelno == logging.ERROR]
    assert len(errors) == 1
    assert "intermittent" in errors[0].getMessage()
    assert str(YESTERDAY) in errors[0].getMessage()
    exc_info = errors[0].exc_info
    assert exc_info is not None
    assert exc_info[2] is not None
    assert scrub_sentry_event({}, {"exc_info": exc_info}) is not None
    assert PRIVATE_VALUE not in caplog.text

    broken = False
    assert await jobs.rollup_daily_counts({}) == 4
    assert checkins == ["in_progress", "error", "in_progress", "ok"]
    assert await committed_counts() == {**good_counts, (YESTERDAY, "intermittent"): 7}


@pytest.mark.parametrize("failure", ["cancelled", "disconnected"])
@pytest.mark.usefixtures("db_async")
async def test_job_stops_on_a_fatal_failure(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    failure: str,
) -> None:
    attempted: list[date] = []

    async def interrupted(session: AsyncSession, day: date) -> list[sources.CountRow]:
        attempted.append(day)
        if failure == "cancelled":
            raise CancelledError
        pid = await session.scalar(text("SELECT pg_backend_pid()"))
        async with async_session_factory() as killer:
            assert await killer.scalar(
                text("SELECT pg_terminate_backend(:pid, 5000)"), {"pid": pid}
            )
        await session.execute(text("SELECT 1"))
        return []

    monkeypatch.setattr(sources, "registered", lambda: {"interrupted": interrupted})
    monkeypatch.setattr("src.utils.datetime.utc_now", lambda: NOW)

    expected = CancelledError if failure == "cancelled" else DBAPIError
    with pytest.raises(expected) as failed_run:
        await jobs.rollup_daily_counts({})
    if isinstance(failed_run.value, DBAPIError):
        assert failed_run.value.connection_invalidated
    assert attempted == [YESTERDAY]
    assert not [record for record in caplog.records if record.name == service.__name__]
