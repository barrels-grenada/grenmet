"""Tells the observer when no report of the station was seen on WMO's network (#4756).

``network_seen`` proves that eRegister's own file arrived, so it has nothing to say while
the station's sending is off. The present routes report the station then, and an hour that
they lose is just as lost. This is the look for that time: for every hour that belongs to
the observer, did a Global Cache announce *any* report of the station, ``GRACE`` after the
hour?

It says what was seen and nothing more. It does not know who sent a report, does not
compare the report with eRegister, and does not need the hour to be recorded there. It
only reads, and it has a flag of its own: the two looks are never on at one time,
because this one stops where sending begins. Only when sending goes off, the hours of the
last ``GRACE`` and one run more are looked at here too: the other look may not have come
to them.

A report may state when the instruments were read (``network_seen.READ_WITHIN``): one of
11:55 or 12:05 is the report of 12. One of 12:37 is read, but it is not.

The station is asked for under the topic of every centre. The present route publishes
under our own (seen on 30 December 2026), but a report under another one is no lost hour.

The source, the retry of a failed look and the message about one are those of
``network_seen``. What was told is read back from the notifications themselves.
"""

import asyncio
import logging
from collections.abc import Awaitable, Callable, Collection, Iterable, Sequence
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any, Final
from uuid import UUID

import httpx
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.db_io import end_transaction
from src.feature_flags import service as flag_service
from src.notifications import gms, gms_sweeps
from src.notifications.models import Notification
from src.utils.timezones import GRENADA

from . import deliveries, gate, network_seen, observation_date, wis2_replay
from .config import wis2box_settings

logger = logging.getLogger(__name__)

#: Off until the owner creates it.
FLAG: Final = "eregister-station-watch-alerts"
#: A report by hand takes longer than a file. With a run every ten minutes, a lost hour
#: is still told within the hour.
GRACE: Final = timedelta(minutes=45)
NOT_SEEN: Final = "station_hour_not_seen"
SEEN: Final = "station_hour_seen"

_HOUR: Final = timedelta(hours=1)
#: How often the job runs.
_RUN: Final = timedelta(minutes=10)
#: A report that cannot be read and states no time may be of an hour up to this long
#: before it was published. An older hour is named: one such report must not hide it.
_LATE: Final = timedelta(hours=2)
#: The whole date: unlike the code of a version, an hour of the day comes back.
_CODE: Final = "%y%m%d%H"

_STATION = text(
    "SELECT schedule, manual_hours_utc FROM observations.stations"
    " WHERE station_id = :station AND active AND NOT sends_enabled"
)


@dataclass(frozen=True)
class Heard:
    """The hours for which the network holds a report, and those it leaves open."""

    hours: frozenset[datetime] = field(default_factory=frozenset)
    unreadable: frozenset[datetime] = field(default_factory=frozenset)
    #: When a report was published that cannot be read and names no hour.
    unplaced: frozenset[datetime] = field(default_factory=frozenset)

    def is_open(self, hour: datetime) -> bool:
        return hour in self.unreadable or any(
            hour <= published < hour + _LATE for published in self.unplaced
        )


def hear(reports: Sequence[wis2_replay.CachedReport], wigos_id: str) -> Heard:
    """Which hours the reports are of, by their content. CPU-bound; run it off the loop.

    The time that a message states is used only for a report that cannot be read, and
    then only to say that its hour is open: an announcement alone is no report.
    """
    hours: set[datetime] = set()
    unreadable: set[datetime] = set()
    unplaced: set[datetime] = set()
    for report in network_seen.read_all(reports):
        time = None if report.values is None else _time_of(report.values, wigos_id)
        if time is not None:
            # A report between two hours is read, and is of neither.
            if (hour := network_seen.hour_of(time)) is not None:
                hours.add(hour)
        elif report.observed_at is not None:
            stated = report.observed_at
            unreadable.add(network_seen.hour_of(stated) or gate.valid_hour(stated))
        elif report.published_at is not None:
            unplaced.add(report.published_at)
    return Heard(frozenset(hours), frozenset(unreadable), frozenset(unplaced))


def _time_of(values: dict[str, Any], wigos_id: str) -> datetime | None:
    """The time of a report of the station; None for another station or no real time."""
    named = "-".join(
        str(values[name])
        for name in ("wsi_series", "wsi_issuer", "wsi_issue_number", "wsi_local")
    )
    return network_seen.time_of(values) if named == wigos_id else None


async def _due(
    session: AsyncSession, register: AsyncSession, station: str, now: datetime
) -> list[datetime]:
    """Every hour of the observer that should be there by now; none while sending is on.

    Hours from ``GRACE`` and one run before sending went off: the older ones belong to
    ``network_seen``, which has looked at them by then unless they were saved or approved
    late. Ends both transactions: the caller goes on to ask the network.
    """
    hours: list[datetime] = []
    row = (await register.execute(_STATION, {"station": station})).first()
    if row is not None:
        periods = await deliveries.off_periods(session, station_id=station, until=now)
        since = max(
            [
                now - network_seen.WINDOW,
                *(off - GRACE - _RUN for off, on in periods if on is None),
            ]
        )
        hour = gate.valid_hour(since)
        while hour + GRACE <= now:
            if hour >= since and (
                gate.official_source(row.schedule, list(row.manual_hours_utc), hour)
                == gate.SOURCE_MANUAL
            ):
                hours.append(hour)
            hour += _HOUR
    await end_transaction(session)
    await end_transaction(register)
    return hours


def _named(hours: Iterable[datetime]) -> str:
    return network_seen.listed(
        [f"{hour:%H} ({hour.astimezone(GRENADA):%H:%M})" for hour in hours]
    )


