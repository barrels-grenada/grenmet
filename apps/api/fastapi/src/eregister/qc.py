"""Acceptance, review, rejection and reopening of register observations.

States: ``draft`` (``qc_pending`` once reopened) -> ``accepted``, plus
``rejected`` and ``superseded`` (a correction replaced it, ``entries.correct``).

* ``accept``: the observer, or any other register staff member, alone. WIS2 and
  email go out from here (``sends.dispatch_after_acceptance``).
* ``review``: optional, by register staff other than the observer: ``reviewed``
  or ``query`` with a note. It is recorded on the row and audited, changes no
  state and never holds anything back.
* ``reject``: draft or qc_pending. ``reopen``: accepted or rejected, back to
  ``qc_pending``; both are refused once a WIS2 file was queued or sent (correct
  the observation with a new one instead).
* ``override_bufr``: register QC, never the observer of this row or of any row it
  corrects. Lets a failed or mismatched BUFR check pass for sending on the current
  record only; it changes no state and no BUFR bytes or validity.

The observation row lives in the separate register database and the audit
trail in the application database, so the two cannot share a transaction. The
state change commits first; the audit entry follows in its own commit.
"""

import logging
from collections.abc import Mapping
from datetime import UTC, date, datetime, timedelta
from typing import Any, Literal, NamedTuple
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import bindparam, func, select, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.auth import shown_names
from src.auth.models import User
from src.eregister.exceptions import HourHeldError, ObservationNotFoundError
from src.exceptions import AppException, AppValidationError, AuthorizationError
from src.iwxxm import document as iwxxm_document
from src.utils.datetime import utc_now
from src.utils.text import clean_reason

from . import (
    corrections,
    encodings,
    entries,
    gate,
    ingest,
    metar,
    sends,
    stations,
    transitions,
)
from .encoders import bufr
from .models import STATUS_QUEUED, STATUS_SENT, TARGET_WIS2, ERegisterSend
from .public import GRENADA_OFFSET
from .schemas import RegisterObservationRead
from .transitions import RegisterState

logger = logging.getLogger(__name__)

# The states and the table of allowed moves live in transitions.py (a leaf module,
# so entries and sends can use the same table without importing this one).
QcAction = Literal["accept", "reject", "reopen"]

AUDIT_ENTITY = "eregister_observation"
REASON_REQUIRED: frozenset[QcAction] = frozenset({"reject", "reopen"})
MIN_REASON = 3


def _reason(action: QcAction, reason: str | None) -> str | None:
    clean = (reason or "").strip() or None
    if action in REASON_REQUIRED and (clean is None or len(clean) < MIN_REASON):
        raise AppValidationError(f"A reason is required to {action} an observation")
    return clean


async def _already_sent_to_wis2(
    app_session: AsyncSession, observation_id: UUID
) -> bool:
    count = await app_session.scalar(
        select(func.count())
        .select_from(ERegisterSend)
        .where(
            ERegisterSend.observation_id == observation_id,
            ERegisterSend.target == TARGET_WIS2,
            ERegisterSend.status.in_((STATUS_QUEUED, STATUS_SENT)),
        )
    )
    return bool(count)


async def _lock(register: AsyncSession, observation_id: UUID) -> dict[str, Any]:
    result = await register.execute(
        text("SELECT * FROM register_observations WHERE id = :id FOR UPDATE"),
        {"id": str(observation_id)},
    )
    found = result.mappings().first()
    if found is None:
        await register.rollback()
        raise ObservationNotFoundError()
    return dict(found)


async def _audit(
    app_session: AsyncSession,
    *,
    user: User,
    observation_id: UUID,
    action: str,
    changes: dict[str, tuple[Any, Any]],
) -> None:
    audit_service.set_actor(app_session, user.id)
    await audit_service.record_change(
        app_session,
        entity_type=AUDIT_ENTITY,
        entity_id=str(observation_id),
        record_type=AUDIT_ENTITY,
        record_id=str(observation_id),
        action=action,
        changes=changes,
    )
    await app_session.commit()


