"""Removing what a stranger left on a report sent without sign-in: one place that does it,
two callers.

* The daily job removes name, contact and photo of a report sorted longer ago than it was
  promised (or, while nobody has sorted it, received longer ago): the smaller of the months stored with the report when it was saved and the
  organisation's present setting (1 to 60, 12 by default). A longer setting later never
  lengthens what somebody was told. The words, place, time, state and what became of the
  report stay. A report nobody sorted still waits to be sorted, with its words.
  The job covers every organisation, also a suspended one, one without the product and one
  that has switched reports off.
* Staff can remove the content at once (``erase``): name, contact, photo and words.

Order, for both: the stored object goes first with no transaction open (removing twice does
no harm); then one short transaction reads the row again and clears it. A storage failure
leaves the row as it was; the job tries again the next day and goes on with the others.
Only numbers are logged.
"""

import logging
import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Any, NamedTuple

from botocore.exceptions import BotoCoreError, ClientError
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import ColumnElement, Select, and_, delete, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.db_io import end_transaction
from src.storage import service as storage
from src.storage.models import OrgUpload
from src.storage.sweep import reference_columns
from src.utils.datetime import utc_now

from . import report_sorting, transitions
from .exceptions import (
    CaseConflictError,
    CaseNotFoundError,
    PublicPhotoUnavailableError,
)
from .hazard_models import PublicReport, ReportPlace, ReportSettings, ReportStatus
from .models import Case, Programme
from .report_places import DEFAULT_KEPT_MONTHS

logger = logging.getLogger(__name__)

#: What an erased report leaves in the case made from it.
CASE_TEXT_REMOVED = "The content of the report was removed."

BATCH_SIZE = 100
#: At most this many batches a run; a backlog is finished by the next runs.
MAX_BATCHES = 50


@dataclass(frozen=True)
class RetentionResult:
    removed: int = 0
    #: Rows left as they were because the object could not be removed.
    failed: int = 0
    batches: int = 0


def _months() -> ColumnElement[int]:
    """The shorter of what the report was promised and what the organisation sets now."""
    return func.least(
        PublicReport.contact_kept_months,
        func.coalesce(ReportSettings.contact_kept_months, DEFAULT_KEPT_MONTHS),
    )


def _expired(now: datetime) -> ColumnElement[bool]:
    """SQL: sorted (or, unsorted, received) longer ago than promised, and something is
    left."""
    since = func.coalesce(PublicReport.sorted_at, PublicReport.created_at)
    return and_(
        PublicReport.contact_removed_at.is_(None),
        or_(
            PublicReport.reporter_name.is_not(None),
            PublicReport.reporter_contact.is_not(None),
            PublicReport.photo_file_id.is_not(None),
            PublicReport.photo_digest.is_not(None),
        ),
        since + func.make_interval(0, _months()) < now,
    )


def _with_settings(query: Select[Any]) -> Select[Any]:
    return query.outerjoin(
        ReportSettings,
        (ReportSettings.organisation_id == PublicReport.organisation_id)
        & (ReportSettings.programme == PublicReport.programme),
    )


async def _shared(session: AsyncSession, upload_id: uuid.UUID, report_id: str) -> bool:
    """Does anything besides this report point at the upload?"""
    for column in reference_columns():
        condition = column == upload_id
        if column is PublicReport.photo_file_id:
            condition = and_(condition, PublicReport.id != report_id)
        if await session.scalar(select(exists().where(condition))):
            return True
    return False


async def remove_object(object_key: str | None) -> bool:
    """Take the stored picture away. No transaction may be open. False when the storage
    did not answer: the caller leaves the row as it was."""
    if object_key is None:
        return True
    try:
        await run_in_threadpool(storage.storage_service.delete_object, object_key)
    except BotoCoreError, ClientError, storage.StorageNotConfiguredError:
        return False
    return True


async def clear_content(
    session: AsyncSession,
    report: PublicReport,
    *,
    now: datetime,
    with_words: bool = False,
    actor_id: uuid.UUID | None = None,
    reason: str | None = None,
) -> None:
    """The one place that clears a report's content, in the caller's transaction on a
    row it has locked: name, contact and the photo (its upload row goes unless something
    else points at it); with ``with_words`` also the words and the place detail, who did
    it and why."""
    photo_id = report.photo_file_id
    report.reporter_name = None
    report.reporter_contact = None
    report.photo_file_id = None
    report.photo_digest = None
    report.contact_removed_at = now
    if with_words:
        report.words = None
        report.where_detail = None
        report.words_removed_at = now
        report.erased_by = actor_id
        report.erase_reason = reason
    await session.flush()
    if photo_id is not None and not await _shared(session, photo_id, report.id):
        await session.execute(delete(OrgUpload).where(OrgUpload.id == photo_id))


