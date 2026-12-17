"""Daily WMO delivery figures for a station, from the eRegister send log (#1311).

The source is ``eregister_send`` (WIS2 target, status ``sent``): what eRegister
itself recorded as sent. Since 29 Nov 2026 eRegister is the only publisher of 78958
(#619, #2221), so this counts what eRegister handed to WIS2; it does not prove the
WMO global system received it. Failed and queued rows are not deliveries.

All days and hours are UTC. 78958 reports every hour (owner, 16 Dec 2026), so a day
expects one SYNOP per hour, 00 to 23 UTC. ``rules.MAIN_HOURS`` is the four-hour set
for Tx/Tn and rainfall, a different rule. A report is on time when it was sent within ``ON_TIME_MINUTES`` of
its observation hour (an assumption: no WMO or owner deadline is recorded in the
repository), late when sent after that, missing when nothing was sent by then. An
hour whose deadline has not passed yet is pending and is not expected yet.
"""

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .models import STATUS_SENT, TARGET_WIS2, ERegisterSend

EXPECTED_HOURS_UTC = tuple(range(24))
ON_TIME_MINUTES = 30
DEFAULT_DAYS = 30
MAX_DAYS = 90


@dataclass(frozen=True)
class DayFigures:
    day: date
    expected: int
    on_time: int
    late: int
    missing: int


def _utc(moment: datetime) -> datetime:
    """The send log stores naive UTC (``utc_now``); aware values are converted."""
    if moment.tzinfo is None:
        return moment.replace(tzinfo=UTC)
    return moment.astimezone(UTC)


def _sent_at_by_hour(
    rows: Iterable[tuple[datetime, datetime]],
) -> dict[datetime, datetime]:
    """Earliest send per observation hour (a failed hand-off may be queued again)."""
    first: dict[datetime, datetime] = {}
    for observed_at, sent_at in rows:
        # The publish gate keys a report by its valid hour (``gate.valid_hour``).
        observed = _utc(observed_at).replace(minute=0, second=0, microsecond=0)
        sent = _utc(sent_at)
        if observed.hour not in EXPECTED_HOURS_UTC:
            continue
        if observed not in first or sent < first[observed]:
            first[observed] = sent
    return first


def summarise(
    rows: Iterable[tuple[datetime, datetime]],
    *,
    now: datetime,
    days: int = DEFAULT_DAYS,
) -> list[DayFigures]:
    """Per UTC day, oldest first, ending with the day of ``now``.

    ``rows`` are ``(observed_at, sent_at)`` of sent WIS2 records.
    """
    now = now.astimezone(UTC)
    return summarise_range(
        rows, now=now, first=now.date() - timedelta(days=days - 1), last=now.date()
    )


def summarise_range(
    rows: Iterable[tuple[datetime, datetime]],
    *,
    now: datetime,
    first: date,
    last: date,
) -> list[DayFigures]:
    """Per UTC day from ``first`` to ``last`` inclusive, oldest first."""
    now = now.astimezone(UTC)
    sent = _sent_at_by_hour(rows)
    grace = timedelta(minutes=ON_TIME_MINUTES)
    result: list[DayFigures] = []
    for offset in range((last - first).days + 1):
        day = first + timedelta(days=offset)
        start = datetime.combine(day, time(0), tzinfo=UTC)
        on_time = late = missing = 0
        for hour in EXPECTED_HOURS_UTC:
            valid = start + timedelta(hours=hour)
            when = sent.get(valid)
            if when is not None:
                if when - valid <= grace:
                    on_time += 1
                else:
                    late += 1
            elif valid + grace <= now:
                missing += 1
        result.append(
            DayFigures(
                day=day,
                expected=on_time + late + missing,
                on_time=on_time,
                late=late,
                missing=missing,
            )
        )
    return result


async def sent_rows(
    session: AsyncSession, *, station_id: str, first: date, last: date
) -> list[tuple[datetime, datetime]]:
    """``(observed_at, sent_at)`` of the sent WIS2 records of UTC days first to last."""
    start = datetime.combine(first, time(0), tzinfo=UTC).replace(tzinfo=None)
    end = datetime.combine(last + timedelta(days=1), time(0), tzinfo=UTC).replace(
        tzinfo=None
    )
    result = await session.execute(
        select(ERegisterSend.observed_at, ERegisterSend.sent_at).where(
            ERegisterSend.station_id == station_id,
            ERegisterSend.target == TARGET_WIS2,
            ERegisterSend.status == STATUS_SENT,
            ERegisterSend.sent_at.is_not(None),
            ERegisterSend.observed_at >= start,
            ERegisterSend.observed_at < end,
        )
    )
    return [(observed, sent) for observed, sent in result.all() if sent is not None]


async def daily_figures(
    session: AsyncSession,
    *,
    station_id: str,
    now: datetime,
    days: int = DEFAULT_DAYS,
) -> list[DayFigures]:
    now = now.astimezone(UTC)
    first = now.date() - timedelta(days=days - 1)
    rows = await sent_rows(session, station_id=station_id, first=first, last=now.date())
    return summarise(rows, now=now, days=days)