async def audit_correction(
    app_session: AsyncSession,
    *,
    user: User,
    original_id: UUID,
    correction: dict[str, Any],
    reason: str | None,
    sequence: int,
) -> None:
    """Audit a saved correction on both rows (the original is kept, never edited)."""
    correction_id = UUID(str(correction["id"]))
    await _audit(
        app_session,
        user=user,
        observation_id=original_id,
        action="correct",
        changes={
            "state": (None, "superseded"),
            "superseded_by": (None, str(correction_id)),
        },
    )
    await _audit(
        app_session,
        user=user,
        observation_id=correction_id,
        action="correct",
        changes={
            "supersedes_id": (None, str(original_id)),
            "reason": (None, (reason or "").strip() or None),
            "correction_indicator": (None, corrections.bbb_indicator(sequence)),
        },
    )


_STORE_ENCODINGS = text(
    """
    UPDATE register_observations
    SET iwxxm = CAST(:iwxxm AS jsonb), bufr = CAST(:bufr AS jsonb)
    WHERE id = :id
    RETURNING *
    """
).bindparams(
    bindparam("iwxxm", type_=JSONB(none_as_null=True)),
    bindparam("bufr", type_=JSONB(none_as_null=True)),
)


async def _store_encodings(
    register: AsyncSession, row: dict[str, Any]
) -> dict[str, Any]:
    """Build the IWXXM METAR and the BUFR of the accepted SYNOP and store both on the row.

    Same register transaction as the acceptance, so a row is never accepted without its
    records. The encoders run in a thread (the IWXXM schema loads once per process).
    An encoder failure or a gap is stored in the record's ``errors``; it never blocks
    acceptance. Sending is refused by ``sends.load_sendable`` while the BUFR is not valid.
    Nothing is sent here (owner rule: report, never send).
    """
    body = row["body"] or {}
    try:
        station = await stations.pressure_for(register, str(row["station_id"]))
    except Exception:
        # Without the station's amounts neither record can be trusted: store both as errors.
        logger.exception(
            "eRegister pressure settings lookup failed; encodings stored as errors"
        )
        iwxxm_record = iwxxm_document.failed_record(encodings.ENCODER_FAILED)
        bufr_record = bufr.failed_record(encodings.ENCODER_FAILED)
    else:
        iwxxm_record = await encodings.run_encoder(
            "IWXXM",
            encodings.iwxxm_record_for_row,
            iwxxm_document.failed_record(encodings.ENCODER_FAILED),
            body=body,
            station=station,
            observed_at=row["observed_at"],
            aerodrome_icao=str(row["aerodrome_icao"] or metar.ICAO),
            correction=row.get("supersedes_id") is not None,
        )
        bufr_record = await encodings.run_encoder(
            "BUFR",
            encodings.bufr_record_for_row,
            bufr.failed_record(encodings.ENCODER_FAILED),
            body=body,
            station=station,
            observed_at=row["observed_at"],
        )
    result = await register.execute(
        _STORE_ENCODINGS,
        {"iwxxm": iwxxm_record, "bufr": bufr_record, "id": str(row["id"])},
    )
    return dict(result.mappings().one())


def _whole_seconds(moment: datetime) -> datetime:
    """The API shows ``updated_at`` to the second, so compare at that precision."""
    return moment.replace(microsecond=0)


def _check_version(updated_at: datetime, seen_updated_at: datetime | None) -> None:
    if seen_updated_at is None:
        return
    if _whole_seconds(updated_at) != _whole_seconds(seen_updated_at):
        raise AppException(
            "The observation was saved or decided since you opened it; open it again",
            409,
        )


