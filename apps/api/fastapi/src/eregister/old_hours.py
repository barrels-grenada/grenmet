"""Old hours of the paper register, typed in or loaded from the hourly sheet.

Anyone with register access may enter them; a different person approves them (owner,
29 December 2026). Until then an hour is only in ``old_hours``: it is not public, not in
the daily queue and cannot be sent. Approval saves it through ``entries.create`` as
``historical``, which is never sent, in one transaction with the decision. An hour that
the register already holds is left as it is, whatever the paper says: a person corrects
that one: a correction of an archive record waits here for a second person too (owner,
30 December 2026), and the record stays as it is until then.
"""

import logging
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any, Final
from uuid import UUID, uuid4

from fastapi import HTTPException
from sqlalchemy import bindparam, text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.auth.models import User
from src.exceptions import (
    AppException,
    AppValidationError,
    AuthorizationError,
    NotFoundError,
)

from . import (
    cl1_import,
    derive,
    entries,
    gate,
    observation_date,
    qc,
    recover,
    sheet_file,
    sheet_process,
    transitions,
)
from .encoders import encode
from .public import GRENADA_OFFSET
from .schemas import (
    RegisterObservationCorrection,
    RegisterObservationCreate,
    SynopValidationIssue,
    SynopWorkbook,
)
from .schemas_old_hours import (
    CalculatedValue,
    ChangedValue,
    OldHour,
    OldHourCorrection,
    OldHourNotApproved,
    OldHoursApproved,
    OldHoursDay,
    OldHoursWaiting,
    SheetGap,
    SheetHour,
    SheetHourStatus,
    SheetReport,
)
from .sheet_rows import Cl1FormatError

logger = logging.getLogger(__name__)

AUDIT_ENTITY: Final = "eregister_old_hours"
STATION_ID: Final = cl1_import.STATION_ID
#: A younger hour is a missed hour: it belongs in the daily register, from where it can
#: still go out. The same limit as for the recovery of a missing hour.
MIN_AGE: Final = recover.MAX_AGE
TYPED_NOTE: Final = "Old observation typed from the paper register."
SOURCE: Final = "eregister-old-hour"


class OldHourNotFoundError(NotFoundError):
    def __init__(self) -> None:
        super().__init__("This old hour is not waiting any more")


@dataclass(frozen=True)
class _Recorder:
    """The person kept with the hour. The account may be gone by the approval."""

    id: UUID


@dataclass(frozen=True)
class _Entry:
    observed_at: datetime
    body: dict[str, Any]
    sheet_row: int | None = None
    issues: Sequence[SynopValidationIssue] = ()


def _too_recent(observed_at: datetime, now: datetime) -> list[SynopValidationIssue]:
    if observed_at <= now - MIN_AGE:
        return []
    return [
        SynopValidationIssue(
            field="day",
            code="not_old",
            message=(
                f"This hour is less than {MIN_AGE.days} days old. Enter it as a new "
                "observation in the register."
            ),
            severity="error",
        )
    ]


_IN_REGISTER = text(
    """
    SELECT observed_at FROM register_observations
    WHERE station_id = :station AND kind = 'SYNOP'
      AND state NOT IN ('rejected', 'superseded')
      AND observed_at = ANY(CAST(:hours AS timestamptz[]))
    """
)
_WAITING = text(
    """
    SELECT observed_at FROM old_hours
    WHERE station_id = :station AND state = 'waiting'
      AND observed_at = ANY(CAST(:hours AS timestamptz[]))
    """
)


async def _taken(
    register: AsyncSession, hours: Collection[datetime]
) -> dict[datetime, SheetHourStatus]:
    """The hours among these that the register holds or that already wait."""
    params = {"station": STATION_ID, "hours": list(hours)}
    taken: dict[datetime, SheetHourStatus] = {}
    for row in await register.execute(_WAITING, params):
        taken[row.observed_at.astimezone(UTC)] = "waiting"
    for row in await register.execute(_IN_REGISTER, params):
        taken[row.observed_at.astimezone(UTC)] = "in_register"
    return taken


