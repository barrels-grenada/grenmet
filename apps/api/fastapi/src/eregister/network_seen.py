"""Tells the observer when an hour was not seen on WMO's network (#4756).

``sent`` in the send log means that wis2box has the file, not that anybody else has it.
This check looks from outside (``wis2_replay``) and compares what Global Caches hold
with what eRegister approved. It only reads: it never sends, queues, holds or changes an
observation or a send, and takes no lock that a send waits for.

One rule decides what should be there (``_due``). While the station's sending is on, the
newest version of every hour of the observer is expected on the network ``GRACE`` after
the latest of the hour, its last save and its approval. An approved version that is not
there is told as not seen; a version that still waits for approval is told as that. An
hour from before the last switch-on is not looked at: whoever turns the switch is there
and looks. The send log words the message and gives a new send its own ``GRACE``
(``Hour.is_overdue``); ``gms_sweeps.send_failed`` may tell about the same failed send.

One message names every hour that a run finds, and one names the hours that arrived
since. A version is told once for each thing that is wrong with it: not approved, no
send, waiting, failed, or sent and not seen. A failed look is tried once more. Each kind
of failure is reported once a day. What was told is read back from the notifications
themselves (``codes_of``).

Ours is recognised by content: our own file is encoded again and must agree with the
report in the cache in every element that the wis2box mapping fills, and in the update
sequence number. A report of the same hour from another position is named as a possible
second sender.

Nothing recorded at all is told elsewhere (``gms_sweeps.observation_missing``).
"""

import asyncio
import json
import logging
import math
from collections.abc import Awaitable, Callable, Collection, Iterable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from functools import cache
from typing import Any, Final, Literal
from uuid import UUID

import httpx
from redis.exceptions import RedisError
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.db_io import end_transaction
from src.feature_flags import service as flag_service
from src.notifications import gms, gms_sweeps
from src.notifications.models import Notification
from src.utils.retry_state import is_exhausted
from src.utils.timezones import GRENADA

from . import (
    deliveries,
    gate,
    observation_date,
    rules,
    value_types,
    wis2_replay,
)
from .config import wis2box_settings
from .encoders import bufr, encode
from .models import STATUS_QUEUED, STATUS_SENT, TARGET_WIS2, ERegisterSend

logger = logging.getLogger(__name__)

#: Off until the owner creates it, like the missing-hour alert.
FLAG: Final = "eregister-network-seen-alerts"
GRACE: Final = timedelta(minutes=30)
#: Seconds before a failed look is tried again. The time limit of the job
#: (``register``) has to hold two looks and this pause.
PAUSE: Final = 60
#: The replay keeps about 24 hours; stop before a report leaves it.
WINDOW: Final = timedelta(hours=20)
NOT_SEEN: Final = "register_hour_not_seen"
SEEN: Final = "register_hour_seen"
LOOK: Final = "wis2_look"
LINK: Final = "/wxproducts/hourly"

_SEEN_KEY: Final = "eregister:network-seen:seen:"
_SEEN_TTL: Final = 24 * 3600

#: BUFR stores a position to 0.00001 degree. The present route reports another position.
POSITION_TOLERANCE: Final = 0.0005
VALUE_TOLERANCE: Final = 0.001
#: Eighths become whole percents, and 37.5 can be rounded either way.
TOLERANCES: Final = {"cloud_cover_tot": 1.0}
_IDENTITY: Final = (
    "wsi_series",
    "wsi_issuer",
    "wsi_issue_number",
    "wsi_local",
    "year",
    "month",
    "day",
    "hour",
    "minute",
)
_POSITION: Final = ("latitude", "longitude")
_WIGOS: Final = _IDENTITY[:4]
_TIME: Final = _IDENTITY[4:]
#: A report states the time at which the barometer was read. Up to this far from the hour,
#: before or after, it is the report of the hour (WMO-No. 306, B/C 1.2.2 and 1.2.2.1).
READ_WITHIN: Final = timedelta(minutes=10)

#: What else the network holds for an hour of ours: a report from another ``position``,
#: which is not ours, or one from ours with other ``values``. The second can be an
#: earlier version of our own.
Other = Literal["position", "values"]

#: The last two say that this look proves nothing about the hour.
Verdict = Literal["seen", "not_seen", "unreadable_report", "own_report"]

Handover = Literal["none", "queued", "failed", "done"]
#: One letter for each, so that no message hides the one after it; ``d`` is a draft.
_STEPS: Final[dict[Handover, str]] = {
    "none": "n",
    "queued": "q",
    "failed": "f",
    "done": "s",
}