async def transition(
    *,
    register: AsyncSession,
    app_session: AsyncSession,
    observation_id: UUID,
    user: User,
    action: QcAction,
    reason: str | None,
    seen_updated_at: datetime | None = None,
) -> RegisterObservationRead:
    clean_reason = _reason(action, reason)
    if action == "reopen":
        # The only way out of ``accepted`` besides a correction. Taken before the send
        # check, so a WIS2 file being queued is seen and refuses the reopen (#2597).
        await sends.lock_hour_of(app_session, register, observation_id)
    row = await _lock(register, observation_id)
    target = transitions.fixed_target(action)
    previous: RegisterState = row["state"]
    try:
        _check_version(row["updated_at"], seen_updated_at)
        transitions.guard(
            previous,
            action,
            refusal=f"Cannot {action} an observation that is {previous}",
        )
        if action == "accept":
            if row["kind"] != "SYNOP":
                raise AppException("Only SYNOP observations go through QC", 409)
            entries.require_valid_synop(
                row["body"] or {}, row["observed_at"], stored=True
            )
        else:
            transitions.guard(
                previous,
                action,
                refusal="Already queued or sent to WIS2; correct it with a new observation",
                wis2_sent=await _already_sent_to_wis2(app_session, observation_id),
            )
            if action == "reopen" and previous == "rejected":
                # A rejected row left the live set, so the hour may have been keyed
                # again. Same lock as saving; a rejected row is never row-locked by a
                # save, so taking it after the row lock cannot deadlock.
                await entries.lock_key(
                    register,
                    str(row["station_id"]),
                    row["observed_at"],
                    str(row["kind"]),
                )
                if await entries.live_row(
                    register,
                    str(row["station_id"]),
                    row["observed_at"],
                    str(row["kind"]),
                ):
                    raise HourHeldError()
    except AppException, HTTPException:
        # HTTPException: the SYNOP refusal from entries.require_valid_synop.
        await register.rollback()
        raise
    restored: Restored | None = None
    try:
        updated = await _set_state(
            register, observation_id, user, target, clean_reason, action
        )
        saved = dict(updated.mappings().one())
        if action == "accept":
            saved = await _store_encodings(register, row)
        if action == "reject" and row.get("supersedes_id"):
            # The rejected correction has left the live set, so the original returns
            # to it in the same transaction. No save lock here: row locks are taken
            # in one order (this row, then the original) and the unique index
            # decides a race with a concurrent save (409 below).
            restored = await _restore_original(
                register,
                row,
                observation_id,
                str(user.id),
                app_session=app_session,
            )
            # Same transaction and the original's row lock: the stored values
            # follow the reject atomically (#4282); a failure there is contained
            # in its own savepoint and leaves the values as they were.
            await ingest.restore_after_reject(register, observation_id)
    except IntegrityError as exc:
        await register.rollback()
        if action not in ("reopen", "reject"):
            raise
        raise AppException(
            "Another observation now holds this hour; correct that one instead", 409
        ) from exc
    await register.commit()
    if restored is not None:
        # The reading the rejected correction replaced stands again, so release its
        # file. Without a restore the original stays superseded and its file stays held.
        await sends.release_held_wis2(
            app_session,
            station_id=str(row["station_id"]),
            observed_at=row["observed_at"],
            original_id=UUID(str(row["supersedes_id"])),
            register=register,
        )
    await _audit(
        app_session,
        user=user,
        observation_id=observation_id,
        action=action,
        changes={"state": (previous, target), "qc_notes": (None, clean_reason)},
    )
    if restored is not None:
        await _audit(
            app_session,
            user=user,
            observation_id=UUID(str(row["supersedes_id"])),
            action="restore",
            changes={
                "state": ("superseded", restored.state),
                "qc_notes": (restored.notes_before, restored.notes_after),
            },
        )
    return RegisterObservationRead.model_validate(saved)


class Restored(NamedTuple):
    """What restoring an original changed, for the audit entry."""

    state: str
    notes_before: str | None
    notes_after: str | None