def _title(words: str, hours: Iterable[datetime]) -> str:
    return f"{words}: {network_seen.listed([f'{hour:%H}' for hour in hours])} UTC"


def _missing_detail(station: str, hours: Sequence[datetime]) -> str:
    """Full sentences: the bell and the email show no line breaks."""
    return (
        f"Station {station}, hours in UTC (Grenada time). No readable report from any"
        f" sender was seen for {_named(hours)}. The public copy may have a gap. Check that each"
        " report was sent the way it is sent today, then tell your GMS lead."
    )


async def _tell(
    session: AsyncSession,
    station: str,
    missing: Sequence[datetime],
    seen: Collection[datetime],
    now: datetime,
) -> int:
    """One message for the hours not told before, and one for those that arrived since.

    Two runs at once take turns here, until the first one has saved its messages: the
    second then reads them, and names no hour again.
    """
    await session.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": f"eregister-station-watch:{station}"},
    )
    alerts = await session.scalars(
        select(Notification).where(
            Notification.event_key == gms.OBSERVATION_NOT_ON_NETWORK,
            Notification.entity_id == station,
            Notification.entity_type.in_((NOT_SEEN, SEEN)),
            Notification.created_at >= gms_sweeps.naive_utc(now - timedelta(days=1)),
        )
    )
    #: kind -> person -> the hours in their messages
    told: dict[str, dict[UUID, set[str]]] = {NOT_SEEN: {}, SEEN: {}}
    for alert in alerts:
        told[alert.entity_type or ""].setdefault(alert.recipient_user_id, set()).update(
            network_seen.codes_of(alert)
        )

    messages: list[tuple[set[UUID], str, str, str, list[datetime]]] = []
    # Any recipient counts: a new person on duty is not told an old hour again.
    already = set[str]().union(*told[NOT_SEEN].values())
    if fresh := [hour for hour in missing if f"{hour:{_CODE}}" not in already]:
        duty = await gms.duty_or_holders(session, gms.OBSERVER_PERMISSIONS, now=now)
        title = _title("No report seen on WMO's network", fresh)
        messages.append((duty, title, _missing_detail(station, fresh), NOT_SEEN, fresh))
    if seen and told[NOT_SEEN]:
        # Only those who were told that it was missing, and who may still record.
        for user in await gms.permission_holders(session, gms.OBSERVER_PERMISSIONS):
            waiting = told[NOT_SEEN].get(user, set()) - told[SEEN].get(user, set())
            arrived = sorted(hour for hour in seen if f"{hour:{_CODE}}" in waiting)
            if arrived:
                title = _title("Now on WMO's network", arrived)
                detail = (
                    f"A report of station {station} was seen for each of these hours."
                    " It was not compared with eRegister."
                )
                messages.append(({user}, title, detail, SEEN, arrived))
    count = 0
    for users, title, detail, kind, hours in messages:
        prefix = "watch" if kind == NOT_SEEN else "watch-seen"
        count += await gms.tell(
            session,
            gms.OBSERVATION_NOT_ON_NETWORK,
            users,
            {"subject": title, "detail": detail},
            link_path=network_seen.LINK,
            entity_type=kind,
            entity_id=station,
            dedupe_key=f"{prefix}:{','.join(f'{hour:{_CODE}}' for hour in hours)}",
            recipients_only=kind == SEEN,
        )
    return count


async def run(
    *,
    session: AsyncSession,
    register: AsyncSession,
    client: httpx.AsyncClient | None = None,
    now: datetime | None = None,
    pause: Callable[[float], Awaitable[None]] = asyncio.sleep,
) -> int:
    """One look. The messages are staged; the job commits them.

    It needs no wis2box target: nothing of ours is expected on the network. No database
    transaction is open while the network is read.
    """
    if not await flag_service.is_enabled(session, FLAG):
        return 0
    moment = gms_sweeps.utc_moment(now)
    wigos_id = wis2box_settings.WIS2BOX_WIGOS_ID
    station = wigos_id.rsplit("-", 1)[-1]
    due = await _due(session, register, station, moment)
    if not due:
        return 0
    heard = Heard()
    failures: set[str] = set()
    http = client or wis2_replay.make_client()
    try:
        # A report can be published this long before its hour.
        reports = await network_seen.read_source(
            http, wigos_id, due[0] - observation_date.AHEAD, now, pause, any_centre=True
        )
    except wis2_replay.ReplayError as error:
        failures.add("source")
        logger.info(
            "eRegister station watch could not read the source",
            extra={"area": "eregister", "error_type": error.reason},
        )
    else:
        heard = await asyncio.to_thread(hear, reports, wigos_id)
    finally:
        if client is None:
            await http.aclose()
    # A look takes time. Say nothing about an hour that is not this look's any more.
    moment = gms_sweeps.utc_moment(now)
    still = set(await _due(session, register, station, moment))
    due = [hour for hour in due if hour in still]
    # Read the flag itself, not the copy of up to 30 seconds ago: off means no message.
    flag_service.clear_cache()
    if not due or not await flag_service.is_enabled(session, FLAG):
        return 0
    absent = [hour for hour in due if hour not in heard.hours]
    if any(heard.is_open(hour) for hour in absent):
        failures.add("unreadable_report")
    # A failed look proves nothing about any hour.
    missing = (
        [] if "source" in failures else [h for h in absent if not heard.is_open(h)]
    )
    told = await _tell(session, station, missing, heard.hours & still, moment)
    told += await network_seen.tell_failures(session, station, failures, moment)
    logger.info("eRegister station watch finished", extra={"notified": told})
    return told
