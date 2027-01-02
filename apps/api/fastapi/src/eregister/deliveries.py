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

An hour with no sent record that falls in a period when the station's sending switch
was off (#4261) is ``sending_off``: record only by design, so it is neither missing
nor expected (#4288). The periods come from the audit entries of the switch.
"""

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry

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
    sending_off: int = 0


# (switched off at, switched on again at or None while still off), both aware UTC.
OffPeriod = tuple[datetime, datetime | None]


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
    off_periods: Iterable[OffPeriod] = (),
) -> list[DayFigures]:
    """Per UTC day, oldest first, ending with the day of ``now``.

    ``rows`` are ``(observed_at, sent_at)`` of sent WIS2 records.
    """
    now = now.astimezone(UTC)
    return summarise_range(
        rows,
        now=now,
        first=now.date() - timedelta(days=days - 1),
        last=now.date(),
        off_periods=off_periods,
    )


def summarise_range(
    rows: Iterable[tuple[datetime, datetime]],
    *,
    now: datetime,
    first: date,
    last: date,
    off_periods: Iterable[OffPeriod] = (),
) -> list[DayFigures]:
    """Per UTC day from ``first`` to ``last`` inclusive, oldest first."""
    now = now.astimezone(UTC)
    periods = [(_utc(off), None if on is None else _utc(on)) for off, on in off_periods]
    sent = _sent_at_by_hour(rows)
    grace = timedelta(minutes=ON_TIME_MINUTES)
    result: list[DayFigures] = []
    for offset in range((last - first).days + 1):
        day = first + timedelta(days=offset)
        start = datetime.combine(day, time(0), tzinfo=UTC)
        on_time = late = missing = sending_off = 0
        for hour in EXPECTED_HOURS_UTC:
            valid = start + timedelta(hours=hour)
            when = sent.get(valid)
            if when is not None:
                if when - valid <= grace:
                    on_time += 1
                else:
                    late += 1
            elif valid + grace <= now:
                if any(
                    off <= valid + grace and (on is None or valid < on)
                    for off, on in periods
                ):
                    sending_off += 1
                else:
                    missing += 1
        result.append(
            DayFigures(
                day=day,
                expected=on_time + late + missing,
                on_time=on_time,
                late=late,
                missing=missing,
                sending_off=sending_off,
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


async def off_periods(
    session: AsyncSession,
    *,
    station_id: str,
    until: datetime,
    send_from: datetime | None = None,
) -> list[OffPeriod]:
    """When the station was record only: its sending switch was off (from its audit
    entries), or the hour is before ``send_from``."""
    rows = await session.scalars(
        select(AuditEntry)
        .where(
            AuditEntry.entity_type == "eregister_station_settings",
            AuditEntry.entity_id == station_id,
            AuditEntry.created_at <= until.astimezone(UTC).replace(tzinfo=None),
        )
        .order_by(AuditEntry.created_at, AuditEntry.id)
    )
    periods: list[OffPeriod] = []
    off_at: datetime | None = None
    for entry in rows:
        for change in entry.changes:
            if change.get("field") != "sends_enabled":
                continue
            when = _utc(entry.created_at)
            if change.get("new") is False and off_at is None:
                off_at = when
            elif change.get("new") is True and off_at is not None:
                periods.append((off_at, when))
                off_at = None
    if off_at is not None:
        periods.append((off_at, None))
    if send_from is not None:
        periods.append((datetime.min.replace(tzinfo=UTC), send_from))
    return periods


async def switch_at(
    session: AsyncSession, *, station_id: str, moment: datetime
) -> tuple[bool | None, datetime | None, bool]:
    """``(sends_enabled, send_from, send_from_changed)`` as it was at ``moment``.

    Read from the switch's audit entries: the old value of the first change after
    ``moment``. ``sends_enabled`` is None, and ``send_from_changed`` False, when
    nothing changed it since, so the station's present value applies. A station
    that started switched off has no earlier entry, and needs none.
    """
    rows = await session.scalars(
        select(AuditEntry)
        .where(
            AuditEntry.entity_type == "eregister_station_settings",
            AuditEntry.entity_id == station_id,
            AuditEntry.created_at > moment.astimezone(UTC).replace(tzinfo=None),
        )
        .order_by(AuditEntry.created_at, AuditEntry.id)
    )
    found: dict[str, Any] = {}
    for entry in rows:
        for change in entry.changes:
            found.setdefault(change["field"], change.get("old"))
    first = found.get("send_from")
    return (
        found.get("sends_enabled"),
        None if first is None else datetime.fromisoformat(first),
        "send_from" in found,
    )


async def daily_figures(
    session: AsyncSession,
    *,
    station_id: str,
    now: datetime,
    days: int = DEFAULT_DAYS,
    send_from: datetime | None = None,
) -> list[DayFigures]:
    now = now.astimezone(UTC)
    first = now.date() - timedelta(days=days - 1)
    rows = await sent_rows(session, station_id=station_id, first=first, last=now.date())
    periods = await off_periods(
        session, station_id=station_id, until=now, send_from=send_from
    )
    return summarise(rows, now=now, days=days, off_periods=periods)