async def _restore_original(
    register: AsyncSession,
    correction: dict[str, Any],
    correction_id: UUID,
    actor: str,
    *,
    app_session: AsyncSession,
) -> Restored | None:
    """Put the reading a rejected correction replaced back where it was.

    Only a row that is still ``superseded`` moves; it gets its earlier state
    (``superseded_from``) and its own ``qc_notes`` back, so a never-accepted draft
    stays a draft. A row superseded before migration ``eregister_0005`` remembers
    nothing: when it has a held WIS2 file it was accepted, so it
    returns as ``accepted`` (its earlier notes are not recoverable); otherwise it
    stays superseded (the file is only looked up for such a row). If the correction had taken the publish gate (it was
    accepted, its WIS2 send failed, then it was reopened), the gate returns to an
    original that is accepted again; for any other restored state the correction's
    claim is simply released. Returns what changed, or None when nothing was
    restored.
    """
    original_id = str(correction["supersedes_id"])
    found = (
        (
            await register.execute(
                text(
                    "SELECT state, qc_notes, superseded_from, superseded_qc_notes"
                    " FROM register_observations WHERE id = :id FOR UPDATE"
                ),
                {"id": original_id},
            )
        )
        .mappings()
        .first()
    )
    if found is None or not transitions.can_transition(found["state"], "restore"):
        return None
    earlier = found["superseded_from"]
    if earlier is None and await sends.has_held_wis2(
        app_session, UUID(str(correction["supersedes_id"]))
    ):
        earlier = "accepted"
    if earlier is None:
        return None
    await register.execute(
        text(
            """
            UPDATE register_observations
            SET state = CAST(:earlier AS register_state),
                qc_notes = superseded_qc_notes,
                superseded_from = NULL, superseded_qc_notes = NULL,
                updated_at = now()
            WHERE id = :id
            """
        ),
        {"id": original_id, "earlier": str(earlier)},
    )
    restored = Restored(str(earlier), found["qc_notes"], found["superseded_qc_notes"])
    station_id = str(correction["station_id"])
    hour = gate.valid_hour(correction["observed_at"])
    if restored.state != "accepted":
        # A draft was never published: it cannot hold the hour.
        await gate.release_hour(
            register,
            station_id=station_id,
            observed_at=correction["observed_at"],
            observation_id=correction_id,
            commit=False,
        )
        return restored
    moved = await register.execute(
        text(
            "UPDATE observations.publish_gate SET observation_id = :orig,"
            " claimed_by = :actor, claimed_at = now()"
            " WHERE station_id = :station AND valid_hour = :hour"
            " AND observation_id = :corr RETURNING 1"
        ),
        {
            "orig": original_id,
            "corr": str(correction_id),
            "actor": actor,
            "station": station_id,
            "hour": hour,
        },
    )
    if moved.first() is not None:
        await gate.log_decision(
            register,
            station_id=station_id,
            hour=hour,
            observation_id=UUID(original_id),
            actor=actor,
            reason="Hour returns to the original: its correction was rejected",
        )
    return restored


async def _set_state(
    register: AsyncSession,
    observation_id: UUID,
    user: User,
    target: str,
    clean_reason: str | None,
    action: QcAction,
) -> Any:
    return await register.execute(
        text(
            """
            UPDATE register_observations
            SET state = CAST(:state AS register_state), qc_notes = :notes,
                qc_by = :by, qc_at = :at, updated_at = :at,
                review_outcome = CASE WHEN :clear THEN NULL ELSE review_outcome END,
                review_note = CASE WHEN :clear THEN NULL ELSE review_note END,
                reviewed_by = CASE WHEN :clear THEN NULL ELSE reviewed_by END,
                reviewed_at = CASE WHEN :clear THEN NULL ELSE reviewed_at END
            WHERE id = :id
            RETURNING *
            """
        ),
        {
            "state": target,
            "notes": clean_reason,
            "by": str(user.id),
            "at": utc_now(),
            "id": str(observation_id),
            "clear": action == "reopen",
        },
    )


async def review(
    *,
    register: AsyncSession,
    app_session: AsyncSession,
    observation_id: UUID,
    user: User,
    outcome: str,
    note: str | None,
    seen_updated_at: datetime | None = None,
) -> RegisterObservationRead:
    """Record an optional review; the state and any sending are untouched.

    ``seen_updated_at`` is the version the reviewer opened; a record saved since
    then is a 409, so the mark never lands on a reading nobody looked at. The
    comparison is to the whole second, the precision the API returns, so a change
    within the same second as the version the reviewer saw is not detected.
    """
    clean = (note or "").strip() or None
    if outcome == "query" and (clean is None or len(clean) < MIN_REASON):
        raise AppValidationError("A note is required to raise a query")
    row = await _lock(register, observation_id)
    try:
        if str(row["actor_id"]) == str(user.id):
            raise AuthorizationError(
                "A different person from the observer records the review"
            )
        _check_version(row["updated_at"], seen_updated_at)
        if row["state"] not in transitions.REVIEWABLE_STATES:
            raise AppException(
                f"Cannot review an observation that is {row['state']}", 409
            )
    except AppException:
        await register.rollback()
        raise
    updated = await register.execute(
        text(
            """
            UPDATE register_observations
            SET review_outcome = :outcome, review_note = :note,
                reviewed_by = :by, reviewed_at = :at
            WHERE id = :id
            RETURNING *
            """
        ),
        {
            "outcome": outcome,
            "note": clean,
            "by": str(user.id),
            "at": utc_now(),
            "id": str(observation_id),
        },
    )
    saved = dict(updated.mappings().one())
    await register.commit()
    await _audit(
        app_session,
        user=user,
        observation_id=observation_id,
        action="review",
        changes={
            "review_outcome": (row["review_outcome"], outcome),
            "review_note": (row["review_note"], clean),
        },
    )
    return RegisterObservationRead.model_validate(saved)


