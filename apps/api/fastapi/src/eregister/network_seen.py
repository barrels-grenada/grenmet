"""Tells the observer when an hour did not reach WMO's network (#4756).

``sent`` in the send log means that wis2box has the file, not that anybody else has it.
This check looks from outside (``wis2_replay``) and compares what Global Caches hold
with what eRegister approved. It only reads: it never sends, queues, holds or changes an
observation or a send, and takes no lock that a send waits for.

Told, each once per hour, version and reason:

* ``network``: the approved version was handed over (or queued) ``GRACE`` ago and no
  Global Cache has it. The time runs from the hand-over, not from the hour, so an hour
  that is approved late at night is not called missing before it could arrive.
* ``draft``: the hour, or its correction, is still not approved after ``GRACE``.

An hour that was told and is seen later is told once more, to the same people. A look
that fails says nothing about any hour; when it keeps failing, that is told once.

Ours is recognised by content: our own file is encoded again and must agree with the
report in the cache in identity, time, position, values and update sequence number. A
report of the same hour from another position is named as a possible second sender.

Already told elsewhere, so not here: nothing recorded (``gms_sweeps.observation_missing``)
and a send that used every attempt (``gms_sweeps.send_failed``).
"""

import asyncio
import logging
import math
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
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

from . import deliveries, gate, rules, wis2_replay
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
_IDENTITY: Final = (*bufr.IDENTITY_KEYS, *bufr.TIME_KEYS)
_POSITION: Final = ("latitude", "longitude")

Verdict = Literal["seen", "not_seen", "unknown"]


@dataclass(frozen=True)
class Hour:
    """One version of one station hour that should be on the network, or is a draft."""

    observation_id: UUID
    station_id: str
    observed_at: datetime
    correction: bool
    reason: Literal["network", "draft"]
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


# --- content --------------------------------------------------------------------


def read_report(message: bytes) -> dict[str, Any]:
    """What identifies a report: ``bufr.decode`` plus the position."""
    values = bufr.decode(message)
    ec = bufr._eccodes()
    handle = ec.codes_new_from_message(message)
    try:
        ec.codes_set(handle, "unpack", 1)
        for key in _POSITION:
            values[key] = float(ec.codes_get(handle, key))
    except ec.CodesInternalError as error:
        raise bufr.ConversionError("the message has no position") from error
    finally:
        ec.codes_release(handle)
    return values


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