@dataclass(frozen=True)
class Hour:
    """The newest version of one station hour, which should be on the network by now."""

    observation_id: UUID
    station_id: str
    observed_at: datetime
    #: The last save or decision. The same version can be reopened and edited.
    changed_at: datetime
    correction: bool
    approved: bool
    body: object
    sequence: int = 0
    #: For the words of the message, and for its letter in ``code``.
    handover: Handover = "none"
    #: When the newest send was queued, or handed to wis2box. None for a failed one:
    #: nothing more is coming.
    sent_from: datetime | None = None

    @property
    def code(self) -> str:
        """Day and hour, what is wrong, and the version; see ``codes_of``."""
        step = _STEPS[self.handover] if self.approved else "d"
        hour = gate.valid_hour(self.observed_at)
        return f"{hour:%d%H}{step}{self.observation_id.hex[:6]}"

    def is_overdue(self, now: datetime) -> bool:
        """Whether a missing report may be told: a new send has ``GRACE`` of its own.

        The hour is looked at meanwhile, so that its arrival is told without delay.
        """
        return self.sent_from is None or self.sent_from + GRACE <= now

    @property
    def seen_mark(self) -> str:
        return f"{_SEEN_KEY}{self.observation_id}:{self.changed_at.isoformat()}"


@dataclass(frozen=True)
class Look:
    """What one run did; the job commits it and then calls ``remember``."""

    told: int = 0
    seen: tuple[Hour, ...] = ()


# --- content --------------------------------------------------------------------


@cache
def mapped_elements() -> dict[str, str]:
    """Name -> BUFR element, from the mapping the publisher's file goes through.

    One list for both: a new field of the file is compared without a change here. The
    name is the column; a column that fills several elements has one name for each.
    """
    mapping = json.loads(bufr.TEMPLATE_PATH.read_text(encoding="utf-8"))
    elements: dict[str, str] = {}
    for entry in mapping["data"]:
        if str(entry.get("value", "")).startswith("data:"):
            column, key = entry["value"].removeprefix("data:"), entry["eccodes_key"]
            elements[f"{column} {key}" if column in elements else column] = key
    return elements


def read_report(message: bytes) -> dict[str, Any]:
    """Every mapped element of a report by its name; a missing one is None.

    Untrusted input: the header is checked before the data section is unpacked.
    """
    ec = bufr._eccodes()
    try:
        handle = ec.codes_new_from_message(message)
    except ec.CodesInternalError as error:
        raise bufr.ConversionError("not a BUFR message") from error
    if handle is None:
        raise bufr.ConversionError("not a BUFR message")
    try:
        if (
            ec.codes_get(handle, "edition") != bufr.EXPECTED_EDITION
            or ec.codes_get(handle, "numberOfSubsets") != bufr.EXPECTED_SUBSETS
        ):
            raise bufr.ConversionError("another edition, or not one report")
        values: dict[str, Any] = {
            encode.UPDATE_SEQUENCE_COLUMN: ec.codes_get(handle, "updateSequenceNumber")
        }
        ec.codes_set(handle, "unpack", 1)
        for name, key in mapped_elements().items():
            present = ec.codes_is_defined(handle, key) and not ec.codes_is_missing(
                handle, key
            )
            values[name] = ec.codes_get(handle, key) if present else None
    except ec.CodesInternalError as error:
        raise bufr.ConversionError("the message could not be read") from error
    finally:
        ec.codes_release(handle)
    if any(values[name] is None for name in (*_IDENTITY, *_POSITION)):
        raise bufr.ConversionError("no identity, time or position")
    return values


@dataclass(frozen=True)
class Read:
    """One cache message after decoding. ``values`` is None when it is unreadable."""

    observed_at: datetime | None
    values: dict[str, Any] | None
    published_at: datetime | None = None


def read_all(reports: Sequence[wis2_replay.CachedReport]) -> list[Read]:
    """Decode every report once, whatever number of hours waits for it."""
    found: list[Read] = []
    for report in reports:
        values = None
        if report.bufr is not None:
            try:
                values = read_report(report.bufr)
            except bufr.ConversionError, ValueError, TypeError:
                values = None
        found.append(Read(report.observed_at, values, report.published_at))
    return found