async def remove_expired_contacts(
    session: AsyncSession, *, now: datetime | None = None
) -> RetentionResult:
    moment = now or utc_now()
    removed = failed = batches = 0
    after = ""
    while batches < MAX_BATCHES:
        rows = (
            await session.execute(
                _with_settings(
                    select(
                        PublicReport.id,
                        PublicReport.photo_file_id,
                        OrgUpload.object_key,
                    ).outerjoin(OrgUpload, OrgUpload.id == PublicReport.photo_file_id)
                )
                .where(_expired(moment), PublicReport.id > after)
                .order_by(PublicReport.id)
                .limit(BATCH_SIZE)
            )
        ).all()
        if not rows:
            break
        batches += 1
        after = rows[-1].id
        # Whether something else points at the photo is read before the transaction ends.
        shared = {
            row.id: row.photo_file_id is not None
            and await _shared(session, row.photo_file_id, row.id)
            for row in rows
        }
        # The reads are done: no transaction stays open across the storage calls.
        # commit: a job; storage is called between short transactions
        await session.commit()
        confirmed: list[str] = []
        for row in rows:
            if (
                row.object_key is not None
                and not shared[row.id]
                and not await remove_object(row.object_key)
            ):
                failed += 1
                continue
            confirmed.append(row.id)
        removed += await _clear_batch(session, confirmed, moment)
        # commit: a job; one short transaction per batch
        await session.commit()
    logger.info(
        "Report contact retention finished",
        extra={"area": "cases", "removed": removed, "failed": failed},
    )
    return RetentionResult(removed=removed, failed=failed, batches=batches)


async def _clear_batch(session: AsyncSession, ids: list[str], now: datetime) -> int:
    """One short transaction: read each row again and clear it only if it is still past
    its period."""
    if not ids:
        return 0
    locked = (
        await session.execute(
            _with_settings(select(PublicReport))
            .where(PublicReport.id.in_(ids), _expired(now))
            .order_by(PublicReport.id)
            .with_for_update(of=PublicReport)
        )
    ).scalars()
    count = 0
    for report in locked:
        await clear_content(session, report, now=now)
        count += 1
    return count


class Erased(NamedTuple):
    report: PublicReport
    removed_at: datetime
    #: Null without a case; true when nothing of the report is left in the case; false
    #: when the case's text is no longer what sorting wrote: it stays, staff look at it.
    case_text_removed: bool | None


async def _clear_case_text(session: AsyncSession, report: PublicReport) -> bool | None:
    """The case made from the report holds a copy of the words and the place detail. Each
    is replaced only while it is still exactly what sorting wrote; a place that got a new
    name since counts as changed. Without a place detail the location holds nothing of the
    report and is left alone. The report is locked already; the case is locked after it
    (always in that order)."""
    if report.case_id is None:
        return None
    case = (
        await session.execute(
            select(Case)
            .where(Case.id == report.case_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if case is None:
        return None
    place_name = await session.scalar(
        select(ReportPlace.name).where(ReportPlace.id == report.place_id)
    )
    place_name = place_name or ""
    words_left = case.description != report.words
    if not words_left:
        case.description = CASE_TEXT_REMOVED
    place_left = False
    if report.where_detail:
        place_left = case.location != report_sorting.case_location(
            place_name, report.where_detail
        )
        if not place_left:
            case.location = place_name[:200]
    await session.flush()
    return not (words_left or place_left)


async def erase(
    session: AsyncSession,
    *,
    organisation_id: str,
    programme: Programme,
    report_id: str,
    actor_id: uuid.UUID,
    reason: str,
) -> Erased:
    """Staff remove name, contact, photo, words and place detail of one report at once,
    and the copy of the words and place in the case made from it, unless staff changed
    that text. The picture goes first with no transaction open; if the storage does not
    answer nothing changes (503). Removing again is a conflict."""
    found = (
        await session.execute(
            select(PublicReport.photo_file_id, OrgUpload.object_key)
            .outerjoin(OrgUpload, OrgUpload.id == PublicReport.photo_file_id)
            .where(
                PublicReport.id == report_id,
                PublicReport.organisation_id == organisation_id,
                PublicReport.programme == programme.value,
            )
        )
    ).first()
    if found is None:
        raise CaseNotFoundError("Report")
    shared = found.photo_file_id is not None and await _shared(
        session, found.photo_file_id, report_id
    )
    await end_transaction(session)
    if not shared and not await remove_object(found.object_key):
        raise PublicPhotoUnavailableError(removal=True)
    report = (
        await session.execute(
            select(PublicReport)
            .where(PublicReport.id == report_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one()
    if report.words_removed_at is not None:
        raise CaseConflictError(
            "The content of this report is already removed. Nothing more to do."
        )
    case_text_removed = await _clear_case_text(session, report)
    removed_at = utc_now()
    await clear_content(
        session,
        report,
        now=removed_at,
        with_words=True,
        actor_id=actor_id,
        reason=reason,
    )
    if report.status == ReportStatus.TO_SORT.value:
        # Nothing is left to sort: the report closes in the same step.
        transitions.move_report(
            report,
            ReportStatus.CLOSED,
            actor_id=actor_id,
            reason="The content of this report was removed",
        )
    await session.flush()
    return Erased(report, removed_at, case_text_removed)