def judge(
    hour: Hour, reports: Sequence[wis2_replay.CachedReport]
) -> tuple[Verdict, bool]:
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
        try:
            if report.bufr is None:
                raise bufr.ConversionError("no report in the message")
            theirs = read_report(report.bufr)
        except bufr.ConversionError, ValueError, TypeError:
            if report.observed_at in (None, hour.observed_at):
                unreadable = True
            continue
        if any(ours[key] != theirs[key] for key in _IDENTITY):
            continue
        if not all(
            _close(ours[key], theirs[key], POSITION_TOLERANCE) for key in _POSITION
        ):
            other_sender = True
            continue
        if ours["update_sequence"] == theirs["update_sequence"] and all(
            _close(ours[key], theirs[key], VALUE_TOLERANCE) for key in bufr.VALUE_KEYS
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
    " ORDER BY observed_at"
).bindparams(bindparam("ids", expanding=True))
# An hour that also has an approved report is not a draft-only hour.
_DRAFTS = text(
    """
    SELECT o.id, o.observed_at, o.supersedes_id FROM register_observations o
    WHERE o.station_id = :station AND o.kind = 'SYNOP'
      AND o.state IN ('draft', 'qc_pending')
      AND o.observed_at <= :until
      AND CASE WHEN o.supersedes_id IS NULL THEN o.observed_at ELSE o.created_at END
          BETWEEN :since AND :until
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
        for row in await session.scalars(
            select(ERegisterSend)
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
    for row in (await register.execute(_APPROVED, {"ids": list(sends)})).mappings():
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
                queued=send.status == STATUS_QUEUED,
                body=row["body"] or {},
                sequence=len(ancestors),
            )
        )
    return hours


async def _unapproved(
    session: AsyncSession,
    register: AsyncSession,
    station: str,
    station_row: Any,
    now: datetime,
) -> list[Hour]:
    """Drafts of hours from after the last time that sending was switched on."""
    periods = await deliveries.off_periods(session, station_id=station, until=now)
    switched_on = max((end for _, end in periods if end is not None), default=None)
    rows = await register.execute(
        _DRAFTS,
        {
            "station": station,
            "since": now - WINDOW,
            "until": now - GRACE,
            "limit": gms_sweeps.MAX_ROWS,
        },
    )
    return [
        Hour(
            observation_id=row["id"],
            station_id=station,
            observed_at=row["observed_at"].astimezone(UTC),
            correction=row["supersedes_id"] is not None,
            reason="draft",
        )
        for row in rows.mappings()
        if (switched_on is None or row["observed_at"] >= switched_on)
        and gate.official_source(
            station_row["schedule"],
            list(station_row["manual_hours_utc"]),
            row["observed_at"],
        )
        == gate.SOURCE_MANUAL
    ]


# --- memory between runs ----------------------------------------------------------


async def _not_yet_seen(redis: Any, hours: list[Hour]) -> list[Hour]:
    """Leave out what an earlier look saw, so a quiet hour costs one request.

    Only a saving: without Redis every hour of the window is looked at again.
    """
    if redis is None or not hours:
        return hours
    try:
        marks = await redis.mget(
            [f"{_SEEN_KEY}{hour.observation_id}" for hour in hours]
        )
    except RedisError:
        return hours
    return [hour for hour, mark in zip(hours, marks, strict=True) if mark is None]


async def _remember_look(redis: Any, seen: list[Hour]) -> None:
    if redis is None:
        return
    try:
        await redis.delete(_FAILING_KEY)
        for hour in seen:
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


async def _tell_missing(
    session: AsyncSession, missing: list[tuple[Hour, bool]], now: datetime
) -> int:
    # Any recipient counts: a new person on duty is not told an old hour again.
    already = {
        (row.dedupe_key or "").rsplit(":", 1)[0]
        for row in await _alerts(session, [hour for hour, _ in missing])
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
    """Tell those whose last word about the hour was that it is missing."""
    last: dict[tuple[str, UUID], str | None] = {
        (str(row.entity_id), row.recipient_user_id): row.entity_type
        for row in await _alerts(session, seen)
    }
    told = 0
    for hour in seen:
        waiting = {
            user
            for (entity, user), kind in last.items()
            if entity == hour.entity_id and kind == NOT_SEEN
        }
        if not waiting:
            continue
        told += await gms.tell(
            session,
            gms.OBSERVATION_NOT_ON_NETWORK,
            waiting,
            {
                "subject": f"Observation {gms_sweeps.hour_text(hour.observed_at)}"
                " is now on WMO's network",
                "detail": f"The report of station {hour.station_id} for {hour.text}"
                " has arrived. Nothing more to do.",
            },
            link_path=LINK,
            entity_type=SEEN,
            entity_id=hour.entity_id,
            dedupe_key=f"{gms.OBSERVATION_NOT_ON_NETWORK}:seen:{hour.entity_id}"
            f":{hour.observation_id}",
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
        dedupe_key=f"{gms.OBSERVATION_NOT_ON_NETWORK}:look:{station}:{since.isoformat()}",
    )


# --- the run ----------------------------------------------------------------------


async def _sending(register: AsyncSession, station: str) -> Any:
    """The station's row while it is active and its sending switch is on; else None."""
    return (await register.execute(_STATION, {"station": station})).mappings().first()


def _judge_all(
    hours: list[Hour], reports: list[wis2_replay.CachedReport]
) -> list[tuple[Verdict, bool]]:
    return [judge(hour, reports) for hour in hours]


async def run(
    *,
    session: AsyncSession,
    register: AsyncSession,
    redis: Any = None,
    client: httpx.AsyncClient | None = None,
    now: datetime | None = None,
) -> int:
    """One look. Returns how many people were told something.

    No database transaction is open while the network is read, and nothing is asked of
    the network when no hour waits for proof.
    """
    if wis2box_settings.sink is None:
        return 0
    if not await flag_service.is_enabled(session, FLAG):
        return 0
    moment = gms_sweeps.utc_moment(now)
    wigos_id = wis2box_settings.WIS2BOX_WIGOS_ID
    station = wigos_id.rsplit("-", 1)[-1]
    station_row = await _sending(register, station)
    if station_row is None:
        return 0
    missing = [
        (hour, False)
        for hour in await _unapproved(session, register, station, station_row, moment)
    ]
    waiting = await _handed_over(session, register, station, moment)
    await end_transaction(session)
    await end_transaction(register)

    waiting = await _not_yet_seen(redis, waiting)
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
                since=max(
                    min(hour.observed_at for hour in waiting),
                    moment - timedelta(hours=24),
                ),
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
        # The switch may have gone off during the look.
        if await _sending(register, station) is None:
            return 0
        await end_transaction(register)

    told = await _tell_missing(session, missing, moment)
    told += await _tell_back(session, seen)
    if failure is not None:
        told += await _tell_could_not_look(session, redis, station, failure, moment)
    await session.commit()
    # After the commit: a crash before it looks at the hour again.
    if waiting and failure is None:
        await _remember_look(redis, seen)
    logger.info("eRegister network check finished", extra={"notified": told})
    return told