def _expected(hour: Hour) -> dict[str, Any]:
    """Our own file for the hour, encoded as wis2box encodes it, and read back."""
    if not isinstance(hour.body, dict) or value_types.check(hour.body):
        raise ValueError("a value of the wrong type is refused when it is sent, too")
    workbook = encode.workbook_from_body(hour.body)
    _, decoded = rules.validate_synop(workbook, recompute=False)
    row = encode.wis2_row(
        workbook,
        decoded,
        hour.observed_at,
        wis2box_settings,
        update_sequence=hour.sequence,
    )
    return read_report(bufr.to_bufr(encode.wis2_csv(row)))


def _close(ours: Any, theirs: Any, tolerance: float) -> bool:
    if ours is None or theirs is None:
        return ours is theirs
    return math.isclose(float(ours), float(theirs), rel_tol=0, abs_tol=tolerance)


def time_of(values: dict[str, Any]) -> datetime | None:
    """The time that a report states; None when there is no such time."""
    try:
        year, month, day, hour, minute = (values[name] for name in _TIME)
        return datetime(year, month, day, hour, minute, tzinfo=UTC)
    except ValueError, TypeError, OverflowError:
        return None


def hour_of(moment: datetime) -> datetime | None:
    """The full hour that a report of this time is for; None between two hours."""
    hour = gate.valid_hour(moment + READ_WITHIN)
    return hour if abs(moment - hour) <= READ_WITHIN else None


def _is_of(moment: datetime, our_time: datetime | None) -> bool:
    """Whether a report of this time is for the hour that our report states."""
    return our_time in (moment, hour_of(moment))


def judge(hour: Hour, reports: Sequence[Read]) -> tuple[Verdict, Other | None]:
    """Whether our version is in ``reports``, and what other report of the hour is.

    CPU-bound; run it off the loop. A report of the hour, or a file of our own, that
    cannot be read is no proof that the hour is missing.
    """
    try:
        ours = _expected(hour)
    except (bufr.ConversionError, ValueError, LookupError, TypeError) as error:
        logger.warning(
            "eRegister network check could not encode its own report",
            extra={"area": "eregister", "error_type": type(error).__name__},
        )
        return "own_report", None
    our_time = time_of(ours)
    unreadable = False
    other: Other | None = None
    for report in reports:
        theirs = report.values
        if theirs is None:
            if report.observed_at is None or _is_of(report.observed_at, our_time):
                unreadable = True
            continue
        time = time_of(theirs)
        if (
            time is None
            or not _is_of(time, our_time)
            or any(ours[name] != theirs[name] for name in _WIGOS)
        ):
            continue
        if not all(
            _close(ours[name], theirs[name], POSITION_TOLERANCE) for name in _POSITION
        ):
            other = "position"
            continue
        # Ours states exactly the time in eRegister.
        if time == our_time and all(
            _close(ours[name], theirs[name], TOLERANCES.get(name, VALUE_TOLERANCE))
            for name in ours
            if name not in _IDENTITY and name not in _POSITION
        ):
            return "seen", other
        other = other or "values"
    return ("unreadable_report" if unreadable else "not_seen"), other


# --- what should be there ---------------------------------------------------------

_STATION = text(
    "SELECT schedule, manual_hours_utc FROM observations.stations"
    " WHERE station_id = :station AND active AND sends_enabled"
)
# One row for each hour, so a limit is not needed. A newest version that is not due yet
# does not bring back the one before it. ``qc_at`` is the time of the last decision;
# without one, the last save counts.
_NEWEST = text(
    """
    SELECT * FROM (
      SELECT DISTINCT ON (date_trunc('hour', observed_at, 'UTC'))
        id, observed_at, supersedes_id, body, state = 'accepted' AS approved,
        COALESCE(qc_at, updated_at) AS decided_at,
        GREATEST(updated_at, qc_at) AS changed_at
      FROM register_observations
      WHERE station_id = :station AND kind = 'SYNOP' AND observed_at >= :since
        AND state IN ('accepted', 'draft', 'qc_pending')
      ORDER BY date_trunc('hour', observed_at, 'UTC'), created_at DESC
    ) newest
    WHERE GREATEST(observed_at, changed_at) <= :until ORDER BY observed_at
    """
)


