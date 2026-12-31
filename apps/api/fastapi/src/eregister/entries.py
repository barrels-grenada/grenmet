"""Saving, listing and correcting register observations.

One live row exists per station, observation time and kind (partial unique
index ``register_observations_live_key``, migration ``eregister_0004``). A
re-save by the observer updates their own unsent draft in place; any other
change to an hour that already has a live row is a correction: a new row that
supersedes the old one (``supersedes_id``; the old row becomes ``superseded``
and stays visible).
"""

import logging
from collections.abc import Mapping
from datetime import UTC, datetime, timedelta
from typing import Any, Final, Literal, Protocol
from uuid import UUID, uuid4

from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import bindparam, func, select, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import shown_names
from src.eregister.exceptions import ObservationNotFoundError
from src.exceptions import AppException
from src.iwxxm import document as iwxxm_document

from . import (
    cl1_import,
    derive,
    observation_date,
    rules,
    stations,
    transitions,
    value_types,
)
from .encoders import bufr, encode
from .models import STATUS_QUEUED, STATUS_SENT, ERegisterSend
from .schemas import (
    RegisterObservationCorrection,
    RegisterObservationCreate,
    RegisterObservationRead,
    SynopValidationErrorDetail,
    SynopValidationIssue,
    SynopWorkbook,
)

logger = logging.getLogger(__name__)

ISSUE_PREVIEW = 3


def validation_issues(
    body: dict[str, Any],
    observed_at: datetime,
    station: derive.PressureSettings | None = None,
    history: dict[int, SynopWorkbook] | None = None,
    *,
    station_id: str | None = None,
    stored: bool = False,
) -> list[SynopValidationIssue]:
    """Issues for a body. ``stored`` checks a saved body as it is (the record).

    ``station_id`` is the station of the observation; the workbook may name another.
    """
    # First: the workbook below holds text only, so another type would look missing.
    if wrong_types := value_types.check(body):
        return wrong_types
    try:
        workbook = encode.workbook_from_body(body)
    except ValidationError as exc:
        # The body is free-form JSON: a value over a field's length is the client's
        # mistake (422 with the field), not a server error.
        return [
            SynopValidationIssue(
                field=str(error["loc"][0]) if error["loc"] else "body",
                code="invalid_value",
                message=str(error["msg"]),
                severity="error",
            )
            for error in exc.errors()
        ]
    issues, _decoded = rules.validate_synop(
        workbook, station, history, recompute=not stored, station_id=station_id
    )
    return [*issues, *rules.check_observation_time(workbook, observed_at)]


# Hours before the observation whose saved SYNOP the hour-to-hour checks compare with.
HISTORY_HOURS = (1, 3)


async def history_for(
    register: AsyncSession | None, station_id: str | None, observed_at: datetime
) -> dict[int, SynopWorkbook]:
    """The station's saved SYNOP of the previous hour and of 3 hours earlier.

    Rejected and superseded observations do not count. Missing hours are left out; a
    register that cannot be read gives no history (the checks are advice only).
    """
    if register is None or not (station_id or "").strip():
        return {}
    hour_of = {observed_at - timedelta(hours=hours): hours for hours in HISTORY_HOURS}
    try:
        # A savepoint: a failed query must not abort the caller's transaction
        # (correct() holds a row lock and still has to write).
        async with register.begin_nested():
            result = await register.execute(
                text(
                    """
                    SELECT DISTINCT ON (observed_at) observed_at, body
                    FROM register_observations
                    WHERE station_id = :station
                      AND kind = CAST('SYNOP' AS observation_kind)
                      AND observed_at IN :times
                      AND state NOT IN ('rejected', 'superseded')
                    ORDER BY observed_at, created_at DESC
                    """
                ).bindparams(bindparam("times", expanding=True)),
                {
                    "station": (station_id or "").strip(),
                    "times": list(hour_of),
                },
            )
            rows = result.mappings().all()
    except SQLAlchemyError, OSError:
        logger.warning("eRegister hour-to-hour history unavailable", exc_info=True)
        return {}
    found: dict[int, SynopWorkbook] = {}
    for row in rows:
        hours = hour_of.get(row["observed_at"])
        if hours is None or not isinstance(row["body"], dict):
            continue
        try:
            found[hours] = encode.workbook_from_body(row["body"])
        except ValueError:
            # A bad stored body leaves out only its own hour.
            logger.warning(
                "eRegister hour-to-hour history unreadable for -%s h",
                hours,
                exc_info=True,
            )
    return found


