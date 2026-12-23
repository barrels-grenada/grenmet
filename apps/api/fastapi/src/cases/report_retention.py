"""Name, contact and photo of a report sent without sign-in are kept for a set time after
the report was sorted, 12 months unless the organisation sets another (1 to 60,
``report_settings.contact_kept_months``). After that the daily job removes them. The
report itself stays: its words, place, time, state and what became of it.

A report nobody sorted keeps them: it still waits for its answer. The job covers every
organisation, also a suspended one, one without the product and one that has switched
reports off.

Order for each batch: the stored object goes first, with no transaction open (removing
twice does no harm); then one short transaction reads each row again and clears it only
if it is still past its period. A storage failure leaves that row as it was; the next day
tries again, and the other rows go on. Only numbers are logged.
"""

import logging
import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from botocore.exceptions import BotoCoreError, ClientError
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import ColumnElement, Select, and_, delete, exists, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.storage import service as storage
from src.storage.models import OrgUpload
from src.storage.sweep import reference_columns
from src.utils.datetime import utc_now

from .hazard_models import PublicReport, ReportSettings
from .report_places import DEFAULT_KEPT_MONTHS

logger = logging.getLogger(__name__)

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
    return func.coalesce(ReportSettings.contact_kept_months, DEFAULT_KEPT_MONTHS)


def _expired(now: datetime) -> ColumnElement[bool]:
    """SQL: sorted longer ago than the organisation keeps them, and something is left."""
    return and_(
        PublicReport.sorted_at.is_not(None),
        PublicReport.contact_removed_at.is_(None),
        or_(
            PublicReport.reporter_name.is_not(None),
            PublicReport.reporter_contact.is_not(None),
            PublicReport.photo_file_id.is_not(None),
        ),
        PublicReport.sorted_at + func.make_interval(0, _months()) < now,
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
        ready: list[tuple[str, uuid.UUID | None, bool]] = []
        for row in rows:
            shared = False
            if row.photo_file_id is not None:
                shared = await _shared(session, row.photo_file_id, row.id)
            ready.append((row.id, row.photo_file_id, shared))
        # The reads are done: no transaction stays open across the storage calls.
        await session.commit()
        confirmed: list[tuple[str, uuid.UUID | None, bool]] = []
        keys = {row.id: row.object_key for row in rows}
        for report_id, photo_id, shared in ready:
            if photo_id is not None and not shared and keys[report_id] is not None:
                try:
                    await run_in_threadpool(
                        storage.storage_service.delete_object, keys[report_id]
                    )
                except BotoCoreError, ClientError, storage.StorageNotConfiguredError:
                    failed += 1
                    continue
            confirmed.append((report_id, photo_id, shared))
        batch_removed = await _clear(session, confirmed, moment)
        await session.commit()
        removed += batch_removed
    logger.info(
        "Report contact retention finished",
        extra={"area": "cases", "removed": removed, "failed": failed},
    )
    return RetentionResult(removed=removed, failed=failed, batches=batches)


async def _clear(
    session: AsyncSession,
    confirmed: list[tuple[str, uuid.UUID | None, bool]],
    now: datetime,
) -> int:
    """One short transaction: read each row again, clear it only if it is still past its
    period, and take the upload's row away unless something else points at it."""
    if not confirmed:
        return 0
    locked = (
        await session.execute(
            _with_settings(select(PublicReport))
            .where(PublicReport.id.in_([item[0] for item in confirmed]), _expired(now))
            .order_by(PublicReport.id)
            .with_for_update(of=PublicReport)
        )
    ).scalars()
    count = 0
    for report in locked:
        photo_id = report.photo_file_id
        report.reporter_name = None
        report.reporter_contact = None
        report.photo_file_id = None
        report.contact_removed_at = now
        count += 1
        await session.flush()
        if photo_id is not None and not await _shared(session, photo_id, report.id):
            await session.execute(delete(OrgUpload).where(OrgUpload.id == photo_id))
    return count