async def _due(
    session: AsyncSession, register: AsyncSession, station: str, now: datetime
) -> list[Hour]:
    """Every version that should be on the network by now; none while sending is off.

    Ends both transactions: the caller goes on to ask the network.
    """
    hours: list[Hour] = []
    station_row = (await register.execute(_STATION, {"station": station})).first()
    if station_row is not None:
        periods = await deliveries.off_periods(session, station_id=station, until=now)
        since = max([now - WINDOW, *(end for _, end in periods if end is not None)])
        newest = await register.execute(
            _NEWEST, {"station": station, "since": since, "until": now - GRACE}
        )
        rows = [
            row
            for row in newest.all()
            if gate.official_source(
                station_row.schedule,
                list(station_row.manual_hours_utc),
                row.observed_at,
            )
            == gate.SOURCE_MANUAL
        ]
        sends = {
            send.observation_id: send
            for send in await session.scalars(
                select(ERegisterSend)
                .where(
                    ERegisterSend.target == TARGET_WIS2,
                    ERegisterSend.observation_id.in_([row.id for row in rows]),
                )
                .order_by(ERegisterSend.created_at)
            )
        }
        hours = [await _hour(register, station, row, sends.get(row.id)) for row in rows]
    await end_transaction(session)
    await end_transaction(register)
    return hours


async def _hour(
    register: AsyncSession, station: str, row: Any, send: ERegisterSend | None
) -> Hour:
    """The version of ``row``. ``send`` is its newest send: one that ended before the
    approval says nothing about what was approved."""
    handover: Handover = "none"
    sent_from: datetime | None = None
    if send is not None and send.status == STATUS_QUEUED:
        handover, sent_from = "queued", send.created_at
    elif (
        send is not None
        and row.approved
        and send.updated_at.replace(tzinfo=UTC) >= row.decided_at
    ):
        handover = "failed"
        if send.status == STATUS_SENT:
            handover, sent_from = "done", send.sent_at or send.updated_at
    # The number that ``sends.queue_wis2`` put into the file: a correction of a version
    # that never went out is a first report.
    numbered = row.supersedes_id is not None and (
        send is None or send.detail.get("correction", True)
    )
    return Hour(
        observation_id=row.id,
        station_id=station,
        observed_at=row.observed_at.astimezone(UTC),
        changed_at=row.changed_at.astimezone(UTC),
        correction=row.supersedes_id is not None,
        approved=row.approved,
        body=row.body,
        sequence=len(await gate.ancestors(register, row.id)) if numbered else 0,
        handover=handover,
        sent_from=None if sent_from is None else sent_from.replace(tzinfo=UTC),
    )


# --- memory between runs ----------------------------------------------------------


async def _to_look_at(redis: Any, hours: list[Hour]) -> list[Hour]:
    """Leave out what an earlier look saw, so a quiet hour costs one request.

    Only a saving: without Redis every hour of the window is looked at again.
    """
    if redis is None or not hours:
        return hours
    try:
        marks = await redis.mget([hour.seen_mark for hour in hours])
    except RedisError:
        return hours
    return [hour for hour, mark in zip(hours, marks, strict=True) if mark is None]


async def remember(redis: Any, look: Look) -> None:
    """Mark what the look saw. The job calls it after its commit: a crash in between
    looks at the hour again and never loses the message that it arrived."""
    if redis is None:
        return
    try:
        for hour in look.seen:
            await redis.set(hour.seen_mark, "1", ex=_SEEN_TTL)
    except RedisError:
        logger.info("eRegister network check could not store its marks")


# --- telling ----------------------------------------------------------------------


#: What is wrong with a version -> the sentence before the hours that share it.
_WORDS: Final = {
    "draft": "Still not approved, so not sent:",
    "queued": "Approved and still waiting to be sent:",
    "done": "Sent, but not seen on the network:",
    "failed": "The send failed:",
    "none": "Approved, but no send record since:",
}


def listed(names: list[str]) -> str:
    return " and ".join([", ".join(names[:-1]), names[-1]] if names[1:] else names)


def _utc_hours(hours: Iterable[Hour]) -> str:
    return listed([f"{hour.observed_at:%H}" for hour in hours]) + " UTC"


