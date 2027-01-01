"""Email and WIS2 hand-off of a register observation (queue side).

Requests only queue work: email rows go to the notifications outbox
(``outbound_email``) and the WIS2 CSV waits in the send log for the ARQ job in
``publisher.py``. Both rows commit together with the send log entry.
"""

import html
import logging
from collections.abc import Collection, Sequence
from datetime import UTC, datetime, timedelta
from itertools import takewhile
from typing import Any, cast
from uuid import UUID, uuid4

from fastapi import HTTPException
from sqlalchemy import bindparam, func, or_, select, text
from sqlalchemy import cast as sql_cast
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox as platform_outbox
from src import recipients as mail_recipients
from src.audit import service as audit_service
from src.audit.listener import ACTOR_KEY
from src.auth.models import User
from src.config import settings
from src.eregister.exceptions import (
    ObservationNotFoundError,
    SendRefusedByPolicyError,
)
from src.exceptions import AppException, AppValidationError
from src.notifications import dispatch as notification_dispatch
from src.notifications import service as notification_service
from src.notifications import transitions as mail_transitions
from src.notifications.config import notification_settings
from src.notifications.models import OutboundEmail, OutboundEmailStatus
from src.utils.datetime import utc_now

from . import (
    corrections,
    database,
    encodings,
    entries,
    gate,
    missing_hours,
    rules,
    stations,
    transitions,
)
from .config import eregister_settings, wis2box_settings
from .encoders import bufr, encode
from .models import (
    STATUS_FAILED,
    STATUS_QUEUED,
    STATUS_SENT,
    TARGET_EMAIL,
    TARGET_WIS2,
    ERegisterSend,
)
from .schemas import (
    ObservationSend,
    SendStatus,
    SendTarget,
    SynopDecoded,
    SynopWorkbook,
)

logger = logging.getLogger(__name__)
NO_RECIPIENTS_MESSAGE = "No recipients configured"
WIS2_NOT_CONFIGURED_MESSAGE = "WIS2 publication is not configured"

# Accepted (by the observer or other register staff) is enough to leave the
# building; the optional review never holds WIS2 or email back.
SENDABLE_ACCEPTED_STATES = ("accepted",)


class SendableObservation:
    def __init__(
        self,
        row: dict[str, Any],
        workbook: SynopWorkbook,
        decoded: SynopDecoded,
        correction_sequence: int = 0,
    ) -> None:
        self.row = row
        self.workbook = workbook
        self.decoded = decoded
        # How many earlier rows this one replaces: 0 for an original, 1 for the
        # first correction (CCA), 2 for the next (CCB). The WIS2 file carries it.
        # The email has a count of its own (``email_indicator``).
        self.correction_sequence = correction_sequence

    @property
    def correction_indicator(self) -> str | None:
        """The BBB indicator that goes with ``correction_sequence``, if any."""
        return corrections.bbb_indicator(self.correction_sequence)

    @property
    def observed_at(self) -> datetime:
        return cast(datetime, self.row["observed_at"])

    @property
    def station_id(self) -> str:
        return str(self.row["station_id"])


async def load_sendable(
    session: AsyncSession, observation_id: UUID, *, require_accepted: bool = False
) -> SendableObservation:
    """Fetch an observation and require that it is fit to leave the building."""
    result = await session.execute(
        text("SELECT * FROM register_observations WHERE id = :id"),
        {"id": str(observation_id)},
    )
    row = result.mappings().first()
    if row is None:
        raise ObservationNotFoundError()
    data = dict(row)
    if data["kind"] != "SYNOP":
        raise AppException("Only SYNOP observations can be sent", 409)
    state = data["state"]
    if state in transitions.NOT_SENDABLE_STATES:
        raise AppException(f"A {state} observation cannot be sent", 409)
    if (
        require_accepted or eregister_settings.SEND_REQUIRE_ACCEPTED
    ) and state not in SENDABLE_ACCEPTED_STATES:
        raise AppException("Only QC-accepted observations can be sent", 409)
    issues = entries.validation_issues(
        data["body"] or {},
        data["observed_at"],
        station_id=data["station_id"],
        stored=True,
    )
    errors = [issue for issue in issues if issue.severity == "error"]
    if errors:
        detail = "; ".join(f"{issue.field}: {issue.message}" for issue in errors[:3])
        raise AppValidationError(f"Observation does not pass validation: {detail}")
    workbook = encode.workbook_from_body(data["body"] or {})
    _, decoded = rules.validate_synop(workbook, recompute=False)
    await _require_bufr(session, data)
    sequence = (
        len(await gate.ancestors(session, observation_id))
        if data.get("supersedes_id")
        else 0
    )
    return SendableObservation(data, workbook, decoded, sequence)


async def _require_bufr(session: AsyncSession, data: dict[str, Any]) -> None:
    """Refuse WIS2 and email while the observation's BUFR is not valid.

    The stored record is used when present. A row accepted before the BUFR was stored
    (or a record never written) is checked now, from the same values, and not stored.
    A failed check passes only with a reviewer override given for this exact record
    (``bufr.override_for``); the override never changes the record's bytes or validity.
    """
    stored = data.get("bufr")
    record: dict[str, Any] = stored if isinstance(stored, dict) else {}
    if record.get("base64") is None:
        # Never encoded, or the encoder failed: encode again, so a transient failure
        # does not block for ever. The new record is stored either way, and keeps
        # an override only while the encoding is unchanged.
        fresh = await encode_bufr_now(session, data)
        record = bufr.carry_over(record, fresh)
        await _store_bufr(session, data["id"], record)
    if record.get("valid") is True:
        return
    if bufr.override_for(record) is not None:
        return
    reasons = record.get("errors") or ["the BUFR check did not pass"]
    if record.get("base64") is None:
        raise AppException(
            f"BUFR could not be encoded, so the observation is not sent: {reasons[0]}",
            409,
        )
    # A message exists and its values differ from the observation: blocked until corrected.
    raise AppException(
        f"BUFR check failed, so the observation is not sent: {reasons[0]}", 409
    )


async def encode_bufr_now(
    session: AsyncSession, data: dict[str, Any]
) -> dict[str, Any]:
    """The BUFR record of a saved row, encoded now and not stored (the caller stores it)."""
    failed = bufr.failed_record(encodings.ENCODER_FAILED)
    try:
        station = await stations.pressure_for(session, str(data["station_id"]))
    except Exception:
        logger.exception("eRegister pressure settings lookup failed while sending")
        return failed
    return await encodings.run_encoder(
        "BUFR",
        encodings.bufr_record_for_row,
        failed,
        body=data["body"] or {},
        station=station,
        observed_at=data["observed_at"],
    )


_STORE_BUFR = text(
    "UPDATE register_observations SET bufr = CAST(:bufr AS jsonb) WHERE id = :id"
).bindparams(bindparam("bufr", type_=JSONB(none_as_null=True)))


async def _store_bufr(
    session: AsyncSession, observation_id: Any, record: dict[str, Any]
) -> None:
    await session.execute(_STORE_BUFR, {"bufr": record, "id": str(observation_id)})
    await session.commit()


async def _claim(
    session: AsyncSession, observation_id: UUID, target: str, *, resend: bool
) -> None:
    """Serialise sends per observation and target; refuse an unasked repeat."""
    await session.execute(
        select(
            func.pg_advisory_xact_lock(
                func.hashtextextended(f"eregister-send:{observation_id}:{target}", 0)
            )
        )
    )
    existing = await session.scalar(
        select(func.count())
        .select_from(ERegisterSend)
        .where(
            ERegisterSend.observation_id == observation_id,
            ERegisterSend.target == target,
            or_(
                ERegisterSend.status == STATUS_SENT,
                (ERegisterSend.status == STATUS_QUEUED)
                & ERegisterSend.detail["rejected"].as_boolean().is_not(True),
            ),
        )
    )
    if existing and not resend:
        label = "emailed" if target == TARGET_EMAIL else "queued for WIS2"
        raise AppException(
            f"{REPEAT_SEND_PREFIX}{label}. Send again with resend=true.", 409
        )


