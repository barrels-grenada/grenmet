"""Tells the observer when an hour did not reach WMO's network (#4756).

``sent`` in the send log means that wis2box has the file, not that anybody else has it.
This check looks from outside (``wis2_replay``) and compares what Global Caches hold
with what eRegister approved. It only reads: it never sends, queues, holds or changes an
observation or a send, and takes no lock that a send waits for.

Told, each once per hour, version and reason. ``GRACE`` runs from the later of the hour
and the step before, so an hour approved late at night, or before its time, is not
called missing before it could arrive:

* ``network``: the approved version was handed over (or queued) and no Global Cache
  has it.
* ``unsent``: the version was approved while sending was on, and there is no send row.
  A refusal always leaves a row (``sends._record_refused``), so this is a crash between
  the approval and the hand-over, or a file that could not be made.
* ``draft``: the hour, or its correction, is still not approved.

An hour that was told and is seen later is told once more, to the same people. A look
that fails says nothing about any hour; when it keeps failing, that is told once.

Ours is recognised by content: our own file is encoded again and must agree with the
report in the cache in every element that the wis2box mapping fills, and in the update
sequence number. A report of the same hour from another position is named as a possible
second sender.

Already told elsewhere, so not here: nothing recorded (``gms_sweeps.observation_missing``)
and a send that used every attempt (``gms_sweeps.send_failed``).
"""

import asyncio
import json
import logging
import math
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from functools import cache
from typing import Any, Final, Literal
from uuid import UUID

import httpx
from redis.exceptions import RedisError
from sqlalchemy import bindparam, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.db_io import end_transaction
from src.feature_flags import service as flag_service
from src.notifications import gms, gms_sweeps
from src.notifications.models import Notification
from src.utils.timezones import GRENADA

from . import (
    deliveries,
    gate,
    missing_hours,
    observation_date,
    rules,
    wis2_replay,
)
from .config import wis2box_settings
from .encoders import bufr, encode
from .models import STATUS_QUEUED, STATUS_SENT, TARGET_WIS2, ERegisterSend

logger = logging.getLogger(__name__)

#: Off until the owner creates it, like the missing-hour alert.
FLAG: Final = "eregister-network-seen-alerts"
GRACE: Final = timedelta(minutes=30)
#: The replay keeps about 24 hours; stop before a report leaves it.
WINDOW: Final = timedelta(hours=20)
#: How long looks must fail before that is told: one failed look is not news.
LOOK_FAILING_FOR: Final = timedelta(minutes=20)

NOT_SEEN: Final = "register_hour_not_seen"
SEEN: Final = "register_hour_seen"
LOOK: Final = "wis2_look"
LINK: Final = "/wxproducts/hourly"

_FAILING_KEY: Final = "eregister:network-seen:failing-since"
_FAILING_TTL: Final = 3600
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

Verdict = Literal["seen", "not_seen", "unknown"]
Reason = Literal["network", "unsent", "draft"]


@dataclass(frozen=True)
class Hour:
    """One version of one station hour that should be on the network, or is a draft."""

    observation_id: UUID
    station_id: str
    observed_at: datetime
    correction: bool
    reason: Reason
    handed_at: datetime | None = None
    queued: bool = False
    body: dict[str, Any] = field(default_factory=dict)
    sequence: int = 0

    @property
    def entity_id(self) -> str:
        return f"{self.station_id}:{gate.valid_hour(self.observed_at).isoformat()}"

    @property
    def told_key(self) -> str:
        return (
            f"{gms.OBSERVATION_NOT_ON_NETWORK}:{self.reason}:{self.entity_id}"
            f":{self.observation_id}"
        )

    @property
    def text(self) -> str:
        local = self.observed_at.astimezone(GRENADA).strftime("%d %b %H:%M")
        return f"{gms_sweeps.hour_text(self.observed_at)} ({local} in Grenada)"


@dataclass(frozen=True)
class Look:
    """What one run did; the job commits it and then calls ``remember``."""

    told: int = 0
    seen: tuple[Hour, ...] = ()
    #: The network was asked and gave an answer about every hour.
    complete: bool = False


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
        found.append(Read(report.observed_at, values))
    return found


def _expected(hour: Hour) -> dict[str, Any]:
    """Our own file for the hour, encoded as wis2box encodes it, and read back."""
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