_DAY_ROWS = text(
    """
    SELECT id, actor_id, reviewed_at IS NOT NULL AS already,
           review_outcome, review_note, updated_at
    FROM register_observations
    WHERE station_id = :station AND kind = 'SYNOP'
      AND state::text = ANY(CAST(:states AS text[]))
      AND observed_at >= :start AND observed_at < :end
    ORDER BY observed_at
    FOR UPDATE
    """
)

_MARK_REVIEWED = text(
    """
    UPDATE register_observations
    SET review_outcome = :outcome, review_note = :note,
        reviewed_by = :by, reviewed_at = :at
    WHERE id = ANY(CAST(:ids AS uuid[]))
    """
)


class DayReview(NamedTuple):
    reviewed: int
    skipped_own: int
    skipped_already: int
    skipped_changed: int = 0


async def review_day(
    *,
    register: AsyncSession,
    app_session: AsyncSession,
    user: User,
    station_id: str,
    day: date,
    outcome: str,
    note: str | None,
    seen: Mapping[str, datetime] | None = None,
) -> DayReview:
    """Review every reviewable SYNOP of one Grenada local day not yet reviewed.

    Same rules as ``review``: a note is required for a query, and a reviewer never
    reviews a record they recorded (those are skipped and counted). Records that
    already carry a review are left alone. Problems in a record do not exclude it:
    those are for the one-by-one review. State and sending are untouched; each
    mark is audited like ``review``.

    ``seen`` maps record ids to the ``updated_at`` the reviewer loaded. When it is
    given, a record that is not in it or whose version differs (to the whole
    second, as in ``review``) was saved or created since, so it is skipped and
    counted in ``skipped_changed``, never marked. ``None`` keeps the unguarded
    behaviour for older clients.
    """
    clean = (note or "").strip() or None
    if outcome == "query" and (clean is None or len(clean) < MIN_REASON):
        raise AppValidationError("A note is required to raise a query")
    start = datetime(day.year, day.month, day.day, tzinfo=UTC) - GRENADA_OFFSET
    result = await register.execute(
        _DAY_ROWS,
        {
            "station": station_id.strip(),
            "states": sorted(transitions.REVIEWABLE_STATES),
            "start": start,
            "end": start + timedelta(days=1),
        },
    )
    rows = result.mappings().all()
    own = [row for row in rows if str(row["actor_id"]) == str(user.id)]
    others = [row for row in rows if str(row["actor_id"]) != str(user.id)]
    fresh = [row for row in others if not row["already"]]
    if seen is None:
        todo = fresh
    else:
        todo = [
            row
            for row in fresh
            if str(row["id"]) in seen
            and _whole_seconds(row["updated_at"])
            == _whole_seconds(seen[str(row["id"])])
        ]
    if todo:
        await register.execute(
            _MARK_REVIEWED,
            {
                "ids": [str(row["id"]) for row in todo],
                "outcome": outcome,
                "note": clean,
                "by": str(user.id),
                "at": utc_now(),
            },
        )
    await register.commit()
    if todo:
        audit_service.set_actor(app_session, user.id)
        for row in todo:
            await audit_service.record_change(
                app_session,
                entity_type=AUDIT_ENTITY,
                entity_id=str(row["id"]),
                record_type=AUDIT_ENTITY,
                record_id=str(row["id"]),
                action="review",
                changes={
                    "review_outcome": (row["review_outcome"], outcome),
                    "review_note": (row["review_note"], clean),
                },
            )
        await app_session.commit()
    return DayReview(
        reviewed=len(todo),
        skipped_own=len(own),
        skipped_already=len(others) - len(fresh),
        skipped_changed=len(fresh) - len(todo),
    )


