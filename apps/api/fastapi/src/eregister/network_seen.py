"""Tells the observer when an hour did not reach WMO's network (#4756).

``sent`` in the send log means that wis2box has the file, not that anybody else has it.
This check looks from outside (``wis2_replay``) and compares what Global Caches hold
with what eRegister approved. It only reads: it never sends, queues, holds or changes an
observation or a send, and takes no lock that a send waits for.

One rule decides what should be there (``_due``). While the station's sending is on, the
newest version of every hour of the observer is expected on the network ``GRACE`` after
the latest of the hour, its last save and its approval. An approved version that is not
there is told as missing; a version that still waits for approval is told as that. An
hour from before the last switch-on is not looked at: whoever turns the switch is there
and looks. The send log only words the message, and keeps a second one away when
``gms_sweeps.send_failed`` tells the same thing.

Each is told once per version, and once more when the hour arrives. A look that fails
says nothing about any hour; that is told once when it goes on, and once when it is over.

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
from collections.abc import Iterable, Sequence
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
from src.utils.timezones import GRENADA

from . import (
    deliveries,
    gate,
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

#: The last two say that this look proves nothing about the hour.
Verdict = Literal["seen", "not_seen", "unreadable_report", "own_report"]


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
    body: dict[str, Any]
    sequence: int = 0
    #: Only for the words of the message.
    handover: Literal["none", "queued", "done"] = "none"

    @property
    def entity_id(self) -> str:
        return f"{self.station_id}:{gate.valid_hour(self.observed_at).isoformat()}"

    @property
    def told_key(self) -> str:
        step = "network" if self.approved else "draft"
        return (
            f"{gms.OBSERVATION_NOT_ON_NETWORK}:{step}:{self.entity_id}"
            f":{self.observation_id}"
        )

    @property
    def seen_mark(self) -> str:
        return f"{_SEEN_KEY}{self.observation_id}:{self.changed_at.isoformat()}"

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

    CPU-bound; run it off the loop. A report of the hour, or a file of our own, that
    cannot be read is no proof that the hour is missing.
    """
    try:
        ours = _expected(hour)
    except (bufr.ConversionError, ValueError, KeyError, TypeError) as error:
        logger.warning(
            "eRegister network check could not encode its own report",
            extra={"area": "eregister", "error_type": type(error).__name__},
        )
        return "own_report", False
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
    return ("unreadable_report" if unreadable else "not_seen"), other_sender


# --- what should be there ---------------------------------------------------------