def judge(hour: Hour, reports: Sequence[Read]) -> tuple[Verdict, bool]:
    """Whether our version is in ``reports``, and whether another sender's is.

    CPU-bound; run it off the loop. ``unknown`` when a report of the hour, or our own
    file, cannot be read: that is no proof that the hour is missing.
    """
    try:
        ours = _expected(hour)
    except (bufr.ConversionError, ValueError, KeyError, TypeError) as error:
        logger.warning(
            "eRegister network check could not encode its own report",
            extra={"area": "eregister", "error_type": type(error).__name__},
        )
        return "unknown", False
    unreadable = other_sender = False
    for report in reports:
        theirs = report.values
        if theirs is None:
            if report.observed_at in (None, hour.observed_at):
                unreadable = True
            continue
        if any(ours[name] != theirs[name] for name in _IDENTITY):
            continue
        if not all(
            _close(ours[name], theirs[name], POSITION_TOLERANCE) for name in _POSITION
        ):
            other_sender = True
            continue
        if all(
            _close(ours[name], theirs[name], TOLERANCES.get(name, VALUE_TOLERANCE))
            for name in ours
            if name not in _IDENTITY and name not in _POSITION
        ):
            return "seen", other_sender
    return ("unknown" if unreadable else "not_seen"), other_sender


# --- what should be there ---------------------------------------------------------

_STATION = text(
    "SELECT schedule, manual_hours_utc FROM observations.stations"
    " WHERE station_id = :station AND active AND sends_enabled"
)
_APPROVED = text(
    "SELECT id, observed_at, body, supersedes_id FROM register_observations"
    " WHERE id IN :ids AND kind = 'SYNOP' AND state = 'accepted'"
    " AND observed_at <= :until ORDER BY observed_at"
).bindparams(bindparam("ids", expanding=True))
# ``qc_at`` of an accepted row is the time of its approval.
_APPROVED_SINCE = text(
    "SELECT id, observed_at, supersedes_id FROM register_observations"
    " WHERE station_id = :station AND kind = 'SYNOP' AND state = 'accepted'"
    " AND observed_at <= :until AND qc_at BETWEEN :since AND :until"
    " ORDER BY observed_at"
)
# An hour that also has an approved report is not a draft-only hour. An old hour that is
# entered now was not missed today; an old hour that is corrected now was sent before.
# ``qc_at`` of a draft is the time at which its approval was taken back.
_DRAFTS = text(
    """
    SELECT o.id, o.observed_at, o.supersedes_id FROM register_observations o
    WHERE o.station_id = :station AND o.kind = 'SYNOP'
      AND o.state IN ('draft', 'qc_pending')
      AND o.observed_at <= :until
      AND GREATEST(o.created_at, o.qc_at) BETWEEN :since AND :until
      AND (o.supersedes_id IS NOT NULL OR o.observed_at >= :since)
      AND NOT EXISTS (
        SELECT 1 FROM register_observations a
        WHERE a.station_id = o.station_id AND a.kind = 'SYNOP'
          AND a.state = 'accepted'
          AND date_trunc('hour', a.observed_at, 'UTC')
              = date_trunc('hour', o.observed_at, 'UTC'))
    ORDER BY o.observed_at LIMIT :limit
    """
)


async def _handed_over(
    session: AsyncSession, register: AsyncSession, station: str, now: datetime
) -> list[Hour]:
    """Approved versions that were sent, or queued to be, at least ``GRACE`` ago."""
    since = func.coalesce(ERegisterSend.sent_at, ERegisterSend.created_at)
    sends = {
        row.observation_id: row
        for row in await session.execute(
            select(
                ERegisterSend.observation_id,
                ERegisterSend.status,
                ERegisterSend.detail,
                since.label("handed_at"),
            )
            .where(
                ERegisterSend.station_id == station,
                ERegisterSend.target == TARGET_WIS2,
                ERegisterSend.status.in_((STATUS_SENT, STATUS_QUEUED)),
                since >= gms_sweeps.naive_utc(now - WINDOW),
                since <= gms_sweeps.naive_utc(now - GRACE),
            )
            .order_by(ERegisterSend.created_at)
        )
    }
    if not sends:
        return []
    hours: list[Hour] = []
    approved = await register.execute(
        _APPROVED, {"ids": list(sends), "until": now - GRACE}
    )
    for row in approved.mappings().all():
        send = sends[row["id"]]
        # The same count that ``sends.queue_wis2`` put into the file.
        correction = bool((send.detail or {}).get("correction"))
        ancestors = await gate.ancestors(register, row["id"]) if correction else []
        hours.append(
            Hour(
                observation_id=row["id"],
                station_id=station,
                observed_at=row["observed_at"].astimezone(UTC),
                correction=row["supersedes_id"] is not None,
                reason="network",
                handed_at=send.handed_at.replace(tzinfo=UTC),
                queued=send.status == STATUS_QUEUED,
                body=row["body"] or {},
                sequence=len(ancestors),
            )
        )
    return hours


