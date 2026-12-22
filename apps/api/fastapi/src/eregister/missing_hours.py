"""Missing-hour view of one station (#1309, first slice: the read only).

For each hour the station's observer is expected to report (``manual_hours_utc`` of
the station registry), one status, from what is actually recorded today:

* ``sent``: a SYNOP of that hour was handed to WIS2 within ``deliveries.ON_TIME_MINUTES``.
* ``late``: sent to WIS2 after that. Late still counts as delivered (#4094).
* ``recorded``: a live register SYNOP exists (draft, qc_pending, accepted or
  historical) and was not sent; the hour can still be recovered.
* ``missing``: nothing recorded and nothing sent, and the send deadline has passed.
* ``pending``: nothing yet, and the deadline has not passed.

The send log (``eregister_send``) wins over the register row, so an hour that was sent
reads ``sent`` or ``late``. Rejected and superseded rows are not live, so they do not
count. Nothing here reads ``observations.observations``: no producer writes it yet.
All hours are UTC. Re-sending ("recover") is not part of this slice.
"""

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from typing import Final, Literal

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from src.exceptions import AppException

from . import deliveries

MAX_DAYS: Final = 31
EARLIEST_DAY: Final = date(2000, 1, 1)
#: Register states that are a live record of the hour.
LIVE_STATES: Final = ("draft", "qc_pending", "accepted", "historical")

AGE_REFUSAL: Final = (
    f"Only the last {MAX_DAYS} days can be sent or recovered; this hour is older."
)


def _now() -> datetime:
    return datetime.now(UTC)


def within_window(hour: datetime, *, now: datetime | None = None) -> bool:
    """True when the hour is at most ``MAX_DAYS`` old. A naive time is UTC."""
    moment = hour if hour.tzinfo else hour.replace(tzinfo=UTC)
    return moment >= (now or _now()) - timedelta(days=MAX_DAYS)


def require_within_window(hour: datetime, *, now: datetime | None = None) -> None:
    """Refuse (422) an hour older than the ``MAX_DAYS`` window (#4285).

    The missing-hours view stops at 31 days, so recover and a WIS2 publish do too: a
    permission to send must not reach back across the archive.
    """
    if not within_window(hour, now=now):
        raise AppException(AGE_REFUSAL, 422)


HourStatus = Literal["sent", "late", "recorded", "missing", "pending"]


@dataclass(frozen=True)
class HourFigure:
    hour: datetime
    status: HourStatus
    sent_at: datetime | None
    observation_state: str | None


def _hour(moment: datetime) -> datetime:
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    return moment.astimezone(UTC).replace(minute=0, second=0, microsecond=0)


def hour_figures(
    *,
    expected_hours: Iterable[int],
    sent: Iterable[tuple[datetime, datetime]],
    recorded: Iterable[tuple[datetime, str]],
    now: datetime,
    first: date,
    last: date,
) -> list[HourFigure]:
    """One figure per expected hour of the range, oldest first.

    ``sent`` is ``(observed_at, sent_at)`` of sent WIS2 records, ``recorded`` is
    ``(observed_at, state)`` of live register SYNOP.
    """
    now = now.astimezone(UTC)
    grace = timedelta(minutes=deliveries.ON_TIME_MINUTES)
    first_sent: dict[datetime, datetime] = {}
    for observed_at, sent_at in sent:
        valid = _hour(observed_at)
        when = sent_at.replace(tzinfo=UTC) if sent_at.tzinfo is None else sent_at
        if valid not in first_sent or when < first_sent[valid]:
            first_sent[valid] = when
    states: dict[datetime, str] = {}
    for observed_at, state in recorded:
        # A hand-keyed report in the hour that is further along wins the display.
        states.setdefault(_hour(observed_at), state)
        if state == "accepted":
            states[_hour(observed_at)] = state
    wanted = sorted(set(expected_hours))
    figures: list[HourFigure] = []
    for offset in range((last - first).days + 1):
        start = datetime.combine(first + timedelta(days=offset), time(0), tzinfo=UTC)
        for hour in wanted:
            valid = start + timedelta(hours=hour)
            delivered = first_sent.get(valid)
            held = states.get(valid)
            status: HourStatus
            if delivered is not None:
                status = "sent" if delivered - valid <= grace else "late"
            elif held is not None:
                status = "recorded"
            elif valid + grace <= now:
                status = "missing"
            else:
                status = "pending"
            figures.append(HourFigure(valid, status, delivered, held))
    return figures


async def recorded_rows(
    register: AsyncSession, *, station_id: str, first: date, last: date
) -> list[tuple[datetime, str]]:
    """``(observed_at, state)`` of live register SYNOP of the station in the range."""
    start = datetime.combine(first, time(0), tzinfo=UTC)
    end = datetime.combine(last + timedelta(days=1), time(0), tzinfo=UTC)
    result = await register.execute(
        text(
            "SELECT observed_at, state::text AS state FROM register_observations"
            " WHERE station_id = :station AND kind = 'SYNOP'"
            " AND state::text = ANY(:states)"
            " AND observed_at >= :start AND observed_at < :end"
        ),
        {
            "station": station_id,
            "states": list(LIVE_STATES),
            "start": start,
            "end": end,
        },
    )
    return [(row.observed_at, row.state) for row in result.all()]