_ADD = text(
    """
    INSERT INTO old_hours
      (id, station_id, observed_at, body, issues, origin, batch_id, file_name,
       sheet_row, entered_by)
    VALUES (:id, :station, :at, :body, :issues, :origin, :batch, :file, :row, :by)
    ON CONFLICT (station_id, observed_at) WHERE state = 'waiting' DO NOTHING
    RETURNING id
    """
).bindparams(bindparam("body", type_=JSONB), bindparam("issues", type_=JSONB))


async def _add(
    register: AsyncSession,
    entries_: Sequence[_Entry],
    *,
    user: User,
    batch: UUID,
    origin: str,
    file_name: str | None = None,
) -> set[datetime]:
    """Add the entries; the hours that somebody else added meanwhile are left out."""
    added: set[datetime] = set()
    for entry in entries_:
        result = await register.execute(
            _ADD,
            {
                "id": uuid4(),
                "station": STATION_ID,
                "at": entry.observed_at,
                "body": entry.body,
                "issues": [issue.model_dump(mode="json") for issue in entry.issues],
                "origin": origin,
                "batch": batch,
                "file": file_name,
                "row": entry.sheet_row,
                "by": str(user.id),
            },
        )
        if result.first() is not None:
            added.add(entry.observed_at)
    return added


async def _audit(
    app_session: AsyncSession,
    *,
    user: User,
    entity: str,
    entity_id: UUID,
    action: str,
    changes: dict[str, tuple[Any, Any]],
) -> None:
    audit_service.set_actor(app_session, user.id)
    await audit_service.record_change(
        app_session,
        entity_type=entity,
        entity_id=str(entity_id),
        record_type=entity,
        record_id=str(entity_id),
        action=action,
        changes=changes,
    )


def _typed_body(workbook: SynopWorkbook) -> dict[str, Any]:
    body = cl1_import.without_import_mark(workbook.model_dump(exclude_none=True))
    if any("\x00" in str(value) for value in body.values()):
        raise AppValidationError("The values hold a character that cannot be stored")
    typed = str(body.get("notes") or "").strip()
    notes = f"{TYPED_NOTE} {typed}".strip()[: cl1_import.MAX_REMARK_LENGTH]
    return {**body, "notes": notes, "source": SOURCE}


async def add_typed(
    *,
    register: AsyncSession,
    app_session: AsyncSession,
    user: User,
    observed_at: datetime,
    workbook: SynopWorkbook,
) -> None:
    """Keep one typed hour for approval, after the checks of the register."""
    now = datetime.now(UTC)
    observed_at = observed_at.astimezone(UTC)
    if observed_at != observed_at.replace(minute=0, second=0, microsecond=0):
        raise AppValidationError("The observation time must be a whole hour")
    body = _typed_body(workbook)
    entries.refuse_errors(
        [
            *observation_date.check(observed_at, now=now, archive=True),
            *_too_recent(observed_at, now),
            *entries.validation_issues(body, observed_at, station_id=STATION_ID),
        ]
    )
    if (held := (await _taken(register, [observed_at])).get(observed_at)) is not None:
        raise AppException(
            "The register already has an observation for this hour. Nothing was "
            "changed; correct that one if it is wrong."
            if held == "in_register"
            else "This hour is already waiting for approval. Nothing was changed.",
            409,
        )
    batch = uuid4()
    added = await _add(
        register, [_Entry(observed_at, body)], user=user, batch=batch, origin="typed"
    )
    if not added:
        await register.rollback()
        raise AppException(
            "This hour is already waiting for approval. Nothing was changed.", 409
        )
    await register.commit()  # commit: the audit is in another database
    await _audit(
        app_session,
        user=user,
        entity=AUDIT_ENTITY,
        entity_id=batch,
        action="enter",
        changes={"hour": (None, observed_at.isoformat()), "origin": (None, "typed")},
    )
    await app_session.commit()  # commit: the register is another database


_ADD_CORRECTION = text(
    """
    INSERT INTO old_hours
      (id, station_id, observed_at, body, origin, batch_id, entered_by, corrects_id,
       correction_reason, corrected_body)
    VALUES (:id, :station, :at, :body, 'typed', :id, :by, :corrects, :reason,
            :corrected)
    ON CONFLICT (station_id, observed_at) WHERE state = 'waiting' DO NOTHING
    RETURNING id
    """
).bindparams(bindparam("body", type_=JSONB), bindparam("corrected", type_=JSONB))