BUFR_OVERRIDE_ACTION = "bufr_override"
BUFR_REASON_MIN = 10
BUFR_REASON_MAX = 500

_STORE_BUFR_OVERRIDE = text(
    "UPDATE register_observations SET bufr = CAST(:bufr AS jsonb) WHERE id = :id RETURNING *"
).bindparams(bindparam("bufr", type_=JSONB(none_as_null=True)))


def _bufr_override_reason(reason: str) -> str:
    """The reviewer's reason, cleaned by the shared cleaner, then 10 to 500 characters."""
    try:
        clean = (clean_reason(reason) or "").strip()
    except ValueError as exc:
        raise AppValidationError(str(exc)) from exc
    if not BUFR_REASON_MIN <= len(clean) <= BUFR_REASON_MAX:
        raise AppValidationError(
            f"The reason must be {BUFR_REASON_MIN} to {BUFR_REASON_MAX} characters "
            "after cleaning"
        )
    return clean


_CHAIN_ACTORS = text(
    """
    WITH RECURSIVE chain(id, actor_id, supersedes_id, depth) AS (
      SELECT id, actor_id, supersedes_id, 0 FROM register_observations WHERE id = :id
      UNION ALL
      SELECT o.id, o.actor_id, o.supersedes_id, chain.depth + 1
      FROM register_observations o JOIN chain ON o.id = chain.supersedes_id
      WHERE chain.depth < 50
    )
    SELECT actor_id FROM chain
    """
)


async def _chain_actors(register: AsyncSession, observation_id: UUID) -> set[str]:
    """Who recorded this observation or any observation it supersedes, directly or
    through earlier corrections. None of them may override its BUFR check."""
    result = await register.execute(_CHAIN_ACTORS, {"id": str(observation_id)})
    return {str(row[0]) for row in result if row[0] is not None}


async def override_bufr(
    *,
    register: AsyncSession,
    app_session: AsyncSession,
    observation_id: UUID,
    user: User,
    reason: str,
) -> RegisterObservationRead:
    """Let a failed or mismatched BUFR check pass for sending, recording who, when and why.

    Register QC only (the route checks ``eregister.bufr.override``), and never an observer: not the
    one who recorded this row, nor anyone who recorded a row it supersedes (directly or
    through earlier corrections). The override is stored on the current BUFR record and is
    bound to that record's digest: a correction (a new row) or a re-encoding does not
    carry it. It never changes the message or its validity, and it is audited in the
    application database after the register commit.
    """
    clean = _bufr_override_reason(reason)
    row = await _lock(register, observation_id)
    try:
        if str(user.id) in await _chain_actors(register, observation_id):
            raise AuthorizationError(
                "The observer cannot override the BUFR check of their own observation"
            )
        if row["kind"] != "SYNOP":
            raise AppException("Only SYNOP observations have a BUFR record", 409)
        if row["state"] in transitions.NOT_SENDABLE_STATES:
            raise AppException(f"A {row['state']} observation cannot be sent", 409)
        stored = row.get("bufr")
        current: dict[str, Any] = stored if isinstance(stored, dict) else {}
        if current.get("base64") is None:
            # Never encoded or the encoder failed: encode it now, as the send path does.
            current = bufr.carry_over(
                current, await sends.encode_bufr_now(register, row)
            )
        if current.get("valid") is True:
            raise AppException(
                "The BUFR check passed, so there is nothing to override", 409
            )
    except AppException:
        await register.rollback()
        raise
    recorded = {
        "by": str(user.id),
        "by_name": shown_names.name_of(user),
        "at": utc_now().isoformat(),
        "reason": clean,
        "record_sha256": bufr.record_digest(current),
    }
    result = await register.execute(
        _STORE_BUFR_OVERRIDE,
        {"bufr": bufr.with_override(current, recorded), "id": str(observation_id)},
    )
    saved = dict(result.mappings().one())
    await register.commit()
    await _audit(
        app_session,
        user=user,
        observation_id=observation_id,
        action=BUFR_OVERRIDE_ACTION,
        changes={
            "bufr_override": (None, clean),
            "record_sha256": (None, recorded["record_sha256"]),
        },
    )
    return RegisterObservationRead.model_validate(saved)