_STATION = text(
    "SELECT schedule, manual_hours_utc FROM observations.stations"
    " WHERE station_id = :station AND active AND sends_enabled"
)
# One row for each hour, so a limit is not needed. A newest version that is not due yet
# does not bring back the one before it. ``qc_at`` is the time of the last decision.
_NEWEST = text(
    """
    SELECT * FROM (
      SELECT DISTINCT ON (date_trunc('hour', observed_at, 'UTC'))
        id, observed_at, supersedes_id, body, qc_at, state = 'accepted' AS approved,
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
        for row in rows:
            hour = await _hour(register, station, row, sends.get(row.id))
            if hour is not None:
                hours.append(hour)
    await end_transaction(session)
    await end_transaction(register)
    return hours


async def _hour(
    register: AsyncSession, station: str, row: Any, send: ERegisterSend | None
) -> Hour | None:
    """The version of ``row``; None when its failed send is told by ``send_failed``.

    ``send`` is its newest send. One that ended before the approval says nothing about
    what was approved, and ``send_failed`` leaves out a refusal by design.
    """
    handover: Literal["none", "queued", "done"] = "none"
    if send is not None and send.status == STATUS_QUEUED:
        handover = "queued"
    elif (
        send is not None
        and row.approved
        and send.updated_at.replace(tzinfo=UTC) >= row.qc_at
    ):
        if send.status == STATUS_SENT:
            handover = "done"
        elif not send.refused_by_policy:
            return None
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
        body=row.body or {},
        sequence=len(await gate.ancestors(register, row.id)) if numbered else 0,
        handover=handover,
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
    if redis is None or not look.complete:
        return
    try:
        await redis.delete(_FAILING_KEY)
        for hour in look.seen:
            await redis.set(hour.seen_mark, "1", ex=_SEEN_TTL)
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
    if not hour.approved:
        text_ = (
            f"The {what} of station {hour.station_id} for {hour.text} is still not"
            " approved, so it was not sent to WMO."
        )
        if hour.correction:
            text_ += " Until it is approved, an earlier report can still be in use."
        return text_
    text_ = f"The approved {what} of station {hour.station_id} for {hour.text}"
    if hour.handover == "queued":
        text_ += " is still waiting to be sent and is not on WMO's network."
    elif hour.handover == "done":
        text_ += (
            " was sent, but 30 minutes later it could not be found on WMO's network."
        )
    else:
        text_ += (
            " is not on WMO's network, and no hand-over for sending was found."
            " Tell your GMS lead."
        )
    if other_sender:
        text_ += (
            " Another report of the same hour, not from eRegister, is there:"
            " possibly a second sender."
        )
    return text_


async def _alerts(session: AsyncSession, about: Iterable[str]) -> list[Notification]:
    """What was already told about these hours, or this station's looks, oldest first."""
    return list(
        await session.scalars(
            select(Notification)
            .where(
                Notification.event_key == gms.OBSERVATION_NOT_ON_NETWORK,
                Notification.entity_type.in_((NOT_SEEN, SEEN, LOOK)),
                Notification.entity_id.in_(set(about)),
            )
            .order_by(Notification.created_at)
        )
    )


def _told_key(alert: Notification) -> str:
    """The dedupe key without the recipient that ``notify`` adds."""
    return (alert.dedupe_key or "").rsplit(":", 1)[0]


async def _tell_missing(
    session: AsyncSession, missing: list[tuple[Hour, bool]], now: datetime
) -> int:
    # Any recipient counts: a new person on duty is not told an old hour again.
    alerts = await _alerts(session, (hour.entity_id for hour, _ in missing))
    already = {_told_key(row) for row in alerts}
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


async def _tell_back(session: AsyncSession, news: dict[str, tuple[str, str]]) -> int:
    """Good news (subject, detail) for those whose last word about it was bad.

    Only people who may still record observations: roles change between two messages.
    """
    last = {
        (str(row.entity_id), row.recipient_user_id): row
        for row in await _alerts(session, news)
    }
    waiting: dict[tuple[str, str], set[UUID]] = {}
    for (about, user), row in last.items():
        if row.entity_type != SEEN:
            waiting.setdefault((about, _told_key(row)), set()).add(user)
    if not waiting:
        return 0
    allowed = await gms.permission_holders(session, gms.OBSERVER_PERMISSIONS)
    told = 0
    for (about, key), users in waiting.items():
        subject, detail = news[about]
        told += await gms.tell(
            session,
            gms.OBSERVATION_NOT_ON_NETWORK,
            users & allowed,
            {"subject": subject, "detail": detail},
            link_path=LINK,
            entity_type=SEEN,
            entity_id=about,
            # One answer to each message.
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
    if key in {_told_key(row) for row in await _alerts(session, [station])}:
        return 0
    detail = (
        f"Since {gms_sweeps.hour_text(since)} the check could not read WMO's public"
        f" network. It is not known whether the reports of station {station} arrived."
    )
    if reason == "own_report":
        detail = (
            f"An approved report of station {station} could not be made into a WMO"
            " message, so the check cannot tell whether it arrived. Tell your GMS lead."
        )
    recipients = await gms.duty_or_holders(session, gms.OBSERVER_PERMISSIONS, now=now)
    return await gms.tell(
        session,
        gms.OBSERVATION_NOT_ON_NETWORK,
        recipients,
        {
            "subject": "Could not look at WMO's network",
            "detail": detail,
        },
        link_path=LINK,
        entity_type=LOOK,
        entity_id=station,
        dedupe_key=key,
    )


# --- the run ----------------------------------------------------------------------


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
    missing = [(hour, False) for hour in due if not hour.approved]
    waiting = await _to_look_at(redis, [hour for hour in due if hour.approved])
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
                # A report can be approved, and so published, this long before its hour.
                since=min(hour.observed_at for hour in waiting)
                - observation_date.AHEAD,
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
                    failure = verdict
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
    news = {
        hour.entity_id: (
            f"Observation {gms_sweeps.hour_text(hour.observed_at)} is now on WMO's"
            " network",
            f"The report of station {hour.station_id} for {hour.text} has arrived."
            " Nothing more to do.",
        )
        for hour in seen
    }
    complete = bool(waiting) and failure is None
    if complete:
        news[station] = (
            "The check of WMO's network works again",
            f"The reports of station {station} are checked again. A report that is"
            " missing has its own message.",
        )
    told += await _tell_back(session, news)
    if failure is not None:
        told += await _tell_could_not_look(session, redis, station, failure, moment)
    logger.info("eRegister network check finished", extra={"notified": told})
    return Look(told, tuple(seen), complete=complete)