def require_valid_synop(
    body: dict[str, Any],
    observed_at: datetime,
    station: derive.PressureSettings | None = None,
    history: dict[int, SynopWorkbook] | None = None,
    *,
    station_id: str | None = None,
    stored: bool = False,
) -> None:
    """422 with the issues when the coded workbook has errors; warnings pass."""
    refuse_errors(
        validation_issues(
            body, observed_at, station, history, station_id=station_id, stored=stored
        )
    )


def _other_station(body: Any, station_id: str) -> list[SynopValidationIssue]:
    """An error when column 4 names another station than the record is kept for.

    The report is encoded from the workbook and filed under the record's station, so
    the two must agree. An empty column 4 is left to the other checks.
    """
    if not isinstance(body, dict):
        return []
    nested = body.get(value_types.WORKBOOK)
    for values in (body, nested if isinstance(nested, dict) else {}):
        named = values.get("station_id")
        if isinstance(named, str) and named.strip() not in ("", station_id):
            return [
                SynopValidationIssue(
                    field="station_id",
                    code="other_station",
                    message=(
                        f"The station number is {named.strip()}, but this observation "
                        f"is kept for station {station_id}. Correct the station number"
                    ),
                    severity="error",
                )
            ]
    return []


def refuse_errors(issues: list[SynopValidationIssue]) -> None:
    """422 with the issues when any is an error."""
    errors = [issue for issue in issues if issue.severity == "error"]
    if errors:
        summary = "; ".join(f"{i.field}: {i.message}" for i in errors[:ISSUE_PREVIEW])
        # Shaped by the documented EregisterValidationError so the two cannot drift.
        # Deliberately HTTPException: the body's detail is an object, and an AppException
        # message is always a string, so the wire body could not stay identical.
        raise HTTPException(
            422,
            detail=SynopValidationErrorDetail(
                message=f"Observation does not pass validation: {summary}",
                issues=issues,
            ).model_dump(),
        )


async def _has_sends(app_session: AsyncSession, observation_id: UUID) -> bool:
    count = await app_session.scalar(
        select(func.count())
        .select_from(ERegisterSend)
        .where(
            ERegisterSend.observation_id == observation_id,
            ERegisterSend.status.in_((STATUS_QUEUED, STATUS_SENT)),
        )
    )
    return bool(count)


async def lock_key(
    register: AsyncSession, station_id: str, observed_at: datetime, kind: str
) -> None:
    await register.execute(
        select(
            func.pg_advisory_xact_lock(
                func.hashtextextended(
                    f"eregister-obs:{station_id}:{observed_at.astimezone(UTC).isoformat()}:{kind}",
                    0,
                )
            )
        )
    )


async def live_row(
    register: AsyncSession, station_id: str, observed_at: datetime, kind: str
) -> dict[str, Any] | None:
    result = await register.execute(
        text(
            """
            SELECT * FROM register_observations
            WHERE station_id = :station AND observed_at = :at
              AND kind = CAST(:kind AS observation_kind)
              AND state NOT IN ('rejected', 'superseded')
            FOR UPDATE
            """
        ),
        {"station": station_id, "at": observed_at, "kind": kind},
    )
    row = result.mappings().first()
    return dict(row) if row else None


async def lock_live_row(
    register: AsyncSession, station_id: str, observed_at: datetime, kind: str
) -> dict[str, Any] | None:
    """The live row of an hour, held until the next commit or rollback.

    Whoever works out a new body from the stored one reads it this way, so that a value
    somebody else adds in between is not lost. ``create`` may follow in the same
    transaction. A caller that saves nothing rolls back, to let the hour go.
    """
    await lock_key(register, station_id, observed_at, kind)
    return await live_row(register, station_id, observed_at, kind)


PRESSURE_NOTE = (
    "The station's pressure settings could not be read when this was saved, so it "
    "was saved without them. Accepting it or sending it encodes this record again."
)