def _changes(before: dict[str, Any], after: dict[str, Any]) -> list[ChangedValue]:
    """The values that differ. Both bodies as stored, the calculated values included."""
    # The mark of the importer goes with any edit, so it is no change of its own.
    old = encode.workbook_from_body(cl1_import.without_import_mark(before)).model_dump()
    new = encode.workbook_from_body(after).model_dump()
    return [
        ChangedValue(field=field, before=old.get(field) or None, after=value or None)
        for field, value in new.items()
        if (old.get(field) or None) != (value or None)
    ]


async def add_correction(
    *,
    register: AsyncSession,
    app_session: AsyncSession,
    user: User,
    observation_id: UUID,
    seen_updated_at: datetime,
    workbook: SynopWorkbook,
    reason: str,
) -> None:
    """Keep a correction of an archive record for approval. The record is not touched."""
    body = cl1_import.without_import_mark(workbook.model_dump(exclude_none=True))
    if any("\x00" in str(value) for value in (*body.values(), reason)):
        raise AppValidationError("The values hold a character that cannot be stored")
    body["source"] = SOURCE
    old = await entries.lock_correctable(
        register, observation_id, seen_updated_at=seen_updated_at
    )
    if old["state"] != transitions.HISTORICAL or old["kind"] != "SYNOP":
        await register.rollback()
        raise AppException(
            "This is no archive record. Correct it in the register itself.", 409
        )
    await entries.check_replacement(register, old, body)
    if not _changes(old["body"], derive.apply_to_body(body, None)):
        await register.rollback()
        raise AppValidationError("These values are the same as in the register")
    correction_id = uuid4()
    added = await register.execute(
        _ADD_CORRECTION,
        {
            "id": correction_id,
            "station": old["station_id"],
            "at": old["observed_at"],
            "body": body,
            "by": str(user.id),
            "corrects": observation_id,
            "reason": reason,
            "corrected": old["body"],
        },
    )
    if added.first() is None:
        await register.rollback()
        raise AppException(
            "A correction of this hour is already waiting for approval. Nothing was "
            "changed.",
            409,
        )
    await register.commit()  # commit: the audit is in another database
    await _audit(
        app_session,
        user=user,
        entity=AUDIT_ENTITY,
        entity_id=correction_id,
        action="enter_correction",
        changes={
            "hour": (None, old["observed_at"].isoformat()),
            "corrects": (None, str(observation_id)),
            "reason": (None, reason),
        },
    )
    await app_session.commit()  # commit: the register is another database


def _month_name(month: tuple[int, int] | None) -> str | None:
    return None if month is None else f"{month[0]}-{month[1]:02d}"


@dataclass
class CheckedSheet:
    reports: list[cl1_import.HourReport]
    month: tuple[int, int] | None


async def read_file(content: bytes) -> sheet_file.Rows:
    """The rows of an uploaded file, read in a process with limits of its own."""
    try:
        return await sheet_process.read(content)
    except Cl1FormatError as exc:
        raise AppValidationError(str(exc)) from exc
    except sheet_process.SheetReaderBusyError as exc:
        raise AppException(
            "Another file is being read. Nothing was saved; try again in a minute.", 503
        ) from exc


def check_rows(
    rows: sheet_file.Rows, amounts: derive.PressureSettings | None
) -> CheckedSheet:
    """Check the rows of a sheet. No I/O, but slow enough for a thread."""
    try:
        if not rows:
            raise Cl1FormatError("The file has no rows with values.")
        reports = cl1_import.check_sheet(rows, amounts, archive=True)
        return CheckedSheet(reports, cl1_import.main_month(reports))
    except Cl1FormatError as exc:
        raise AppValidationError(str(exc)) from exc


_STATUS: Final[dict[cl1_import.HourStatus, SheetHourStatus]] = {
    "ready": "ready",
    "blocked": "problem",
    "not_observed": "not_observed",
    "unreadable": "unreadable",
}