def _detail(station: str, missing: list[tuple[Hour, Other | None]]) -> str:
    """At most 1000 characters are kept, also for the 21 hours that a window can touch.

    Full sentences: the bell and the email show no line breaks.
    """
    parts = [f"Station {station}, hours in UTC (Grenada time)."]
    for kind, words in _WORDS.items():
        names = [
            f"{hour.observed_at:%H} ({hour.observed_at.astimezone(GRENADA):%H:%M}"
            + (", correction)" if hour.correction else ")")
            for hour, _ in missing
            if (hour.handover if hour.approved else "draft") == kind
        ]
        if names:
            parts.append(f"{words} {listed(names)}.")
    if others := [(hour, other) for hour, other in missing if other]:
        # One sentence for both kinds: two lists of hours would not fit.
        hours = _utc_hours(hour for hour, _ in others)
        parts.append(
            f"Another report, not from eRegister, is there for {hours}:"
            " possibly a second sender."
            if all(other == "position" for _, other in others)
            else f"A different report is there for {hours}:"
            " an earlier version or a second sender."
        )
    if any(hour.approved for hour, _ in missing):
        parts.append(
            "The public copy may have a gap. Check if the register shows each hour "
            "as sent, then tell your GMS lead."
        )
    return " ".join(parts)


def codes_of(alert: Notification) -> list[str]:
    """The ``Hour.code`` of every version in the message: they are its dedupe key.

    A message that the hour arrived has the code it answers, in capitals. The key has
    room for the 21 hours that a window can touch.
    """
    return (alert.dedupe_key or "").split(":")[1].split(",")


async def _tell(
    session: AsyncSession,
    station: str,
    missing: list[tuple[Hour, Other | None]],
    seen: list[Hour],
    failures: Collection[str],
    now: datetime,
) -> int:
    """At most one message of each kind to one person."""
    alerts = await session.scalars(
        select(Notification)
        .where(
            Notification.event_key == gms.OBSERVATION_NOT_ON_NETWORK,
            Notification.entity_id == station,
            # ``station_watch`` tells with the same event, in codes of its own.
            Notification.entity_type.in_((NOT_SEEN, SEEN, LOOK)),
            Notification.created_at >= gms_sweeps.naive_utc(now - timedelta(days=1)),
        )
        .order_by(Notification.created_at)
    )
    #: person -> day and hour -> the last word about it
    last: dict[UUID, dict[str, str]] = {}
    already: set[str] = set()
    for alert in alerts:
        for code in codes_of(alert):
            if alert.entity_type != LOOK:
                last.setdefault(alert.recipient_user_id, {})[code[:4]] = code
            already.add(code)

    messages: list[tuple[set[UUID], str, str, str, str]] = []
    # Any recipient counts: a new person on duty is not told an old hour again.
    fresh = [item for item in missing if item[0].code not in already]
    today = f"{now.astimezone(GRENADA):%Y-%m-%d}"
    new_failures = {
        kind: f"{today}-{kind}"
        for kind in sorted(failures)
        if f"{today}-{kind}" not in already
    }
    if fresh or new_failures:
        duty = await gms.duty_or_holders(session, gms.OBSERVER_PERMISSIONS, now=now)
        if fresh:
            fresh.sort(key=lambda item: item[0].observed_at)
            title = f"Not seen on WMO's network: {_utc_hours(h for h, _ in fresh)}"
            key = ",".join(hour.code for hour, _ in fresh)
            messages.append((duty, title, _detail(station, fresh), NOT_SEEN, key))
        for failure, key in new_failures.items():
            if failure == "unreadable_report":
                title = "Could not read a public report"
                detail = "The check could not read a report in the public copy."
            elif failure == "own_report":
                title = "Could not compare an approved report"
                detail = (
                    "An approved report could not be made into a WMO message, so it"
                    " could not be compared. Tell your GMS lead."
                )
            else:
                title = "Could not look at WMO's network"
                detail = "The check could not read WMO's public network."
            detail += f" It is not known whether every report of {station} arrived."
            messages.append((duty, title, detail, LOOK, key))
    if seen and last:
        # Only those whose last word was "not seen", and who may still record.
        for user in await gms.permission_holders(session, gms.OBSERVER_PERMISSIONS):
            codes = [last.get(user, {}).get(hour.code[:4], "") for hour in seen]
            arrived = [
                (hour, code.upper())
                for hour, code in zip(seen, codes, strict=True)
                if code != code.upper()
            ]
            if arrived:
                title = f"Now on WMO's network: {_utc_hours(h for h, _ in arrived)}"
                detail = f"These reports of station {station} have arrived."
                key = ",".join(code for _, code in arrived)
                messages.append(({user}, title, detail, SEEN, key))
    told = 0
    for users, title, detail, kind, key in messages:
        told += await gms.tell(
            session,
            gms.OBSERVATION_NOT_ON_NETWORK,
            users,
            {"subject": title, "detail": detail},
            link_path=LINK,
            entity_type=kind,
            entity_id=station,
            dedupe_key=f"wis2:{key}",
            recipients_only=kind == SEEN,
        )
    return told


