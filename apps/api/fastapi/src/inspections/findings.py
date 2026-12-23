"""Findings: raise, send to work orders, check, accept (#1881). Flush only."""

import uuid
from collections.abc import Sequence

from sqlalchemy import case, func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.exceptions import AppValidationError
from src.storage import uploads
from src.utils.datetime import utc_now

from .exceptions import InspectionConflictError, InspectionNotFoundError
from .messages import (
    DONE_STATUSES,
    FINDING_KIND,
    PRIORITIES,
    WORK_ORDER_OPEN_TOPIC,
    WorkOrderOpen,
)
from .models import Finding, FindingStatus, Inspection, Photo, Severity
from .schemas import FindingCreate, FindingPublic, FindingUpdate, SeverityCounts
from .transitions import move_finding

PHOTO_PURPOSE = "inspection-photo"
UNSOLVED = (FindingStatus.OPEN.value, FindingStatus.WORK_ORDERED.value)
#: ``Severity`` is declared mildest first; the list shows the worst first.
_RANK = case(
    {s.value: rank for rank, s in enumerate(reversed(Severity))},
    value=Finding.severity,
)


async def check_photos(
    organisation_id: str, user_id: uuid.UUID, photo_ids: Sequence[uuid.UUID]
) -> None:
    """Call before taking a row lock: it opens its own connection."""
    for file_id in photo_ids:
        if not await uploads.file_is_usable(
            file_id,
            organisation_id=organisation_id,
            purpose=PHOTO_PURPOSE,
            uploader_id=user_id,
        ):
            raise AppValidationError("A photo is not your finished inspection upload")


async def keep_photos(
    session: AsyncSession, organisation_id: str, photo_ids: Sequence[uuid.UUID]
) -> list[str]:
    for file_id in photo_ids:
        await session.execute(
            pg_insert(Photo)
            .values(organisation_id=organisation_id, file_id=file_id)
            .on_conflict_do_nothing()
        )
    return [str(file_id) for file_id in photo_ids]


def public(finding: Finding) -> FindingPublic:
    until = finding.closed_at or utc_now()
    computed = ("age_days", "awaiting_check")
    return FindingPublic.model_validate(
        {
            **{
                name: getattr(finding, name)
                for name in FindingPublic.model_fields
                if name not in computed
            },
            "age_days": max((until - finding.raised_at).days, 0),
            "awaiting_check": finding.status == FindingStatus.WORK_ORDERED.value
            and finding.work_order_status in DONE_STATUSES,
        }
    )


async def get_finding(
    session: AsyncSession, organisation_id: str, finding_id: str, *, lock: bool = False
) -> Finding:
    statement = select(Finding).where(
        Finding.id == finding_id, Finding.organisation_id == organisation_id
    )
    if lock:
        statement = statement.with_for_update()
    finding = await session.scalar(statement)
    if finding is None:
        raise InspectionNotFoundError("Finding")
    return finding


async def create(
    session: AsyncSession,
    organisation_id: str,
    user_id: uuid.UUID,
    body: FindingCreate,
) -> Finding:
    await check_photos(organisation_id, user_id, body.photo_ids)
    if body.inspection_id is not None:
        found = await session.scalar(
            select(Inspection.id).where(
                Inspection.id == body.inspection_id,
                Inspection.organisation_id == organisation_id,
            )
        )
        if found is None:
            raise InspectionNotFoundError()
    finding = Finding(
        organisation_id=organisation_id,
        raised_by=user_id,
        photo_ids=await keep_photos(session, organisation_id, body.photo_ids),
        severity=body.severity.value,
        status=FindingStatus.OPEN.value,
        **body.model_dump(exclude={"photo_ids", "severity"}),
    )
    session.add(finding)
    await session.flush()
    return finding


async def update(
    session: AsyncSession,
    organisation_id: str,
    finding_id: str,
    body: FindingUpdate,
) -> Finding:
    finding = await get_finding(session, organisation_id, finding_id, lock=True)
    if finding.status not in UNSOLVED:
        raise InspectionConflictError(f"A {finding.status} finding cannot change")
    for field, value in body.model_dump(exclude_unset=True, mode="json").items():
        if value is not None:
            setattr(finding, field, value)
    await session.flush()
    return finding


async def order_work(
    session: AsyncSession, organisation_id: str, finding_id: str
) -> Finding:
    """Ask for a work order. Asking again changes and sends nothing."""
    finding = await get_finding(session, organisation_id, finding_id, lock=True)
    if finding.status == FindingStatus.WORK_ORDERED.value:
        return finding
    move_finding(finding, FindingStatus.WORK_ORDERED)
    # Counted so that asking again after a refusal sends a new message.
    finding.work_order_attempts += 1
    finding.work_order_status = None
    finding.work_order_reason = None
    description = "\n\n".join(
        part for part in (finding.description, finding.immediate_action) if part
    )
    await outbox.enqueue(
        session,
        topic=WORK_ORDER_OPEN_TOPIC,
        organisation_id=organisation_id,
        dedupe_key=f"{FINDING_KIND}:{finding.id}:{finding.work_order_attempts}",
        payload=WorkOrderOpen(
            organisation_id=organisation_id,
            source_kind=FINDING_KIND,
            source_id=finding.id,
            title=finding.title,
            description=description,
            place=finding.location,
            priority=PRIORITIES[finding.severity],
        ).model_dump(),
    )
    await session.flush()
    return finding


async def close(
    session: AsyncSession,
    organisation_id: str,
    finding_id: str,
    user_id: uuid.UUID,
    target: FindingStatus,
    note: str,
) -> Finding:
    finding = await get_finding(session, organisation_id, finding_id, lock=True)
    move_finding(finding, target)
    finding.closed_by = user_id
    finding.closed_at = utc_now()
    finding.closing_note = note
    await session.flush()
    return finding


async def page(
    session: AsyncSession,
    organisation_id: str,
    *,
    status: FindingStatus | None,
    severity: Severity | None,
    open_only: bool,
    skip: int,
    limit: int,
) -> tuple[list[FindingPublic], int, SeverityCounts]:
    """Worst first, then oldest first."""
    where = [Finding.organisation_id == organisation_id]
    if status is not None:
        where.append(Finding.status == status.value)
    if severity is not None:
        where.append(Finding.severity == severity.value)
    if open_only:
        where.append(Finding.status.in_(UNSOLVED))
    count = await session.scalar(
        select(func.count()).select_from(Finding).where(*where)
    )
    rows = await session.scalars(
        select(Finding)
        .where(*where)
        .order_by(_RANK, Finding.raised_at, Finding.id)
        .offset(skip)
        .limit(limit)
    )
    counts = await session.execute(
        select(Finding.severity, func.count())
        .where(Finding.organisation_id == organisation_id, Finding.status.in_(UNSOLVED))
        .group_by(Finding.severity)
    )
    return (
        [public(f) for f in rows],
        count or 0,
        SeverityCounts(**dict(counts.tuples().all())),
    )