def _sheet_hour(
    report: cl1_import.HourReport,
    taken: dict[datetime, SheetHourStatus],
    now: datetime,
) -> SheetHour:
    status = _STATUS[report.status]
    issues = list(report.issues)
    if report.observed_at is not None and status in ("ready", "problem"):
        if report.observed_at in taken:
            # Its values are not used, so its faults do not matter either.
            status, issues = taken[report.observed_at], []
        elif status == "ready" and (recent := _too_recent(report.observed_at, now)):
            status, issues = "problem", [*issues, *recent]
    return SheetHour(
        row=report.row,
        status=status,
        observed_at=report.observed_at,
        issues=cl1_import.merge_sheet_gaps(issues),
    )


async def sheet_report(
    register: AsyncSession, sheet: CheckedSheet, *, now: datetime
) -> SheetReport:
    taken = await _taken(
        register, {r.observed_at for r in sheet.reports if r.observed_at is not None}
    )
    hours = [_sheet_hour(report, taken, now) for report in sheet.reports]
    gaps = cl1_import.hours_without_a_row(sheet.reports)
    return SheetReport(
        month=_month_name(sheet.month),
        ready=sum(1 for hour in hours if hour.status == "ready"),
        hours=hours,
        gaps=[
            SheetGap(
                first=first.astimezone(UTC),
                last=last.astimezone(UTC),
                hours=int((last - first) / timedelta(hours=1)) + 1,
            )
            for first, last in gaps
        ],
        saved=False,
    )


async def add_sheet(
    *,
    register: AsyncSession,
    app_session: AsyncSession,
    user: User,
    sheet: CheckedSheet,
    file_name: str,
) -> SheetReport:
    """Keep every hour of the sheet that passes for approval, all or none of them."""
    report = await sheet_report(register, sheet, now=datetime.now(UTC))
    ready = {hour.row for hour in report.hours if hour.status == "ready"}
    batch = uuid4()
    added = await _add(
        register,
        [
            _Entry(
                observed_at, workbook.model_dump(exclude_none=True), row, hour.issues
            )
            for hour in sheet.reports
            if hour.row in ready and (item := hour.saveable()) is not None
            for observed_at, workbook, row in [item]
        ],
        user=user,
        batch=batch,
        origin="sheet",
        file_name=file_name,
    )
    await register.commit()  # commit: the audit is in another database
    for hour in report.hours:
        if hour.status == "ready" and hour.observed_at not in added:
            hour.status = "waiting"  # somebody else added it meanwhile
    report.ready, report.saved = len(added), True
    if added:
        await _audit(
            app_session,
            user=user,
            entity=AUDIT_ENTITY,
            entity_id=batch,
            action="upload",
            changes={
                "file_name": (None, file_name),
                "month": (None, report.month),
                "hours": (None, len(added)),
            },
        )
        await app_session.commit()  # commit: the register is another database
    return report


_DAYS = text(
    """
    SELECT CAST(observed_at AT TIME ZONE 'UTC' + :offset AS date) AS day,
           count(*) AS waiting,
           count(*) FILTER (WHERE entered_by = :user) AS own
    FROM old_hours
    WHERE state = 'waiting'
    GROUP BY 1
    ORDER BY 1
    """
)
_HOURS_OF_DAY = text(
    """
    SELECT * FROM old_hours
    WHERE state = 'waiting' AND observed_at >= :start AND observed_at < :end
    ORDER BY observed_at
    """
)


_CORRECTED = text(
    "SELECT id, body FROM register_observations WHERE id = ANY(CAST(:ids AS uuid[]))"
)


def _correction(
    row: dict[str, Any], body: dict[str, Any], corrected: Mapping[UUID, dict[str, Any]]
) -> OldHourCorrection | None:
    if row["corrects_id"] is None:
        return None
    return OldHourCorrection(
        observation_id=row["corrects_id"],
        reason=row["correction_reason"],
        changes=_changes(corrected[row["corrects_id"]], body),
    )