async def _saved_station(
    register: AsyncSession, station_id: str
) -> tuple[derive.PressureSettings | None, dict[str, Any] | None]:
    """The station's pressure amounts for a save, and the notes to store when the lookup fails.

    A failed lookup never fails the save (the acceptance path does the same): the station
    is left out and both encodings are stored as errors that say why. A failed SQL
    statement and any other failure are treated alike.

    The lookup runs in a SAVEPOINT and never rolls back the outer transaction, so the row
    lock correct() holds (and its state guard) still stands after a failure. This is why
    it reads the station directly instead of through ``stations.pressure_for``, whose
    rollback would end the whole transaction and release that lock.
    """
    station = (station_id or "").strip()
    if not station:
        return None, None
    try:
        async with register.begin_nested():
            settings = await stations.get(register, station)
        return stations.pressure_settings(settings), None
    except Exception:
        logger.exception(
            "eRegister pressure settings lookup failed while saving; encodings stored as errors"
        )
        return None, {
            "bufr": bufr.failed_record(PRESSURE_NOTE),
            "iwxxm": iwxxm_document.failed_record(PRESSURE_NOTE),
        }


def _server_records(notes: dict[str, Any] | None) -> dict[str, Any]:
    """The BUFR and IWXXM records a save stores. Clients never supply them: acceptance
    and sending write them, so a client cannot store a valid record or an override."""
    return {
        "bufr": notes["bufr"] if notes else None,
        "iwxxm": notes["iwxxm"] if notes else None,
    }


def _json_params(values: dict[str, Any]) -> dict[str, Any]:
    return {
        "body": values["body"],
        "bufr": values.get("bufr"),
        "iwxxm": values.get("iwxxm"),
    }


_INSERT = text(
    """
    INSERT INTO register_observations
      (id, station_id, station_name, aerodrome_icao, kind, observed_at, issued_at,
       body, raw_tac, bufr, iwxxm, actor_id, supersedes_id, state)
    VALUES (:id, :station_id, :station_name, :aerodrome_icao, CAST(:kind AS observation_kind),
            :observed_at, :issued_at, CAST(:body AS jsonb), :raw_tac, CAST(:bufr AS jsonb),
            CAST(:iwxxm AS jsonb), :actor_id, :supersedes_id,
            CAST(:state AS register_state))
    RETURNING *
    """
).bindparams(
    bindparam("body", type_=JSONB),
    bindparam("bufr", type_=JSONB(none_as_null=True)),
    bindparam("iwxxm", type_=JSONB(none_as_null=True)),
)

_UPDATE = text(
    """
    UPDATE register_observations
    SET station_name = :station_name, aerodrome_icao = :aerodrome_icao,
        issued_at = :issued_at, body = CAST(:body AS jsonb), raw_tac = :raw_tac,
        bufr = CAST(:bufr AS jsonb), iwxxm = CAST(:iwxxm AS jsonb),
        state = CAST(:state AS register_state), updated_at = now(),
        review_outcome = NULL, review_note = NULL,
        reviewed_by = NULL, reviewed_at = NULL
    WHERE id = :id
    RETURNING *
    """
).bindparams(
    bindparam("body", type_=JSONB),
    bindparam("bufr", type_=JSONB(none_as_null=True)),
    bindparam("iwxxm", type_=JSONB(none_as_null=True)),
)


class Recorder(Protocol):
    """Who recorded an entry: a signed-in person, or the id kept with an old hour."""

    @property
    def id(self) -> UUID: ...


async def _mark_checked(
    register: AsyncSession, observation_id: UUID, checked_by: UUID
) -> dict[str, Any]:
    result = await register.execute(
        text(
            """
            UPDATE register_observations
            SET review_outcome = 'reviewed', reviewed_by = :by, reviewed_at = now()
            WHERE id = :id
            RETURNING *
            """
        ),
        {"id": str(observation_id), "by": str(checked_by)},
    )
    return dict(result.mappings().one())