def _to_read(row: ERegisterSend) -> ObservationSend:
    return ObservationSend(
        id=row.id,
        observation_id=row.observation_id,
        target=cast(SendTarget, row.target),
        status=cast(SendStatus, row.status),
        recipients=row.recipients,
        attempts=row.attempts,
        last_error=row.last_error,
        queued_at=row.created_at,
        sent_at=row.sent_at,
        is_correction=bool(row.detail.get("correction")),
        correction_indicator=row.detail.get("correction_indicator"),
    )


def _celsius(kelvin: float | None) -> str:
    return "-" if kelvin is None else f"{kelvin - 273.15:.1f} °C"


def email_content(
    item: SendableObservation, tac: str, indicator: str | None
) -> tuple[str, str]:
    """Subject and text. ``indicator`` is the BBB indicator (CCA, CCB, ...) that marks a
    corrected report in the bulletin heading (WMO-No. 386); None for a report that
    corrects nothing anybody received."""
    state = item.row.get("state")
    observed = item.observed_at.astimezone(UTC)
    subject = (
        f"{corrections.COR_MODIFIER + ' ' if indicator else ''}SYNOP "
        f"{item.station_id} {observed:%d %b %Y %H%M}Z"
    )
    tac = f"{indicator}\n{tac}" if indicator else tac
    decoded = item.decoded
    wind = (
        "-"
        if decoded.wind_speed_ms is None
        else f"{decoded.wind_direction_deg or 0:03d}° at {decoded.wind_speed_ms:.1f} m/s"
    )
    pressure = (
        "-"
        if decoded.mean_sea_level_pressure_pa is None
        else f"{decoded.mean_sea_level_pressure_pa / 100:.1f} hPa"
    )
    visibility = (
        "-" if decoded.visibility_m is None else f"{decoded.visibility_m / 1000:g} km"
    )
    rows = (
        ("Air temperature", _celsius(decoded.air_temperature_k)),
        ("Dew point", _celsius(decoded.dew_point_k)),
        ("Wind", wind),
        ("MSL pressure", pressure),
        ("Visibility", visibility),
    )
    table = "".join(
        f"<tr><td style='padding:2px 12px 2px 0'>{html.escape(label)}</td>"
        f"<td>{html.escape(value)}</td></tr>"
        for label, value in rows
    )
    note = (item.workbook.notes or "").strip()
    body = (
        f"<p>SYNOP observation for station {html.escape(item.station_id)} at "
        f"{observed:%d %b %Y %H%M} UTC.</p>"
        f"<pre style='font-size:14px'>{html.escape(tac)}</pre>"
        f"<table>{table}</table>"
        + (f"<p>Notes: {html.escape(note)}</p>" if note else "")
        + "<p style='color:#666'>Sent from the GMS eRegister. "
        + ("Accepted." if state == "accepted" else "Provisional until accepted.")
        + "</p>"
    )
    return subject, body


async def _received(
    session: AsyncSession, rows: Sequence[ERegisterSend]
) -> list[ERegisterSend]:
    """The hand-offs that somebody received or still can.

    An email counts when it reached one of its addresses or still can; one that the
    provider refused at once, or that was stopped before any try, does not. In doubt it
    counts, because two different reports for one hour without the label are worse than
    a label too many. Even one failed attempt may have reached somebody, and nobody can
    tell once the record was cleaned up. A WIS2 file counts once it was delivered: one
    that waits is never sent after its report was replaced.
    """
    mail_ids = {
        row.id: [UUID(value) for value in (row.detail or {}).get("email_ids", [])]
        for row in rows
    }
    never_left = await notification_dispatch.outbound_ids_never_sent(
        session,
        {mail for ids in mail_ids.values() for mail in ids},
        uncounted_skip_reason=SWITCHED_OFF_ERROR,
    )
    return [
        row
        for row in rows
        if (row.target == TARGET_WIS2 and row.status == STATUS_SENT)
        or any(mail not in never_left for mail in mail_ids[row.id])
    ]


async def email_indicator(
    session: AsyncSession, item: SendableObservation, observation_id: UUID, report: str
) -> str | None:
    """The BBB indicator an email of this report carries; None when it corrects nothing.

    It corrects something when another report of the station for the same time went out,
    by email or to WIS2 (#3041): one it replaces, however many entries nobody received
    lie between them, and also one that was rejected since. The letter is one more than
    the highest on those emails, and at least the number of those reports, so readers
    never get one letter for two reports. A repeat of the same ``report`` (its coded
    text) carries the label of the first time. An entry that was edited in place, after
    an email that only some received, is another report.

    The holder of the hour, which the WIS2 path asks, cannot tell it: after an approval
    WIS2 goes first and the correction holds the hour itself, and an email alone never
    takes one. The caller holds the station's send lock.
    """
    rows = (
        await session.scalars(
            select(ERegisterSend)
            .where(
                ERegisterSend.station_id == item.station_id,
                ERegisterSend.observed_at
                == item.observed_at.astimezone(UTC).replace(tzinfo=None),
            )
            .order_by(ERegisterSend.created_at, ERegisterSend.id)
            .execution_options(populate_existing=True)
        )
    ).all()
    received = await _received(session, rows)
    own = [
        row
        for row in received
        if row.observation_id == observation_id and row.target == TARGET_EMAIL
    ]
    # Rows from before #3041 hold no text: they count as the same report.
    if own and own[-1].detail.get("report", report) == report:
        return cast("str | None", own[-1].detail.get("correction_indicator"))
    others = [row for row in received if row.observation_id != observation_id] + own
    if not others:
        return None
    highest = max(
        corrections.sequence_of(row.detail.get("correction_indicator"))
        if row.target == TARGET_EMAIL
        else 0
        for row in others
    )
    return corrections.bbb_indicator(
        max(len({row.observation_id for row in others}), highest + 1)
    )


async def _require_unchanged(
    register: AsyncSession,
    item: SendableObservation,
    observation_id: UUID,
    states: Collection[str],
) -> None:
    """Recheck under the lock of the hour: this observation may have been replaced,
    reopened or edited while this request waited, and ``item`` was loaded before."""
    current = (
        await register.execute(
            text("SELECT state, body FROM register_observations WHERE id = :id"),
            {"id": str(observation_id)},
        )
    ).first()
    state = current.state if current else "missing"
    if current is None or state not in states:
        raise SendRefusedByPolicyError(f"A {state} observation cannot be sent")
    if current.body != item.row["body"]:
        raise SendRefusedByPolicyError(
            "The observation changed while it was being queued"
        )


_MAIL_KEY = "eregister-mail:"
_LEGACY_MAIL_KEY = notification_dispatch.OUTBOUND_KEY_PREFIX
_LOST_EMAIL_LOOKBACK = timedelta(days=7)
REPLACED_MAIL = "Replaced by another report of the same hour before it was sent"
REJECTED_MAIL = "The observation was rejected before this email was sent"
#: Not ``SWITCHED_OFF_ERROR``: the worker counts its own stop as a try, and this one
#: must still read as never sent (``_received``).
RECORD_ONLY_MAIL = "This hour is record only, so the email was not sent"


def mail_key(send_id: UUID, mail_id: UUID) -> str:
    return f"{_MAIL_KEY}{send_id}:{mail_id}"


def can_check_mail(key: str) -> bool:
    return key.startswith((_MAIL_KEY, _LEGACY_MAIL_KEY))