async def _not_handed_over(
    session: AsyncSession,
    register: AsyncSession,
    station: str,
    station_row: Any,
    now: datetime,
) -> list[Hour]:
    """Approved versions without any send row, and versions that are still a draft.

    Only what could be sent: hours of the observer, inside the window in which an hour
    may still be sent. Sending must have been on: at the approval of an approved version,
    and from the hour itself for a draft.
    """
    periods = await deliveries.off_periods(session, station_id=station, until=now)
    switched_on = max((end for _, end in periods if end is not None), default=None)
    since, until = now - WINDOW, now - GRACE
    approved = (
        (
            await register.execute(
                _APPROVED_SINCE,
                {
                    "station": station,
                    "since": max(since, switched_on or since),
                    "until": until,
                },
            )
        )
        .mappings()
        .all()
    )
    # Any row counts, a refusal too: then somebody, or a rule, decided about the hour.
    has_row = set(
        await session.scalars(
            select(ERegisterSend.observation_id).where(
                ERegisterSend.target == TARGET_WIS2,
                ERegisterSend.observation_id.in_([row["id"] for row in approved]),
            )
        )
    )
    drafts = (
        (
            await register.execute(
                _DRAFTS,
                {
                    "station": station,
                    "since": since,
                    "until": until,
                    "limit": gms_sweeps.MAX_ROWS,
                },
            )
        )
        .mappings()
        .all()
    )
    found: list[tuple[Any, Reason]] = [
        *((row, "unsent") for row in approved if row["id"] not in has_row),
        *((row, "draft") for row in drafts),
    ]
    return [
        Hour(
            observation_id=row["id"],
            station_id=station,
            observed_at=row["observed_at"].astimezone(UTC),
            correction=row["supersedes_id"] is not None,
            reason=reason,
        )
        for row, reason in found
        if (
            reason == "unsent"
            or switched_on is None
            or gate.valid_hour(row["observed_at"]) >= switched_on
        )
        and missing_hours.within_window(row["observed_at"], now=now)
        and gate.official_source(
            station_row["schedule"],
            list(station_row["manual_hours_utc"]),
            row["observed_at"],
        )
        == gate.SOURCE_MANUAL
    ]


async def _due(
    session: AsyncSession, register: AsyncSession, station: str, now: datetime
) -> list[Hour]:
    """Every version that should be on the network by now; none while sending is off.

    Ends both transactions: the caller goes on to ask the network.
    """
    station_row = (
        (await register.execute(_STATION, {"station": station})).mappings().first()
    )
    hours: list[Hour] = []
    if station_row is not None:
        hours = [
            *await _handed_over(session, register, station, now),
            *await _not_handed_over(session, register, station, station_row, now),
        ]
    await end_transaction(session)
    await end_transaction(register)
    return hours


# --- memory between runs ----------------------------------------------------------


async def _to_look_at(
    session: AsyncSession, redis: Any, hours: list[Hour]
) -> list[Hour]:
    """Leave out what an earlier look saw, so a quiet hour costs one request.

    Only a saving: without Redis every hour of the window is looked at again. An hour
    whose last message says that it is missing is always looked at, also when its
    version was seen before: the version stands again after its correction was rejected.
    """
    if redis is None or not hours:
        return hours
    try:
        marks = await redis.mget(
            [f"{_SEEN_KEY}{hour.observation_id}" for hour in hours]
        )
    except RedisError:
        return hours
    open_hours = {entity for entity, _ in _open_alerts(await _alerts(session, hours))}
    await end_transaction(session)
    return [
        hour
        for hour, mark in zip(hours, marks, strict=True)
        if mark is None or hour.entity_id in open_hours
    ]


async def remember(redis: Any, look: Look) -> None:
    """Mark what the look saw. The job calls it after its commit: a crash in between
    looks at the hour again and never loses the message that it arrived."""
    if redis is None or not look.complete:
        return
    try:
        await redis.delete(_FAILING_KEY)
        for hour in look.seen:
            await redis.set(f"{_SEEN_KEY}{hour.observation_id}", "1", ex=_SEEN_TTL)
    except RedisError:
        logger.info("eRegister network check could not store its marks")