def _old_hour(
    row: dict[str, Any],
    names: dict[str, str | None],
    user: User,
    corrected: Mapping[UUID, dict[str, Any]],
) -> OldHour:
    entered = row["body"]
    # As ``entries.create`` stores a historical hour: the approver sees that, not less.
    body = derive.apply_to_body(entered, None)
    issues = [SynopValidationIssue.model_validate(kept) for kept in row["issues"]]
    issues += entries.validation_issues(
        body, row["observed_at"], station_id=row["station_id"], stored=True
    )
    issues = [issue for n, issue in enumerate(issues) if issue not in issues[:n]]
    if row["origin"] == "sheet":
        issues = cl1_import.merge_sheet_gaps(issues)
    workbook = encode.workbook_from_body(body)
    try:
        coded = encode.synop_tac(workbook)
    except ValueError, TypeError:
        coded = None
    return OldHour(
        id=row["id"],
        observed_at=row["observed_at"],
        workbook=workbook,
        calculated=[
            CalculatedValue(field=field, entered=entered.get(field) or None)
            for field, value in body.items()
            if value != entered.get(field)
        ],
        coded=coded,
        issues=issues,
        correction=_correction(row, body, corrected),
        origin=row["origin"],
        file_name=row["file_name"],
        sheet_row=row["sheet_row"],
        entered_by_name=names.get(row["entered_by"]),
        entered_at=row["entered_at"],
        own=row["entered_by"] == str(user.id),
    )


async def waiting(
    *,
    register: AsyncSession,
    app_session: AsyncSession,
    user: User,
    day: date | None,
) -> OldHoursWaiting:
    """The days with hours that wait, and the hours of ``day``."""
    days = await register.execute(
        _DAYS, {"offset": GRENADA_OFFSET, "user": str(user.id)}
    )
    listed = [
        OldHoursDay(day=row.day, waiting=row.waiting, own=row.own) for row in days
    ]
    if day is None:
        return OldHoursWaiting(days=listed, hours=[])
    start = datetime(day.year, day.month, day.day, tzinfo=UTC) - GRENADA_OFFSET
    result = await register.execute(
        _HOURS_OF_DAY, {"start": start, "end": start + timedelta(days=1)}
    )
    rows = [dict(row) for row in result.mappings()]
    names = await entries.actor_names(app_session, {row["entered_by"] for row in rows})
    corrects = [row["corrects_id"] for row in rows if row["corrects_id"] is not None]
    # Nothing leaves the register, so each corrected record is there.
    found = await register.execute(_CORRECTED, {"ids": corrects})
    corrected = {row.id: row.body for row in found}
    return OldHoursWaiting(
        days=listed, hours=[_old_hour(row, names, user, corrected) for row in rows]
    )


_LOCK = text("SELECT * FROM old_hours WHERE id = :id AND state = 'waiting' FOR UPDATE")
_DECIDE = text(
    """
    UPDATE old_hours
    SET state = :state, decided_by = :by, decided_at = now(), reason = :reason,
        observation_id = :observation
    WHERE id = :id
    """
)


async def _lock(register: AsyncSession, old_hour_id: UUID) -> dict[str, Any]:
    row = (await register.execute(_LOCK, {"id": old_hour_id})).mappings().first()
    if row is None:
        await register.rollback()
        raise OldHourNotFoundError
    return dict(row)


async def _approve_one(
    register: AsyncSession, app_session: AsyncSession, row: dict[str, Any], user: User
) -> UUID:
    if row["entered_by"] == str(user.id):
        raise AuthorizationError(
            "You entered this hour yourself, so another person has to approve it"
        )
    observation_id = uuid4()
    # The decision goes into the transaction that saves the hour: it is never approved
    # without its record, nor the other way round.
    await register.execute(
        _DECIDE,
        {
            "id": row["id"],
            "state": "approved",
            "by": str(user.id),
            "reason": None,
            "observation": observation_id,
        },
    )
    recorder = _Recorder(UUID(row["entered_by"]))
    if row["corrects_id"] is not None:
        # The values and not ``updated_at``: a review also moves that, and a review of
        # the day must not undo a correction that waits. An import changes the values.
        current = await entries.lock_correctable(
            register, row["corrects_id"], seen_updated_at=None
        )
        if current["body"] != row["corrected_body"]:
            raise AppException(
                "The kept hour changed after this correction was entered. Refuse the "
                "correction, then correct the hour as it is now.",
                409,
            )
        await entries.correct(
            register=register,
            observation_id=row["corrects_id"],
            data=RegisterObservationCorrection(
                body=row["body"], reason=row["correction_reason"]
            ),
            user=recorder,
            checked_by=user.id,
            new_id=observation_id,
        )
        return observation_id
    data = RegisterObservationCreate(
        id=observation_id,
        station_id=row["station_id"],
        kind="SYNOP",
        observed_at=row["observed_at"],
        body=row["body"],
    )
    await entries.create(
        register=register,
        app_session=app_session,
        data=data,
        user=recorder,
        state="historical",
        expect_empty=True,
        checked_by=user.id,
    )
    return observation_id