async def create(
    *,
    register: AsyncSession,
    app_session: AsyncSession,
    data: RegisterObservationCreate,
    user: Recorder,
    state: Literal["draft", "historical"] = "draft",
    expect_empty: bool = False,
    seen_updated_at: datetime | None = None,
    checked_by: UUID | None = None,
    daily: bool = False,
) -> tuple[dict[str, Any], bool]:
    """Save an observation. Returns the row and whether it was newly inserted.

    ``state`` is ``draft`` for every save of a new reading. The archive importer and
    the approval of an old hour (``old_hours``) pass ``historical``, which may be of an
    older year (``observation_date``); the importer may also refresh its own unsent
    historical row in place. ``checked_by`` is the second person who approved the
    entry, kept as its review. ``expect_empty`` and
    ``seen_updated_at`` are what the caller saw of this hour: when it holds anything
    else by now, or nothing any more, nothing is saved. ``daily`` is a person's own save:
    a new SYNOP of before the daily register is refused (``observation_date.before_daily``).
    """
    refuse_errors(
        [
            *observation_date.check(
                data.observed_at, now=datetime.now(UTC), archive=state == "historical"
            ),
            *value_types.check(data.body),
            *_other_station(data.body, data.station_id),
        ]
    )
    station, notes = await _saved_station(register, data.station_id)
    if data.kind == "SYNOP":
        history = await history_for(register, data.station_id, data.observed_at)
        require_valid_synop(
            data.body, data.observed_at, station, history, station_id=data.station_id
        )
    values = data.model_dump()
    values.update(_server_records(notes))
    values["body"] = derive.apply_to_body(
        values["body"], None if state == "historical" else station
    )
    existing = await lock_live_row(
        register, data.station_id, data.observed_at, data.kind
    )
    if existing is not None:
        # The same 409 below covers "not your draft" and "already sent": a re-save is
        # a save_draft, refused once any email or WIS2 file is queued or sent. So is
        # an entry that the caller did not see: another tab of the same account.
        as_seen = not expect_empty and not transitions.changed_since(
            existing["updated_at"], seen_updated_at
        )
        own_draft = (
            as_seen
            and str(existing["actor_id"]) == str(user.id)
            and (
                transitions.state_allows(existing["state"], "save_draft")
                or (state == "historical" and existing["state"] == "historical")
            )
        )
        if own_draft and not await _has_sends(app_session, existing["id"]):
            result = await register.execute(
                _UPDATE,
                {
                    **values,
                    **_json_params(values),
                    "id": existing["id"],
                    "state": state,
                },
            )
            saved = dict(result.mappings().one())
            await register.commit()
            return saved, False
        await register.rollback()
        raise AppException(
            "An observation for this station and time already exists "
            f"({existing['id']}, {existing['state']}). Correct it instead of "
            "saving a second one.",
            409,
        )
    if daily and data.kind == "SYNOP":
        # Only a new hour: one that the register has already can still be finished.
        old = observation_date.before_daily(data.observed_at, now=datetime.now(UTC))
        if old:
            await register.rollback()
        refuse_errors(old)
    if seen_updated_at is not None:
        # Rejected since: a save would bring back what somebody has just turned down.
        await register.rollback()
        raise AppException(
            "The observation you saw for this station and time was rejected or "
            "replaced since; open the hour again before you save it",
            409,
        )
    try:
        result = await register.execute(
            _INSERT,
            {
                **values,
                **_json_params(values),
                "actor_id": str(user.id),
                "supersedes_id": None,
                "state": state,
            },
        )
        saved = dict(result.mappings().one())
        if checked_by is not None:
            saved = await _mark_checked(register, saved["id"], checked_by)
        await register.commit()
    except IntegrityError as exc:
        await register.rollback()
        raise AppException(
            "An observation for this station and time already exists", 409
        ) from exc
    return saved, True


ARCHIVE_NEEDS_TWO: Final = (
    "This is an archive record. Correct it under Old observations, where a second "
    "person approves the correction."
)


async def lock_correctable(
    register: AsyncSession, observation_id: UUID, *, seen_updated_at: datetime | None
) -> dict[str, Any]:
    """The observation, locked, when its state and version allow a correction."""
    result = await register.execute(
        text("SELECT * FROM register_observations WHERE id = :id FOR UPDATE"),
        {"id": str(observation_id)},
    )
    found = result.mappings().first()
    if found is None:
        raise ObservationNotFoundError()
    old = dict(found)
    try:
        transitions.check_version(old["updated_at"], seen_updated_at)
        transitions.guard(
            old["state"],
            "correct",
            refusal=f"A {old['state']} observation cannot be corrected",
        )
    except AppException:
        # Release the row lock before the refusal.
        await register.rollback()
        raise
    return old


async def check_replacement(
    register: AsyncSession, old: Mapping[str, Any], body: dict[str, Any]
) -> tuple[derive.PressureSettings | None, dict[str, Any] | None]:
    """Refuse (422) values that may not replace ``old``. As ``_saved_station`` returns."""
    # The replacement keeps the old date, so an impossible one would be saved again.
    # The archive limit: a correct archive record must stay correctable.
    refuse_errors(
        [
            *observation_date.check(
                old["observed_at"],
                now=datetime.now(UTC),
                archive=True,
                advice=observation_date.ENTER_AGAIN,
            ),
            *value_types.check(body),
            *_other_station(body, old["station_id"]),
        ]
    )
    station, notes = await _saved_station(register, old["station_id"])
    if old["kind"] == "SYNOP":
        history = await history_for(register, old["station_id"], old["observed_at"])
        require_valid_synop(
            body,
            old["observed_at"],
            station,
            history,
            station_id=old["station_id"],
        )
    return station, notes