async def _failing_since(redis: Any, now: datetime) -> datetime:
    """When this row of failed looks began; ``now`` when that is not known."""
    if redis is None:
        return now
    try:
        await redis.set(_FAILING_KEY, now.isoformat(), nx=True, ex=_FAILING_TTL)
        value = await redis.get(_FAILING_KEY)
        await redis.expire(_FAILING_KEY, _FAILING_TTL)
    except RedisError:
        return now
    if value is None:
        return now
    return datetime.fromisoformat(value.decode() if isinstance(value, bytes) else value)


# --- telling ----------------------------------------------------------------------


def _detail(hour: Hour, other_sender: bool) -> str:
    what = "correction" if hour.correction else "report"
    if hour.reason == "draft":
        text_ = (
            f"The {what} of station {hour.station_id} for {hour.text} is still not"
            " approved, so it was not sent to WMO."
        )
        if hour.correction:
            text_ += " Until it is approved, an earlier report can still be in use."
        return text_
    text_ = f"The approved {what} of station {hour.station_id} for {hour.text}"
    if hour.reason == "unsent":
        return f"{text_} was never handed over for sending. Tell your GMS lead."
    if hour.queued:
        text_ += " is still waiting to be sent and is not on WMO's network."
    else:
        text_ += (
            " was sent, but 30 minutes later it could not be found on WMO's network."
        )
    if other_sender:
        text_ += (
            " Another report of the same hour, not from eRegister, is there:"
            " possibly a second sender."
        )
    return text_


async def _alerts(session: AsyncSession, hours: list[Hour]) -> list[Notification]:
    """What was already told about these hours, oldest first."""
    if not hours:
        return []
    return list(
        await session.scalars(
            select(Notification)
            .where(
                Notification.event_key == gms.OBSERVATION_NOT_ON_NETWORK,
                Notification.entity_type.in_((NOT_SEEN, SEEN)),
                Notification.entity_id.in_({hour.entity_id for hour in hours}),
            )
            .order_by(Notification.created_at)
        )
    )


def _told_key(alert: Notification) -> str:
    """The dedupe key without the recipient that ``notify`` adds."""
    return (alert.dedupe_key or "").rsplit(":", 1)[0]


def _open_alerts(alerts: list[Notification]) -> dict[tuple[str, UUID], str]:
    """(hour, person) -> key of the message, where the last word is "missing"."""
    last = {(str(row.entity_id), row.recipient_user_id): row for row in alerts}
    return {
        who: _told_key(row) for who, row in last.items() if row.entity_type == NOT_SEEN
    }


async def _tell_missing(
    session: AsyncSession, missing: list[tuple[Hour, bool]], now: datetime
) -> int:
    # Any recipient counts: a new person on duty is not told an old hour again.
    already = {
        _told_key(row) for row in await _alerts(session, [hour for hour, _ in missing])
    }
    fresh = [item for item in missing if item[0].told_key not in already]
    if not fresh:
        return 0
    recipients = await gms.duty_or_holders(session, gms.OBSERVER_PERMISSIONS, now=now)
    told = 0
    for hour, other_sender in fresh:
        told += await gms.tell(
            session,
            gms.OBSERVATION_NOT_ON_NETWORK,
            recipients,
            {
                "subject": f"Observation {gms_sweeps.hour_text(hour.observed_at)}"
                " is not on WMO's network",
                "detail": _detail(hour, other_sender),
            },
            link_path=LINK,
            entity_type=NOT_SEEN,
            entity_id=hour.entity_id,
            dedupe_key=hour.told_key,
        )
    return told


async def _tell_back(session: AsyncSession, seen: list[Hour]) -> int:
    """Tell those whose last word about the hour was that it is missing.

    Only people who may still record observations: roles change between two messages.
    """
    open_alerts = _open_alerts(await _alerts(session, seen))
    if not open_alerts:
        return 0
    allowed = await gms.permission_holders(session, gms.OBSERVER_PERMISSIONS)
    told = 0
    for hour in seen:
        waiting: dict[str, set[UUID]] = {}
        for (entity, user), key in open_alerts.items():
            if entity == hour.entity_id and user in allowed:
                waiting.setdefault(key, set()).add(user)
        for key, users in waiting.items():
            told += await gms.tell(
                session,
                gms.OBSERVATION_NOT_ON_NETWORK,
                users,
                {
                    "subject": f"Observation {gms_sweeps.hour_text(hour.observed_at)}"
                    " is now on WMO's network",
                    "detail": f"The report of station {hour.station_id} for {hour.text}"
                    " has arrived. Nothing more to do.",
                },
                link_path=LINK,
                entity_type=SEEN,
                entity_id=hour.entity_id,
                # One answer to each message about the hour.
                dedupe_key=f"{key}:seen",
            )
    return told