async def tell_failures(
    session: AsyncSession, station: str, failures: Collection[str], now: datetime
) -> int:
    """Say once a day for each kind that a look proved nothing; also for
    ``station_watch``, so one outage is told once whichever look meets it."""
    return await _tell(session, station, [], [], failures, now)


# --- the run ----------------------------------------------------------------------


def _judge_all(
    hours: list[Hour], reports: list[wis2_replay.CachedReport]
) -> list[tuple[Verdict, Other | None]]:
    read = read_all(reports)
    return [judge(hour, read) for hour in hours]


async def read_source(
    http: httpx.AsyncClient,
    wigos_id: str,
    since: datetime,
    now: datetime | None,
    pause: Callable[[float], Awaitable[None]],
    *,
    any_centre: bool = False,
) -> list[wis2_replay.CachedReport]:
    """The reports in the caches: those under our own topic, or those of every centre."""
    topic = wis2box_settings.WIS2BOX_TOPIC_HIERARCHY.strip("/").removeprefix("origin/")
    attempts = 0
    while True:
        try:
            return await wis2_replay.cached_reports(
                http,
                wigos_id=wigos_id,
                topic=None if any_centre else f"cache/{topic}",
                since=since,
                now=gms_sweeps.utc_moment(now),
            )
        except wis2_replay.ReplayError:
            attempts += 1
            if is_exhausted(attempts, 2):
                raise
            await pause(PAUSE)


async def run(
    *,
    session: AsyncSession,
    register: AsyncSession,
    redis: Any = None,
    client: httpx.AsyncClient | None = None,
    now: datetime | None = None,
    pause: Callable[[float], Awaitable[None]] = asyncio.sleep,
) -> Look:
    """One look. The messages are staged; the job commits them.

    No database transaction is open while the network is read, and nothing is asked of
    the network when no hour waits for proof.
    """
    if wis2box_settings.sink is None:
        return Look()
    if not await flag_service.is_enabled(session, FLAG):
        return Look()
    moment = gms_sweeps.utc_moment(now)
    wigos_id = wis2box_settings.WIS2BOX_WIGOS_ID
    station = wigos_id.rsplit("-", 1)[-1]
    due = await _due(session, register, station, moment)
    missing: list[tuple[Hour, Other | None]] = [
        (hour, None) for hour in due if not hour.approved
    ]
    waiting = await _to_look_at(redis, [hour for hour in due if hour.approved])
    seen: list[Hour] = []
    #: The hours that this look proves nothing about, each with the kind of failure.
    unknown: list[tuple[Hour, str]] = []
    if waiting:
        http = client or wis2_replay.make_client()
        try:
            # A report can be approved and published this long before its hour.
            since = min(hour.observed_at for hour in waiting) - observation_date.AHEAD
            reports = await read_source(http, wigos_id, since, now, pause)
        except wis2_replay.ReplayError as error:
            # One kind for the reader, whatever way the source fails in.
            unknown = [(hour, "source") for hour in waiting]
            logger.info(
                "eRegister network check could not read the source",
                extra={"area": "eregister", "error_type": error.reason},
            )
        else:
            verdicts = await asyncio.to_thread(_judge_all, waiting, reports)
            for hour, (verdict, other) in zip(waiting, verdicts, strict=True):
                if verdict == "seen":
                    seen.append(hour)
                elif verdict == "not_seen":
                    if hour.is_overdue(moment):
                        missing.append((hour, other))
                else:
                    unknown.append((hour, verdict))
        finally:
            if client is None:
                await http.aclose()
        # A look takes time. Say nothing about a version that was replaced, reopened,
        # changed or sent meanwhile, and nothing at all once sending is off.
        moment = gms_sweeps.utc_moment(now)
        due = await _due(session, register, station, moment)
        if not due or not await flag_service.is_enabled(session, FLAG):
            return Look()
        missing = [item for item in missing if item[0] in due]
        seen = [hour for hour in seen if hour in due]

    failures = {kind for hour, kind in unknown if hour in due}
    for failure in failures:
        logger.info(
            "eRegister network check could not look",
            extra={"area": "eregister", "error_type": failure},
        )
    told = await _tell(session, station, missing, seen, failures, moment)
    logger.info("eRegister network check finished", extra={"notified": told})
    return Look(told, tuple(seen))