def _refusal(detail: object) -> str:
    return str(detail.get("message")) if isinstance(detail, dict) else str(detail)


async def approve(
    *,
    register: AsyncSession,
    app_session: AsyncSession,
    user: User,
    ids: Sequence[UUID],
) -> OldHoursApproved:
    """Approve each hour by itself: one that cannot be approved stops no other."""
    approved = 0
    refused: list[OldHourNotApproved] = []
    for old_hour_id in dict.fromkeys(ids):
        observed_at: datetime | None = None
        reason: str | None = None
        try:
            row = await _lock(register, old_hour_id)
            observed_at = row["observed_at"]
            observation_id = await _approve_one(register, app_session, row, user)
        except AppException as exc:
            reason = exc.message
        except HTTPException as exc:  # the 422 of the register's rules
            reason = _refusal(exc.detail)
        if reason is not None:
            await register.rollback()
            refused.append(
                OldHourNotApproved(
                    id=old_hour_id, observed_at=observed_at, reason=reason
                )
            )
            continue
        approved += 1
        if row["corrects_id"] is not None:
            await qc.audit_correction(
                app_session,
                user=user,
                original_id=row["corrects_id"],
                correction={"id": observation_id},
                reason=row["correction_reason"],
                sequence=len(await gate.ancestors(register, observation_id)),
            )
        await _audit(
            app_session,
            user=user,
            entity=qc.AUDIT_ENTITY,
            entity_id=observation_id,
            action="approve_old_hour",
            changes={
                "state": (None, "historical"),
                "entered_by": (None, row["entered_by"]),
                "origin": (None, row["origin"]),
                "file_name": (None, row["file_name"]),
            },
        )
        await app_session.commit()  # commit: the register is another database
    return OldHoursApproved(approved=approved, not_approved=refused)


async def refuse(
    *,
    register: AsyncSession,
    app_session: AsyncSession,
    user: User,
    old_hour_id: UUID,
    reason: str,
) -> None:
    """Turn a waiting hour down. It can then be entered again."""
    row = await _lock(register, old_hour_id)
    await _turn_down(register, app_session, user, row, reason, action="refuse")


async def take_back(
    *,
    register: AsyncSession,
    app_session: AsyncSession,
    user: User,
    old_hour_id: UUID,
    reason: str,
) -> None:
    """Take back a waiting hour of one's own. It can then be entered again."""
    row = await _lock(register, old_hour_id)
    if row["entered_by"] != str(user.id):
        await register.rollback()
        raise AuthorizationError("You can only take back the hours you entered")
    await _turn_down(register, app_session, user, row, reason, action="take_back")


async def _turn_down(
    register: AsyncSession,
    app_session: AsyncSession,
    user: User,
    row: Mapping[str, Any],
    reason: str,
    *,
    action: str,
) -> None:
    if "\x00" in reason:
        await register.rollback()
        raise AppValidationError("The reason holds a character that cannot be stored")
    await register.execute(
        _DECIDE,
        {
            "id": row["id"],
            "state": "refused",
            "by": str(user.id),
            "reason": reason,
            "observation": None,
        },
    )
    await register.commit()  # commit: the audit is in another database
    await _audit(
        app_session,
        user=user,
        entity=AUDIT_ENTITY,
        entity_id=row["id"],
        action=action,
        changes={
            "hour": (None, row["observed_at"].isoformat()),
            "reason": (None, reason),
        },
    )
    await app_session.commit()  # commit: the register is another database