async def correct(
    *,
    register: AsyncSession,
    observation_id: UUID,
    data: RegisterObservationCorrection,
    user: Recorder,
    seen_updated_at: datetime | None = None,
    checked_by: UUID | None = None,
    new_id: UUID | None = None,
) -> dict[str, Any]:
    """Save a replacement that supersedes ``observation_id``.

    An archive record (``historical``) is public at once, so it is only replaced with
    ``checked_by``, the second person who approved the correction (``old_hours``).
    """
    old = await lock_correctable(
        register, observation_id, seen_updated_at=seen_updated_at
    )
    if old["state"] == transitions.HISTORICAL and checked_by is None:
        await register.rollback()
        raise AppException(ARCHIVE_NEEDS_TWO, 409)
    station, notes = await check_replacement(register, old, data.body)
    sent = data.model_fields_set
    values: dict[str, Any] = {
        **data.model_dump(exclude={"reason"}),
        **_server_records(notes),
        "id": str(new_id or uuid4()),
        "station_id": old["station_id"],
        # Left out keeps the value of the replaced entry; an empty one clears it.
        **{
            name: (getattr(data, name) or None) if name in sent else old[name]
            for name in ("station_name", "aerodrome_icao")
        },
        "kind": old["kind"],
        "observed_at": old["observed_at"],
        "actor_id": str(user.id),
        "supersedes_id": str(observation_id),
        # A correction of an archive record stays an archive record: never sent,
        # never in the acceptance queue.
        "state": "historical" if old["state"] == "historical" else "draft",
    }
    # The amounts are today's: they say nothing about a barometer of years ago.
    values["body"] = derive.apply_to_body(
        values["body"], None if old["state"] == "historical" else station
    )
    # The old row leaves the live set first so the unique index admits the new one.
    await register.execute(
        text(
            "UPDATE register_observations SET superseded_from = state,"
            " superseded_qc_notes = qc_notes, state = 'superseded',"
            " updated_at = now(), qc_notes = :notes WHERE id = :id"
        ),
        {"id": str(observation_id), "notes": (data.reason or "").strip() or None},
    )
    inserted = await register.execute(_INSERT, {**values, **_json_params(values)})
    saved = dict(inserted.mappings().one())
    if checked_by is not None:
        saved = await _mark_checked(register, saved["id"], checked_by)
    await register.commit()
    return saved


async def actor_names(
    app_session: AsyncSession, actor_ids: set[str]
) -> dict[str, str | None]:
    valid: list[UUID] = []
    for value in actor_ids:
        try:
            valid.append(UUID(value))
        except ValueError:
            continue
    names = await shown_names.names_of(app_session, valid)
    return {str(user_id): name for user_id, name in names.items()}


def listing_row(
    row: dict[str, Any],
    names: dict[str, str | None],
) -> RegisterObservationRead:
    """A listing row. Stored rows are checked as saved, without today's station amounts."""
    stored_body = row["body"] or {}
    # One body that is not an object must not take the whole list down.
    body = stored_body if isinstance(stored_body, dict) else {}
    item = RegisterObservationRead.model_validate(row)
    item.actor_name = names.get(str(row["actor_id"]))
    if row["kind"] == "SYNOP":
        item.issues = validation_issues(
            stored_body,
            row["observed_at"],
            station_id=row["station_id"],
            stored=True,
        )
        # Only an importer draft nobody has touched: a reviewed, corrected or
        # edited row keeps its own warnings.
        if (
            cl1_import.is_imported(body.get("notes"))
            and row["state"] in ("draft", "historical")
            and not row["review_outcome"]
            and row["supersedes_id"] is None
        ):
            item.issues = cl1_import.merge_sheet_gaps(item.issues)
        # For the reviewer, as the observer saw it. The hours of a sheet are all past.
        if (
            row["state"] in transitions.PENDING_STATES
            and row["supersedes_id"] is None
            and not cl1_import.is_imported(body.get("notes"))
        ):
            item.issues = [
                *item.issues,
                *observation_date.entered_late(row["observed_at"], row["created_at"]),
            ]
        try:
            item.coded = encode.synop_tac(encode.workbook_from_body(body))
        except ValueError, TypeError:
            item.coded = None
    return item