async def replaced_reason(session: AsyncSession, key: str) -> str | None:
    """Why the mail with this key must not go out any more, or None. Asked right before
    every try (``mail_check.py``)."""
    if key.startswith(_MAIL_KEY):
        send_id, _, mail_id = key.removeprefix(_MAIL_KEY).partition(":")
        owner = ERegisterSend.id == UUID(send_id)
    elif key.startswith(_LEGACY_MAIL_KEY):
        mail_id = key.removeprefix(_LEGACY_MAIL_KEY)
        owner = sql_cast(ERegisterSend.detail["email_ids"], JSONB).contains([mail_id])
    else:
        return None
    row = (
        await session.execute(
            select(ERegisterSend)
            .where(ERegisterSend.target == TARGET_EMAIL, owner)
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if row is None:
        return None
    detail = row.detail or {}
    if detail.get("rejected"):
        return REJECTED_MAIL
    if mail_id in detail.get("replaced_email_ids", []):
        return REPLACED_MAIL
    # The queue ends the tries of a mail that carries its time; an older one does not.
    late = _has_no_limit(row) and utc_now() >= useful_until(row)
    try:
        async with session.begin_nested():
            reason = await _overtaken(session, row, mail_id)
    except Exception:
        # Too late whatever the register says, also while a correction waits.
        if not late:
            raise
        reason = None
    return reason or (OUT_OF_TIME if late else None)


async def _overtaken(
    session: AsyncSession, row: ERegisterSend, mail_id: str
) -> str | None:
    """Why the register says that this mail must not go out, or None.

    The worker may reach the mail after the register committed a reject and before the
    stop marker was saved or the recovery sweep could save it."""
    register = database.create_session()
    if register is None:
        return None
    async with register:
        if await _observation_state(register, row.observation_id) == "rejected":
            return REJECTED_MAIL
        # The switch-off cancels waiting mail; this holds also if that step failed.
        # The send log keeps naive UTC.
        if await stations.record_only(
            register, row.station_id, row.observed_at.replace(tzinfo=UTC)
        ):
            return RECORD_ONLY_MAIL
        corrected_id = await _unsent_correction(session, register, row)
        if corrected_id is not None:
            try:
                await _email_correction(session, register, row, corrected_id)
            except Exception as exc:
                raise CorrectionWaitsError(type(exc).__name__) from exc
            return REPLACED_MAIL
        if _has_no_limit(row) and await _corrected_without_note(
            session, register, row, mail_id
        ):
            return REPLACED_MAIL
        # Another worker may have queued it after ``detail`` was read.
        await session.refresh(row)
        if mail_id in (row.detail or {}).get("replaced_email_ids", []):
            return REPLACED_MAIL
    return None


async def _corrected_without_note(
    session: AsyncSession, register: AsyncSession, log: ERegisterSend, mail_id: str
) -> bool:
    """Whether the correction of this report was emailed to the same address by a server
    that left the waiting original alone. Writes the note that server did not write.

    Like ``_email_correction`` it never waits for a lock.
    """
    if not await _correction_was_emailed(session, register, log, mail_id):
        return False
    observed_at = log.observed_at.replace(tzinfo=UTC)
    if not await _try_lock_station_sends(
        session, log.station_id
    ) or not await try_lock_wis2_hour(session, log.station_id, observed_at):
        raise CorrectionWaitsError("The hour is busy")
    # Read again under the lock: the correction may have been rejected meanwhile.
    if not await _correction_was_emailed(session, register, log, mail_id):
        raise CorrectionWaitsError("The report changed while it was being checked")
    await session.refresh(log)
    detail = log.detail or {}
    stopped = {*detail.get("replaced_email_ids", []), mail_id}
    log.detail = {**detail, "replaced_email_ids": sorted(stopped)}
    await session.flush()
    return True


async def _correction_was_emailed(
    session: AsyncSession, register: AsyncSession, log: ERegisterSend, mail_id: str
) -> bool:
    current = (
        await register.execute(_STANDING_REPORT, {"id": str(log.observation_id)})
    ).first()
    if current is None:
        return False
    emailed = [
        detail
        for detail in await session.scalars(
            select(ERegisterSend.detail).where(
                ERegisterSend.observation_id == current.id,
                ERegisterSend.target == TARGET_EMAIL,
                ERegisterSend.id != log.id,
            )
        )
        if (detail or {}).get("email_ids") and not detail.get("rejected")
    ]
    if current.id == log.observation_id:
        # Edited in place: only an email of the newer text takes this one's place.
        report = encode.synop_tac(encode.workbook_from_body(current.body or {}))
        if (log.detail or {}).get("report", report) == report:
            return False
        emailed = [detail for detail in emailed if detail.get("report") == report]
    ids = [UUID(value) for detail in emailed for value in detail["email_ids"]]
    address = (
        select(OutboundEmail.to_email)
        .where(OutboundEmail.id == UUID(mail_id))
        .scalar_subquery()
    )
    corrected = await session.scalar(
        select(OutboundEmail.id)
        .where(
            OutboundEmail.id.in_(ids),
            OutboundEmail.to_email == address,
            OutboundEmail.last_error.is_distinct_from(mail_recipients.HELD),
        )
        .limit(1)
    )
    return corrected is not None


class CorrectionWaitsError(Exception):
    """The report of this mail was corrected, and the corrected one cannot be queued now.
    The mail is tried again later, and never goes out with the old values."""


#: The newest approved report for an observation: itself, or the correction that
#: replaced it, however many lie between. A correction that is itself being corrected
#: counts, because the values before it are known to be wrong.
_STANDING_REPORT = text(
    """
    WITH RECURSIVE chain(id, depth) AS (
      SELECT CAST(:id AS uuid), 0
      UNION ALL
      SELECT o.id, chain.depth + 1
      FROM register_observations o JOIN chain ON o.supersedes_id = chain.id
      WHERE chain.depth < 50
    )
    SELECT o.id, o.body, o.state::text AS state
    FROM register_observations o JOIN chain ON o.id = chain.id
    WHERE o.state::text = 'accepted'
      OR (chain.depth > 0 AND o.state::text = 'superseded'
          AND o.superseded_from::text = 'accepted')
    ORDER BY chain.depth DESC LIMIT 1
    """
)


async def _unsent_correction(
    session: AsyncSession, register: AsyncSession, log: ERegisterSend
) -> UUID | None:
    """The accepted report that corrects the one in ``log`` and was never emailed.

    Also ``log``'s own observation, when it was edited in place and accepted again.
    """
    current = (
        await register.execute(_STANDING_REPORT, {"id": str(log.observation_id)})
    ).first()
    if current is None:
        return None
    details = await session.scalars(
        select(ERegisterSend.detail).where(
            ERegisterSend.observation_id == current.id,
            ERegisterSend.target == TARGET_EMAIL,
        )
    )
    # A refused hand-off has no emails, and those of a rejected report were stopped.
    emailed = [
        detail
        for detail in details
        if (detail or {}).get("email_ids") and not detail.get("rejected")
    ]
    if current.id == log.observation_id:
        report = encode.synop_tac(encode.workbook_from_body(current.body or {}))
        # Rows from before #3041 hold no text: they count as the same report.
        emailed = [d for d in emailed if d.get("report", report) == report]
    if emailed:
        return None
    if current.state != "accepted":
        raise CorrectionWaitsError("The correction is being corrected")
    return cast(UUID, current.id)


async def _email_correction(
    session: AsyncSession,
    register: AsyncSession,
    log: ERegisterSend,
    corrected_id: UUID,
) -> None:
    """Queue the corrected report in place of the waiting email in ``log``.

    It goes to everybody on the list and to each address that still waits, and keeps the
    time limit of the first email. The caller holds the mail being sent, so this never
    waits for a lock: somebody who has the hour may want that mail.
    """
    observed_at = log.observed_at.replace(tzinfo=UTC)
    if not await _try_lock_station_sends(
        session, log.station_id
    ) or not await try_lock_wis2_hour(session, log.station_id, observed_at):
        raise SendRefusedByPolicyError("The hour is busy")
    reason = await stations.record_only(
        register, log.station_id, observed_at, lock=True
    )
    if reason:
        raise SendRefusedByPolicyError(
            await record_only_message(register, log.station_id, reason)
        )
    # Read again under the lock: the approval may have queued it meanwhile.
    if await _unsent_correction(session, register, log) != corrected_id:
        raise SendRefusedByPolicyError("The report changed while it was being queued")
    item = await load_sendable(register, corrected_id, require_accepted=True)
    detail = log.detail or {}
    open_ids = set(detail.get("email_ids", [])) - set(
        detail.get("replaced_email_ids", [])
    )
    waiting = await session.scalars(
        select(OutboundEmail.to_email).where(
            OutboundEmail.id.in_([UUID(value) for value in open_ids]),
            mail_transitions.waiting(OutboundEmail),
        )
    )
    await _stage_email(
        session,
        item,
        corrected_id,
        recipients=list(dict.fromkeys([*eregister_settings.recipients, *waiting])),
        until=useful_until(log),
        created_by=log.created_by,
    )
    # A refused write has to show here, where it makes the mail wait.
    await session.flush()


async def _observation_state(
    register: AsyncSession, observation_id: UUID
) -> str | None:
    state: str | None = await register.scalar(
        text("SELECT state::text FROM register_observations WHERE id = :id"),
        {"id": str(observation_id)},
    )
    return state


async def _stop_rejected_emails(session: AsyncSession, observation_id: UUID) -> None:
    """Stop future tries of the rejected observation. The caller holds the hour.

    Leave an email that is already being sent alone.
    """
    rows = await session.scalars(
        select(ERegisterSend)
        .where(
            ERegisterSend.observation_id == observation_id,
            ERegisterSend.target == TARGET_EMAIL,
            ERegisterSend.status == STATUS_QUEUED,
        )
        .order_by(ERegisterSend.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    for row in rows:
        row.detail = {**(row.detail or {}), "rejected": True}
        await _hold_email_deliveries(
            session, row.detail.get("email_ids", []), REJECTED_MAIL
        )
    # A later restore in the sweep reloads the hour's send rows.
    await session.flush()


async def _replace_waiting_emails(
    session: AsyncSession, log: ERegisterSend, mails: Sequence[OutboundEmail]
) -> None:
    """Stop the emails of other reports of this hour that still wait, because the
    accepted report in ``log`` takes their place.

    The note is written in the transaction that queues ``log``, so the old report only
    stops when the new one is on its way. It stops only for an address that the new one
    goes to. A mail being sent at this moment goes out; when that try fails, the note
    stops the next one. The caller holds the lock of the hour.
    """
    going_to = {mail.to_email for mail in mails if mail_transitions.is_waiting(mail)}
    if not going_to:
        return
    older = await session.scalars(
        select(ERegisterSend)
        .where(
            ERegisterSend.station_id == log.station_id,
            ERegisterSend.observed_at == log.observed_at,
            ERegisterSend.target == TARGET_EMAIL,
            ERegisterSend.status == STATUS_QUEUED,
            ERegisterSend.id != log.id,
        )
        .order_by(ERegisterSend.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    report = log.detail.get("report")
    for row in older.all():
        detail = row.detail or {}
        if detail.get("rejected"):
            continue
        same = row.observation_id == log.observation_id
        if same and detail.get("report", report) == report:
            continue  # a repeat of this report
        waiting = await session.scalars(
            select(OutboundEmail.id).where(
                OutboundEmail.id.in_([UUID(i) for i in detail.get("email_ids", [])]),
                OutboundEmail.to_email.in_(going_to),
                mail_transitions.waiting(OutboundEmail),
            )
        )
        stopped = {str(mail_id) for mail_id in waiting}
        await _hold_email_deliveries(session, stopped, REPLACED_MAIL)
        stopped.update(detail.get("replaced_email_ids", []))
        if stopped:
            row.detail = {**detail, "replaced_email_ids": sorted(stopped)}


async def _pending_email_deliveries(
    session: AsyncSession, ids: Collection[str]
) -> Sequence[platform_outbox.Outbox]:
    if not ids:
        return []
    return (
        await session.scalars(
            select(platform_outbox.Outbox)
            .where(
                platform_outbox.Outbox.topic == notification_service.EMAIL_DELIVER,
                platform_outbox.Outbox.dedupe_key.in_(ids),
                platform_outbox.Outbox.status
                == platform_outbox.OutboxStatus.PENDING.value,
            )
            .with_for_update(skip_locked=True)
            .execution_options(populate_existing=True)
        )
    ).all()


async def _hold_email_deliveries(
    session: AsyncSession, ids: Collection[str], reason: str
) -> None:
    for row in await _pending_email_deliveries(session, ids):
        platform_outbox.hold_for_old_workers(row, reason)


async def _return_replaced_emails(
    session: AsyncSession, *, station_id: str, observed_at: datetime, original_id: UUID
) -> None:
    """The report ``original_id`` stands again, because its correction was rejected.

    Its emails that still wait may go out again, and take the place of the waiting ones
    of the rejected report. One that was already stopped cannot be sent by itself any
    more: the row then counts as not sent, and duty staff are told to decide. Only the
    newest report of the original returns, with its repeats: an entry that was edited in
    place replaced its own earlier emails, also when it was later edited back. The caller holds the lock of the hour and commits.
    """
    found = await session.scalars(
        select(ERegisterSend)
        .where(
            ERegisterSend.station_id == station_id,
            ERegisterSend.observed_at
            == observed_at.astimezone(UTC).replace(tzinfo=None),
            ERegisterSend.target == TARGET_EMAIL,
        )
        .order_by(ERegisterSend.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    rows = [
        row
        for row in found.all()
        # A refused hand-off has no emails and says nothing about the report.
        if row.observation_id == original_id and (row.detail or {}).get("email_ids")
    ]
    rows.sort(key=lambda row: (row.created_at, row.id), reverse=True)
    newest = list(
        takewhile(
            lambda row: row.detail.get("report") == rows[0].detail.get("report"), rows
        )
    )
    for row in newest:
        detail = row.detail
        if not detail.get("replaced_email_ids"):
            continue
        if not detail.get("rejected"):
            for delivery in await _pending_email_deliveries(
                session, detail["replaced_email_ids"]
            ):
                platform_outbox.release_for_old_workers(delivery)
        # As it was before the stop, then read from the mails again.
        dropped = (
            "replaced_email_ids",
            "refused",
            "policy",
            "not_sent",
            "partial_delivery",
        )
        row.detail = {k: v for k, v in detail.items() if k not in dropped}
        row.status = STATUS_QUEUED
        row.last_error = None
        row.refused_by_policy = False
        await session.flush()
        if await settle_email(session, row):
            continue
        mails = await session.scalars(
            select(OutboundEmail).where(
                OutboundEmail.id.in_([UUID(i) for i in detail["email_ids"]])
            )
        )
        await _replace_waiting_emails(session, row, mails.all())
    await session.flush()


async def queue_email(
    *,
    session: AsyncSession,
    register: AsyncSession,
    item: SendableObservation,
    observation_id: UUID,
    user: User,
    resend: bool,
) -> ObservationSend:
    await lock_station_sends(session, item.station_id)
    await _require_sending(session, register, item, observation_id, user, TARGET_EMAIL)
    recipients = eregister_settings.recipients
    if not recipients:
        raise AppException(NO_RECIPIENTS_MESSAGE, 409)
    await lock_wis2_hour(session, item.station_id, item.observed_at)
    await _require_unchanged(
        register,
        item,
        observation_id,
        # Also the state it was loaded in, where the settings let a draft be emailed.
        {*SENDABLE_ACCEPTED_STATES, item.row["state"]},
    )
    await _claim(session, observation_id, TARGET_EMAIL, resend=resend)
    log = await _stage_email(
        session,
        item,
        observation_id,
        recipients=recipients,
        until=utc_now()
        + timedelta(minutes=eregister_settings.OBS_EMAIL_USEFUL_MINUTES),
        created_by=user.id,
    )
    await session.commit()
    await session.refresh(log)
    return _to_read(log)


async def _stage_email(
    session: AsyncSession,
    item: SendableObservation,
    observation_id: UUID,
    *,
    recipients: Sequence[str],
    until: datetime,
    created_by: UUID | None,
) -> ERegisterSend:
    """Add the emails of a report and their send row. The caller holds the station's
    send lock and the hour, and commits."""
    report = encode.synop_tac(item.workbook)
    indicator = await email_indicator(session, item, observation_id, report)
    subject, body = email_content(item, report, indicator)
    log_id = uuid4()
    outbox: list[OutboundEmail] = [
        notification_service.enqueue_email(
            session=session,
            to_email=address,
            kind="broadcast",
            subject=subject,
            transactional=True,
            html=body,
            useless_after=until,
        )
        for address in recipients
    ]
    for mail in outbox:
        mail.dedupe_key = mail_key(log_id, mail.id)
    await session.flush()
    log = ERegisterSend(
        id=log_id,
        observation_id=observation_id,
        station_id=item.station_id,
        observed_at=item.observed_at.astimezone(UTC).replace(tzinfo=None),
        target=TARGET_EMAIL,
        status=STATUS_QUEUED,
        recipients=len(recipients),
        detail={
            "email_ids": [str(mail.id) for mail in outbox],
            "correction": indicator is not None,
            "correction_indicator": indicator,
            "report": report,
            "useful_until": until.isoformat(),
        },
        created_by=created_by,
    )
    session.add(log)
    if item.row["state"] in SENDABLE_ACCEPTED_STATES:
        await _replace_waiting_emails(session, log, outbox)
    return log


def _unconfigured_by_design(detail: str) -> bool:
    """A staging hand-off refused only for want of a WIS2 sink or recipients.

    Staging has neither on purpose (nothing may reach WMO or real inboxes from
    there), so the refusal is the designed answer and is recorded as policy
    (#2788, #2790). Production and local keep it a fault: duty must hear that
    production cannot send (#2789).
    """
    return settings.ENVIRONMENT == "staging" and detail in {
        NO_RECIPIENTS_MESSAGE,
        WIS2_NOT_CONFIGURED_MESSAGE,
    }


def wis2_unavailable_reason(item: SendableObservation) -> str | None:
    if wis2box_settings.sink is None:
        return WIS2_NOT_CONFIGURED_MESSAGE
    local = wis2box_settings.WIS2BOX_WIGOS_ID.rsplit("-", 1)[-1]
    for station in (item.station_id, item.workbook.station_id):
        if station != local:
            return f"Station {station} is not configured for WIS2 publication"
    return None


async def retire_queued_wis2(session: AsyncSession, superseded: list[UUID]) -> None:
    """Stop queued WIS2 files of observations a correction replaces.

    The original and its correction go to one filename, so a retry of the original
    after the correction was delivered would overwrite the corrected data. The row
    lock waits for a delivery already in progress; that file then goes out first and
    the correction follows it. Same transaction as the correction's own row.
    """
    if not superseded:
        return
    stale = await session.scalars(
        select(ERegisterSend)
        .where(
            ERegisterSend.observation_id.in_(superseded),
            ERegisterSend.target == TARGET_WIS2,
            ERegisterSend.status == STATUS_QUEUED,
        )
        .order_by(ERegisterSend.id)
        .with_for_update()
    )
    for row in stale:
        row.status = STATUS_FAILED
        row.next_retry_at = None
        row.last_error = "Replaced by a correction before it was delivered"
        row.detail = {k: v for k, v in (row.detail or {}).items() if k != "content"}


def _wis2_hour_key(station_id: str, observed_at: datetime) -> Any:
    hour = gate.valid_hour(observed_at)
    return func.hashtextextended(f"eregister-wis2:{station_id}:{hour.isoformat()}", 0)


async def lock_wis2_hour(
    session: AsyncSession, station_id: str, observed_at: datetime
) -> None:
    """One at a time for an hour: queue, email, correct, reopen, hold, release, deliver.

    An original and its correction write one filename, so they must not interleave:
    without this an original paused after claiming the gate could commit its send row
    after the correction retired the originals, and be delivered over it. Held to the
    next commit of ``session``.

    Lock order: this lock first, then any ``register_observations`` or send row. A
    request that waited for it while holding one of those could deadlock across the
    two databases, which Postgres cannot see. The shared lock on the station's row
    (the sending switch) may come first: nobody with the hour asks for more than that.
    """
    await session.execute(
        select(func.pg_advisory_xact_lock(_wis2_hour_key(station_id, observed_at)))
    )


async def try_lock_wis2_hour(
    session: AsyncSession, station_id: str, observed_at: datetime
) -> bool:
    """``lock_wis2_hour`` without waiting; False when someone else holds the hour."""
    got = await session.scalar(
        select(func.pg_try_advisory_xact_lock(_wis2_hour_key(station_id, observed_at)))
    )
    return bool(got)


async def lock_hour_of(
    session: AsyncSession, register: AsyncSession, observation_id: UUID
) -> None:
    """Take the WIS2 hour lock of an observation about to be corrected or reopened.

    A file being queued or delivered finishes first, so a reading never stops being
    accepted in the register while its own file is on the way. The station and time of
    a saved row never change, so they are read without a register lock. An unknown
    observation locks nothing; the caller answers the 404.
    """
    row = (
        await register.execute(
            text(
                "SELECT station_id, observed_at FROM register_observations"
                " WHERE id = :id"
            ),
            {"id": str(observation_id)},
        )
    ).first()
    if row is not None:
        await lock_wis2_hour(session, row.station_id, row.observed_at)


REPEAT_SEND_PREFIX = "This observation was already "
HELD_UNTIL = datetime(9999, 12, 31)  # next_retry_at is a naive UTC column
HELD_NOTE = "Held while a correction is pending"


def hold_row(row: ERegisterSend) -> None:
    """Hold one queued file; the caller holds the row lock and commits."""
    row.next_retry_at = HELD_UNTIL
    row.last_error = HELD_NOTE
    row.detail = {**(row.detail or {}), "held_for_correction": True}


async def hold_after_correction(
    session: AsyncSession,
    *,
    station_id: str,
    observed_at: datetime,
    superseded_id: UUID,
) -> None:
    """Hold the queued WIS2 file of an observation a correction has replaced.

    The correction may never be accepted; until it is decided, the replaced reading
    must not go out on a retry. Accepting the correction retires the held file
    (``retire_queued_wis2``); rejecting it releases the file (``release_held_wis2``).
    Takes the same per-hour lock as queueing, so a file being delivered finishes
    first and one being queued is seen. Idempotent.
    """
    await lock_wis2_hour(session, station_id, observed_at)
    held = await session.scalars(
        select(ERegisterSend)
        .where(
            ERegisterSend.observation_id == superseded_id,
            ERegisterSend.target == TARGET_WIS2,
            ERegisterSend.status == STATUS_QUEUED,
        )
        .order_by(ERegisterSend.id)
        .with_for_update()
    )
    for row in held:
        hold_row(row)
    await session.commit()


async def has_held_wis2(session: AsyncSession, original_id: UUID) -> bool:
    """True when a queued WIS2 file of ``original_id`` waits on a correction."""
    rows = await session.scalars(
        select(ERegisterSend).where(
            ERegisterSend.observation_id == original_id,
            ERegisterSend.target == TARGET_WIS2,
            ERegisterSend.status == STATUS_QUEUED,
        )
    )
    return any((row.detail or {}).get("held_for_correction") for row in rows)


async def release_held_wis2(
    session: AsyncSession,
    *,
    station_id: str,
    observed_at: datetime,
    original_id: UUID | None,
    register: AsyncSession,
    rejected_id: UUID | None = None,
) -> None:
    """Let a held file, and the emails its correction stopped, go out again because the
    correction was rejected.

    An hour that is record only (sending switched off, or before ``send_from``) keeps
    them: the file is retired and audited instead, and the emails stay stopped. The rejected report's
    emails stop even if there was nothing to bring back.
    """
    await lock_wis2_hour(session, station_id, observed_at)
    if original_id is not None:
        off = await stations.record_only(register, station_id, observed_at, lock=True)
        held = await session.scalars(
            select(ERegisterSend)
            .where(
                ERegisterSend.observation_id == original_id,
                ERegisterSend.target == TARGET_WIS2,
                ERegisterSend.status == STATUS_QUEUED,
            )
            .order_by(ERegisterSend.id)
            .with_for_update()
        )
        for row in held:
            if (row.detail or {}).get("held_for_correction") and off:
                retire_row(session, row, None, off)
            elif (row.detail or {}).get("held_for_correction"):
                row.next_retry_at = None
                row.last_error = None
                row.detail = {
                    k: v for k, v in row.detail.items() if k != "held_for_correction"
                }
        # A new correction can have taken its place since the reject.
        if not off and await _observation_state(register, original_id) != "superseded":
            await _return_replaced_emails(
                session,
                station_id=station_id,
                observed_at=observed_at,
                original_id=original_id,
            )
    if (
        rejected_id is not None
        and await _observation_state(register, rejected_id) == "rejected"
    ):
        await _stop_rejected_emails(session, rejected_id)
    await session.commit()


async def return_lost_emails(session: AsyncSession, register: AsyncSession) -> None:
    """Do for emails what a crash right after the reject of a correction left undone.

    ``release_held_wis2`` runs after the register has committed the reject. This finds
    an accepted original whose emails are still marked as replaced, and a rejected
    report whose emails still wait. Also without WIS2, so it is a step of the
    five-minute sweep, which commits. A busy hour waits for the next run.
    """
    replaced = ERegisterSend.detail["replaced_email_ids"].is_not(None)
    marked = (
        await session.execute(
            select(
                ERegisterSend.observation_id,
                ERegisterSend.station_id,
                ERegisterSend.observed_at,
                func.bool_or(replaced),
            )
            .where(
                ERegisterSend.target == TARGET_EMAIL,
                ERegisterSend.updated_at >= utc_now() - _LOST_EMAIL_LOOKBACK,
                or_(
                    replaced,
                    (ERegisterSend.status == STATUS_QUEUED)
                    & ERegisterSend.detail["rejected"].as_boolean().is_not(True),
                ),
            )
            .group_by(
                ERegisterSend.observation_id,
                ERegisterSend.station_id,
                ERegisterSend.observed_at,
            )
        )
    ).all()
    if not marked:
        return
    candidates = await register.scalars(
        text(
            "SELECT id FROM register_observations"
            " WHERE id = ANY(CAST(:ids AS uuid[]))"
            " AND (state = 'rejected' OR (state = 'accepted'"
            " AND id = ANY(CAST(:replaced AS uuid[]))))"
        ),
        {
            "ids": [str(observation_id) for observation_id, _, _, _ in marked],
            "replaced": [
                str(observation_id)
                for observation_id, _, _, can_restore in marked
                if can_restore
            ],
        },
    )
    eligible = set(candidates)
    for observation_id, station_id, observed_at, can_restore in marked:
        if observation_id not in eligible:
            continue
        moment = observed_at.replace(tzinfo=UTC)
        if not await try_lock_wis2_hour(session, station_id, moment):
            continue
        # Read under the lock: a correction can be approved at this moment.
        state = await _observation_state(register, observation_id)
        if state == "rejected":
            await _stop_rejected_emails(session, observation_id)
        elif (
            can_restore
            and state == "accepted"
            and not await stations.record_only(register, station_id, moment, lock=True)
        ):
            await _return_replaced_emails(
                session,
                station_id=station_id,
                observed_at=moment,
                original_id=observation_id,
            )


async def release_lost_holds(session: AsyncSession, register: AsyncSession) -> int:
    """Release held files whose observation is accepted; returns how many.

    Rejecting a correction commits in the register, then ``release_held_wis2`` runs;
    a crash between the two leaves the file of an accepted reading held for ever. The
    publisher calls this before each run. The state is read without the hour lock:
    a file released just as a new correction arrives is held again by the publisher,
    which reads the state under the lock. A busy hour is left for the next run, and an
    hour past the 31-day window stays held: like recover and publish, a late release
    does not reach back further (#4291).
    """
    held = (
        await session.execute(
            select(
                ERegisterSend.observation_id,
                ERegisterSend.station_id,
                ERegisterSend.observed_at,
            ).where(
                ERegisterSend.target == TARGET_WIS2,
                ERegisterSend.status == STATUS_QUEUED,
                ERegisterSend.next_retry_at == HELD_UNTIL,
            )
        )
    ).all()
    recent = {
        row.observation_id: row
        for row in held
        if missing_hours.within_window(row.observed_at)
    }
    if not recent:
        return 0
    accepted = (
        await register.scalars(
            text(
                "SELECT id FROM register_observations"
                " WHERE id = ANY(CAST(:ids AS uuid[])) AND state = 'accepted'"
            ),
            {"ids": [str(key) for key in recent]},
        )
    ).all()
    released = 0
    for observation_id in accepted:
        # No register lock is kept while the next hour's lock is taken.
        await register.rollback()
        row = recent[observation_id]
        observed_at = row.observed_at.replace(tzinfo=UTC)
        if not await try_lock_wis2_hour(session, row.station_id, observed_at):
            continue
        await release_held_wis2(
            session,
            station_id=row.station_id,
            observed_at=observed_at,
            original_id=observation_id,
            register=register,
        )
        released += 1
        logger.warning(
            "Ended a hold left by a crash: the held observation is accepted",
            extra={"observation_id": str(observation_id)},
        )
    return released


SENDING_OFF_MESSAGE = (
    "Sending is switched off for this station: its observations are recorded "
    "only, with no WIS2 file or email"
)


async def record_only_message(
    register: AsyncSession, station_id: str, reason: stations.RecordOnly
) -> str:
    """What the person is told when an hour is record only."""
    if reason is stations.RecordOnly.SWITCHED_OFF:
        return SENDING_OFF_MESSAGE
    first = await stations.send_from(register, station_id)
    return (
        f"eRegister sends this station's hours from {first:%d %b %Y %H%M} UTC. "
        "This earlier hour is recorded only, with no WIS2 file or email"
    )


async def _require_sending(
    session: AsyncSession,
    register: AsyncSession,
    item: SendableObservation,
    observation_id: UUID,
    user: User,
    target: str,
) -> None:
    """Refuse, and audit, a send of an hour that is record only."""
    reason = await stations.record_only(
        register, item.station_id, item.observed_at, lock=True
    )
    if reason is None:
        return
    message = await record_only_message(register, item.station_id, reason)
    await _audit_record_only(session, item, observation_id, user, target, reason)
    raise SendRefusedByPolicyError(message)


async def _audit_record_only(
    session: AsyncSession,
    item: SendableObservation,
    observation_id: UUID,
    user: User,
    target: str,
    reason: stations.RecordOnly,
) -> None:
    """Audit a send refused because the hour is record only (#4228)."""
    audit_service.set_actor(session, user.id)
    await audit_service.record_change(
        session,
        entity_type="eregister_send_refused",
        entity_id=str(observation_id),
        record_type="eregister_send_refused",
        record_id=str(observation_id),
        action="refused",
        changes={
            "station_id": (None, item.station_id),
            "target": (None, target),
            "reason": (None, str(reason)),
        },
    )
    await session.commit()


async def _audit_stopped_mail(session: AsyncSession, log: ERegisterSend) -> None:
    """Audit an email that the last check before a try stopped as record only."""
    before = session.info.get(ACTOR_KEY)
    audit_service.set_actor(session, None)
    try:
        await audit_service.record_change(
            session,
            entity_type="eregister_send_refused",
            entity_id=str(log.observation_id),
            record_type="eregister_send_refused",
            record_id=str(log.observation_id),
            action="refused",
            changes={
                "station_id": (None, log.station_id),
                "target": (None, log.target),
                "reason": (None, RECORD_ONLY_MAIL),
            },
        )
    finally:
        audit_service.set_actor(session, before)


def _sends_key(station_id: str) -> Any:
    return func.hashtextextended(f"eregister-sends:{station_id}", 0)


async def lock_station_sends(session: AsyncSession, station_id: str) -> None:
    """Serialise queueing with the switch-off sweep for one station.

    Held to the commit of the send row. ``retire_for_switch_off`` takes it after the
    switch is committed, so a send that saw the switch on has its row committed
    before the sweep looks, and a later one sees the switch off.
    """
    await session.execute(select(func.pg_advisory_xact_lock(_sends_key(station_id))))


async def _try_lock_station_sends(session: AsyncSession, station_id: str) -> bool:
    """``lock_station_sends`` without waiting; False when someone else holds it."""
    got = await session.scalar(
        select(func.pg_try_advisory_xact_lock(_sends_key(station_id)))
    )
    return bool(got)


SWITCHED_OFF_ERROR = (
    "Sending was switched off for this station before this was delivered"
)
BEFORE_SEND_FROM_ERROR = (
    "This hour is before the first one eRegister may send for this station"
)


def _stage_retired_audit(
    session: AsyncSession,
    row: ERegisterSend,
    actor_id: UUID | None,
    reason: stations.RecordOnly,
) -> None:
    audit_service.set_actor(session, actor_id)
    audit_service.stage_entry(
        session,
        entity_type="eregister_send_refused",
        entity_id=str(row.observation_id),
        record_type="eregister_send_refused",
        record_id=str(row.observation_id),
        organisation_id=None,
        action="refused",
        changes=[
            {"field": "station_id", "old": None, "new": row.station_id},
            {"field": "target", "old": None, "new": row.target},
            {"field": "reason", "old": None, "new": str(reason)},
        ],
    )


def retire_row(
    session: AsyncSession,
    row: ERegisterSend,
    actor_id: UUID | None,
    reason: stations.RecordOnly = stations.RecordOnly.SWITCHED_OFF,
) -> None:
    """Stop one queued send because its hour is record only; audited.

    The caller commits and holds the row lock.
    """
    row.status = STATUS_FAILED
    row.next_retry_at = None
    row.last_error = (
        SWITCHED_OFF_ERROR
        if reason is stations.RecordOnly.SWITCHED_OFF
        else BEFORE_SEND_FROM_ERROR
    )
    row.refused_by_policy = True
    row.detail = {
        **{k: v for k, v in (row.detail or {}).items() if k != "content"},
        "refused": True,
        "policy": True,
    }
    _stage_retired_audit(session, row, actor_id, reason)


async def _skip_undelivered_mail(
    session: AsyncSession, row: ERegisterSend
) -> Sequence[OutboundEmail]:
    ids = [UUID(value) for value in (row.detail or {}).get("email_ids", [])]
    if not ids:
        return []
    # Read fresh: the session can hold these rows from before, and a mail that left
    # meanwhile must stay sent.
    mails = await session.scalars(
        select(OutboundEmail)
        .where(OutboundEmail.id.in_(ids))
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    deliveries = mails.all()
    for mail in deliveries:
        if mail_transitions.is_waiting(mail):
            mail_transitions.mark_skipped(mail, SWITCHED_OFF_ERROR)
    return deliveries


async def retire_for_switch_off(
    session: AsyncSession, *, station_id: str, actor_id: UUID | None
) -> int:
    """Retire every undelivered WIS2 file and eRegister email of a station.

    Run after the switch-off is committed in the register. Queued, retrying and
    held WIS2 rows become failed by policy; the outbox mail of queued email sends
    is skipped (the worker settles only pending mail). One audit row per send.
    """
    await lock_station_sends(session, station_id)
    rows = await session.scalars(
        select(ERegisterSend)
        .where(
            ERegisterSend.station_id == station_id,
            ERegisterSend.status == STATUS_QUEUED,
        )
        .order_by(ERegisterSend.id)
        .with_for_update()
    )
    retired = 0
    for row in rows:
        mails: Sequence[OutboundEmail] = []
        if row.target == TARGET_EMAIL:
            # Mail that already left is sent, not refused: settle first.
            await settle_email(session, row)
            if row.status != STATUS_QUEUED:
                continue
            mails = await _skip_undelivered_mail(session, row)
        retire_row(session, row, actor_id)
        if mails:
            delivered, undelivered = _mail_outcomes(mails)
            failed = _unplanned_mail(row, undelivered)
            failed_count = sum(mail.last_error != SWITCHED_OFF_ERROR for mail in failed)
            stopped = len(undelivered) - failed_count
            _describe_partial_email(row, delivered, stopped, failed_count)
        retired += 1
    await session.commit()
    return retired


async def _replaces_a_file(session: AsyncSession, superseded: list[UUID]) -> bool:
    """Whether an observation that this one replaces had a WIS2 file.

    Then the new file is a correction, whoever holds the hour and however often it was
    tried: the network may have the earlier one. A refused hand-off has no ``key``,
    because nothing was queued then.
    """
    if not superseded:
        return False
    found = await session.scalar(
        select(ERegisterSend.id)
        .where(
            ERegisterSend.observation_id.in_(superseded),
            ERegisterSend.target == TARGET_WIS2,
            ERegisterSend.detail["key"].as_string().is_not(None),
        )
        .limit(1)
    )
    return found is not None


async def queue_wis2(
    *,
    session: AsyncSession,
    register: AsyncSession,
    item: SendableObservation,
    observation_id: UUID,
    user: User,
    resend: bool,
) -> ObservationSend:
    del resend  # WIS2 files are never repeated (ADR-0032)
    await lock_station_sends(session, item.station_id)
    await _require_sending(session, register, item, observation_id, user, TARGET_WIS2)
    reason = wis2_unavailable_reason(item)
    if reason:
        if wis2box_settings.sink is None:
            raise AppException(reason, 409)
        # A configured sink publishes its own station only.
        raise SendRefusedByPolicyError(reason)
    await lock_wis2_hour(session, item.station_id, item.observed_at)
    await _require_unchanged(register, item, observation_id, SENDABLE_ACCEPTED_STATES)
    # The gate comes first: an hour owned by the automatic source is never
    # queued, and a station-hour is claimed by one observation only. A WIS2
    # file is never queued twice, so `resend` does not apply here.
    superseded = (
        await gate.ancestors(register, observation_id)
        if item.row.get("supersedes_id")
        else []
    )
    correction = await _replaces_a_file(session, superseded)
    claimed = await gate.claim_manual_hour(
        register,
        station_id=item.station_id,
        observed_at=item.observed_at,
        observation_id=observation_id,
        actor=str(user.id),
        supersedes=superseded,
    )
    try:
        await _claim(session, observation_id, TARGET_WIS2, resend=False)
        await retire_queued_wis2(session, superseded)
    except BaseException:
        if claimed:
            await gate.release_hour(
                register,
                station_id=item.station_id,
                observed_at=item.observed_at,
                observation_id=observation_id,
            )
        raise
    observed = item.observed_at.astimezone(UTC)
    # The correction count is also the BUFR update sequence number, so a corrected
    # file differs from the original even when its values match.
    row = encode.wis2_row(
        item.workbook,
        item.decoded,
        observed,
        wis2box_settings,
        update_sequence=item.correction_sequence if correction else 0,
    )
    filename = encode.wis2_filename(wis2box_settings, observed)
    key = f"{wis2box_settings.WIS2BOX_TOPIC_HIERARCHY.strip('/')}/{filename}"
    log = ERegisterSend(
        observation_id=observation_id,
        station_id=item.station_id,
        observed_at=observed.replace(tzinfo=None),
        target=TARGET_WIS2,
        status=STATUS_QUEUED,
        detail={
            "key": key,
            "filename": filename,
            "content": encode.wis2_csv(row),
            # The CSV carries the correction count as update_sequence_number
            # (BUFR Section 1); the COR flag and BBB indicator also live here
            # and in the email.
            "correction": correction,
            "correction_indicator": item.correction_indicator if correction else None,
        },
        created_by=user.id,
    )
    session.add(log)
    await session.commit()
    await session.refresh(log)
    return _to_read(log)


async def list_sends(
    session: AsyncSession, observation_id: UUID
) -> list[ObservationSend]:
    result = await session.scalars(
        select(ERegisterSend)
        .where(ERegisterSend.observation_id == observation_id)
        .order_by(ERegisterSend.created_at.desc())
    )
    logs = list(result)
    changed = False
    # Read again under the row lock, so that a change made meanwhile is not undone. A row
    # that somebody else is changing is shown as it was.
    open_mail = await session.scalars(
        select(ERegisterSend)
        .where(
            ERegisterSend.observation_id == observation_id,
            ERegisterSend.target == TARGET_EMAIL,
            ERegisterSend.status == STATUS_QUEUED,
        )
        .order_by(ERegisterSend.id)
        .with_for_update(skip_locked=True)
        .execution_options(populate_existing=True)
    )
    for log in open_mail.all():
        changed |= await settle_email(session, log)
    if changed:
        await session.commit()
    return [_to_read(log) for log in logs]


EXPIRED_RECORD = "Delivery record expired before this send was checked"


OUT_OF_TIME = "Not sent within the time it was useful"
#: A try that began in time may end a little later.
_LAST_TRY = timedelta(minutes=5)


def _has_no_limit(log: ERegisterSend) -> bool:
    """Whether a server from before the time limit queued this email."""
    return not (log.detail or {}).get("useful_until")


def useful_until(log: ERegisterSend) -> datetime:
    """When the tries of this email stop. An email without a limit of its own counts
    from the time of the observation."""
    value = (log.detail or {}).get("useful_until")
    if value:
        return datetime.fromisoformat(value)
    return log.observed_at + timedelta(
        minutes=eregister_settings.OBS_EMAIL_USEFUL_MINUTES
    )


async def is_trying(session: AsyncSession, log: ERegisterSend) -> bool:
    """Whether an email of this row still waits that no other report replaced."""
    detail = log.detail or {}
    if detail.get("rejected"):
        return False
    ids = set(detail.get("email_ids", [])) - set(detail.get("replaced_email_ids", []))
    found = await session.scalar(
        select(OutboundEmail.id)
        .where(
            OutboundEmail.id.in_([UUID(value) for value in ids]),
            mail_transitions.waiting(OutboundEmail),
        )
        .limit(1)
    )
    return found is not None


def _mail_outcomes(mails: Sequence[OutboundEmail]) -> tuple[int, list[OutboundEmail]]:
    undelivered = [
        mail for mail in mails if mail.status != OutboundEmailStatus.SENT.value
    ]
    return len(mails) - len(undelivered), undelivered


def _unplanned_mail(
    log: ERegisterSend, undelivered: list[OutboundEmail]
) -> list[OutboundEmail]:
    if log.detail.get("rejected"):
        return []
    replaced = set(log.detail.get("replaced_email_ids", []))
    return [
        mail
        for mail in undelivered
        if str(mail.id) not in replaced
        and mail.last_error
        not in {mail_recipients.HELD, REJECTED_MAIL, RECORD_ONLY_MAIL}
    ]


def _describe_partial_email(
    log: ERegisterSend, delivered: int, stopped: int, failed: int, unknown: int = 0
) -> None:
    if not delivered or not (stopped or failed or unknown):
        return
    total = delivered + stopped + failed + unknown
    outcomes = ", ".join(
        f"{count} {label}"
        for count, label in (
            (stopped, "stopped"),
            (failed, "failed"),
            (unknown, "unknown"),
        )
        if count
    )
    log.last_error = f"Email reached {delivered} of {total} recipients ({outcomes})"
    log.detail = {**log.detail, "partial_delivery": True}


async def settle_email(session: AsyncSession, log: ERegisterSend) -> bool:
    """Mirror the outbox: sent when every mail left, failed when one gave up.

    A mail that is still in the queue after its useful time counts as given up: the
    outbox will not send it, and staff must not wait for its next turn to hear so. When
    every missing mail was stopped by design (its report was rejected or replaced, or
    this is a test environment) the row is marked as such, and duty staff are not told."""
    ids = [UUID(value) for value in log.detail.get("email_ids", [])]
    if not ids:
        return False
    mails = list(
        await session.scalars(select(OutboundEmail).where(OutboundEmail.id.in_(ids)))
    )
    max_attempts = notification_settings.NOTIFICATIONS_MAX_ATTEMPTS
    waiting = [
        mail
        for mail in mails
        if mail_transitions.is_waiting(mail)
        # A retry with no attempt left is given up at the next drain run.
        and (
            mail.status == OutboundEmailStatus.PENDING.value
            or mail.attempts < max_attempts
        )
    ]
    until = useful_until(log)
    out_of_time = utc_now() > until + _LAST_TRY
    if waiting and not out_of_time:
        return False
    delivered, gave_up = _mail_outcomes(mails)
    missing = _unplanned_mail(log, gave_up)
    stopped = len(gave_up) - len(missing)
    if any(mail.last_error == RECORD_ONLY_MAIL for mail in gave_up):
        await _audit_stopped_mail(session, log)
    unknown = len(set(ids)) - len(mails)
    if unknown:
        # The retention purge removes final delivery records after 90 days (#1629).
        log.status = STATUS_FAILED
        log.last_error = EXPIRED_RECORD
        _describe_partial_email(log, delivered, stopped, len(missing), unknown)
        return True
    if gave_up:
        log.status = STATUS_FAILED
        if missing:
            reason = OUT_OF_TIME if missing[0] in waiting else missing[0].last_error
            log.last_error = (reason or "Email delivery failed")[:1000]
            log.detail = {**log.detail, "not_sent": len(missing)}
        else:
            first = gave_up[0]
            if log.detail.get("rejected") or first.last_error == REJECTED_MAIL:
                log.last_error = REJECTED_MAIL
            elif str(first.id) in log.detail.get("replaced_email_ids", []):
                log.last_error = REPLACED_MAIL
            elif first.last_error == RECORD_ONLY_MAIL:
                log.last_error = RECORD_ONLY_MAIL
            else:
                log.last_error = mail_recipients.HELD
            log.refused_by_policy = True
            log.detail = {**log.detail, "refused": True, "policy": True}
        _describe_partial_email(log, delivered, stopped, len(missing))
        return True
    log.status = STATUS_SENT
    log.sent_at = max(mail.sent_at or utc_now() for mail in mails)
    return True


HAND_OFF_STOPPED_MESSAGE = (
    "The database did not answer in time. When nothing else is listed for this report, "
    "send it by hand."
)
HAND_OFF_FAILED_MESSAGE = (
    "An unexpected error stopped this send. When nothing else is listed for this "
    "report, send it by hand."
)


async def dispatch_after_acceptance(
    *,
    session: AsyncSession,
    register: AsyncSession,
    observation_id: UUID,
    user: User,
) -> None:
    """Queue WIS2 and email once the observer has accepted.

    Best effort: a hand-off that is refused (hour owned by the automatic source,
    WIS2 or recipients not configured) never undoes the acceptance. It is recorded
    as a failed send with the reason, so the send history explains why nothing went.
    So is one that a database error stopped, such as a wait for the lock of the hour
    past the limit of a query, or any other unexpected error: the other target is
    still tried. An hour older than the 31-day window is never sent to WIS2 (refused
    by policy).
    """
    # A refused hand-off rolls the session back, which expires the user object; keep
    # the id so the failed-send record and the next hand-off do not touch it.
    actor_id = user.id
    for target in (TARGET_WIS2, TARGET_EMAIL):
        item: SendableObservation | None = None
        try:
            item = await load_sendable(register, observation_id, require_accepted=True)
            if target == TARGET_WIS2:
                # An hour past the 31-day window is not published (#4291): skip and
                # record it, as the recover and publish routes refuse it.
                missing_hours.require_within_window(item.observed_at)
                await queue_wis2(
                    session=session,
                    register=register,
                    item=item,
                    observation_id=observation_id,
                    user=user,
                    resend=False,
                )
            else:
                await queue_email(
                    session=session,
                    register=register,
                    item=item,
                    observation_id=observation_id,
                    user=user,
                    resend=False,
                )
        except Exception as exc:
            await session.rollback()
            detail = str(getattr(exc, "detail", None) or getattr(exc, "message", ""))
            if not isinstance(exc, (HTTPException, AppException)):
                # Its own text can hold the query or the report. The transaction in
                # the register can be broken too, and it holds the shared lock on
                # the station.
                await register.rollback()
                if isinstance(exc, DBAPIError):
                    detail = HAND_OFF_STOPPED_MESSAGE
                else:
                    detail = HAND_OFF_FAILED_MESSAGE
                    # The class only: the message can quote the report.
                    logger.error(
                        "eRegister %s hand-off failed",
                        target,
                        extra={"error_type": type(exc).__name__},
                    )
            logger.info(
                "eRegister %s hand-off skipped after acceptance: %s", target, detail
            )
            if user in session:
                await session.refresh(user)
            if item is not None and not detail.startswith(REPEAT_SEND_PREFIX):
                try:
                    await _record_refused(
                        session,
                        item,
                        observation_id,
                        target,
                        detail,
                        actor_id,
                        by_policy=detail == missing_hours.AGE_REFUSAL
                        or _unconfigured_by_design(detail)
                        or isinstance(
                            exc, (gate.PublishGateError, SendRefusedByPolicyError)
                        ),
                    )
                except Exception:
                    # The acceptance is already committed; never turn it into a 500.
                    await session.rollback()
                    logger.exception("Could not record the refused %s hand-off", target)


async def _record_refused(
    session: AsyncSession,
    item: SendableObservation,
    observation_id: UUID,
    target: str,
    reason: str,
    actor_id: UUID,
    *,
    by_policy: bool,
) -> None:
    """Keep a refused automatic hand-off visible in the send history.

    ``detail.policy`` marks a refusal by design (the hour belongs to the automatic
    source, another station, a replaced observation): the failed-send duty alert
    skips those, and so does the daily send monitoring, through the
    ``refused_by_policy`` column (its database role cannot read ``detail``). A missing configuration is not marked, so duty
    still hears about it (#2789), except on staging, which has no sink or
    recipients by design (#2788, #2790).
    """
    session.add(
        ERegisterSend(
            observation_id=observation_id,
            station_id=item.station_id,
            observed_at=item.observed_at.astimezone(UTC).replace(tzinfo=None),
            target=target,
            status=STATUS_FAILED,
            attempts=0,
            last_error=reason[:1000],
            detail={"refused": True, "policy": by_policy},
            refused_by_policy=by_policy,
            created_by=actor_id,
        )
    )
    await session.commit()