async def _tell_could_not_look(
    session: AsyncSession, redis: Any, station: str, reason: str, now: datetime
) -> int:
    since = await _failing_since(redis, now)
    logger.info(
        "eRegister network check could not look",
        extra={"area": "eregister", "error_type": reason},
    )
    if now - since < LOOK_FAILING_FOR:
        return 0
    key = f"{gms.OBSERVATION_NOT_ON_NETWORK}:look:{station}:{since.isoformat()}"
    # Any recipient counts: a new person on duty is not told the same outage again.
    if await session.scalar(
        select(Notification.id)
        .where(
            Notification.event_key == gms.OBSERVATION_NOT_ON_NETWORK,
            Notification.entity_type == LOOK,
            Notification.entity_id == station,
            Notification.dedupe_key.startswith(f"{key}:", autoescape=True),
        )
        .limit(1)
    ):
        return 0
    recipients = await gms.duty_or_holders(session, gms.OBSERVER_PERMISSIONS, now=now)
    return await gms.tell(
        session,
        gms.OBSERVATION_NOT_ON_NETWORK,
        recipients,
        {
            "subject": "Could not look at WMO's network",
            "detail": f"Since {gms_sweeps.hour_text(since)} the check could not read"
            f" WMO's public network. It is not known whether the reports of station"
            f" {station} arrived.",
        },
        link_path=LINK,
        entity_type=LOOK,
        entity_id=station,
        dedupe_key=key,
    )


# --- the run ----------------------------------------------------------------------


def _look_from(hours: list[Hour], now: datetime) -> datetime:
    """The earliest time at which one of the reports can have been published.

    A report may be approved, and so published, up to ``observation_date.AHEAD`` before
    its hour. The source keeps a day.
    """
    earliest = min(
        min(hour.observed_at - observation_date.AHEAD, hour.handed_at or now)
        for hour in hours
    )
    return max(earliest, now - timedelta(hours=24))


def _judge_all(
    hours: list[Hour], reports: list[wis2_replay.CachedReport]
) -> list[tuple[Verdict, bool]]:
    read = read_all(reports)
    return [judge(hour, read) for hour in hours]


async def run(
    *,
    session: AsyncSession,
    register: AsyncSession,
    redis: Any = None,
    client: httpx.AsyncClient | None = None,
    now: datetime | None = None,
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
    missing = [(hour, False) for hour in due if hour.reason != "network"]
    waiting = await _to_look_at(
        session, redis, [hour for hour in due if hour.reason == "network"]
    )
    seen: list[Hour] = []
    failure: str | None = None
    if waiting:
        http = client or wis2_replay.make_client()
        try:
            reports = await wis2_replay.cached_reports(
                http,
                wigos_id=wigos_id,
                topic="cache/"
                + wis2box_settings.WIS2BOX_TOPIC_HIERARCHY.strip("/").removeprefix(
                    "origin/"
                ),
                since=_look_from(waiting, moment),
                now=moment,
            )
        except wis2_replay.ReplayError as error:
            failure = error.reason
        else:
            verdicts = await asyncio.to_thread(_judge_all, waiting, reports)
            for hour, (verdict, other_sender) in zip(waiting, verdicts, strict=True):
                if verdict == "seen":
                    seen.append(hour)
                elif verdict == "not_seen":
                    missing.append((hour, other_sender))
                else:
                    failure = "unreadable_report"
        finally:
            if client is None:
                await http.aclose()
        # A look takes time. Say nothing about a version that was replaced, reopened,
        # changed or sent meanwhile, and nothing at all once sending is off.
        due = await _due(session, register, station, moment)
        if not due:
            return Look()
        missing = [item for item in missing if item[0] in due]
        seen = [hour for hour in seen if hour in due]

    told = await _tell_missing(session, missing, moment)
    told += await _tell_back(session, seen)
    if failure is not None:
        told += await _tell_could_not_look(session, redis, station, failure, moment)
    logger.info("eRegister network check finished", extra={"notified": told})
    return Look(told, tuple(seen), complete=bool(waiting) and failure is None)
