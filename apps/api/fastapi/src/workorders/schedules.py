"""Preventive work is due on the organisation's Grenada calendar."""

from collections.abc import Sequence
from datetime import date, timedelta

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.exceptions import AppValidationError
from src.organisations.models import (
    OrganisationApp,
    OrganisationStatus,
    PlatformOrganisation,
)
from src.pagination import PaginationParams
from src.utils import timezones

from . import dates, schemas, service, transitions
from .models import WorkOrder, WorkOrderAsset, WorkOrderSchedule, WorkOrderTemplate


async def create(
    session: AsyncSession, org: str, body: schemas.WorkOrderScheduleCreate
) -> WorkOrderSchedule:
    await service.by_id(session, WorkOrderTemplate, org, body.template_id)
    place = body.place
    if body.asset_id:
        asset = await service.active_asset(session, org, body.asset_id)
        place = place or asset.place
    if not place:
        raise AppValidationError("A schedule needs an asset or place")
    schedule = WorkOrderSchedule(
        organisation_id=org,
        place=place,
        unit=body.unit.value,
        every=body.every,
        template_id=body.template_id,
        asset_id=body.asset_id,
        first_due=body.first_due,
        next_due=body.first_due,
    )
    session.add(schedule)
    await session.flush()
    return schedule


async def list_schedules(
    session: AsyncSession,
    org: str,
    pagination: PaginationParams,
    asset_id: str | None,
    active: bool | None,
) -> tuple[Sequence[WorkOrderSchedule], int]:
    query = select(WorkOrderSchedule).where(WorkOrderSchedule.organisation_id == org)
    if asset_id is not None:
        query = query.where(WorkOrderSchedule.asset_id == asset_id)
    if active is not None:
        query = query.where(
            WorkOrderSchedule.active.is_(active), WorkOrderSchedule.ended.is_(False)
        )
    return await service.page(
        session,
        query,
        WorkOrderSchedule,
        pagination,
        (WorkOrderSchedule.next_due.asc(),),
        newest_first=False,
    )


async def _next_due(session: AsyncSession, schedule: WorkOrderSchedule) -> date:
    """While holding the schedule lock, include today unless already issued."""
    last = await session.scalar(
        select(func.max(WorkOrder.scheduled_for)).where(
            WorkOrder.organisation_id == schedule.organisation_id,
            WorkOrder.schedule_id == schedule.id,
        )
    )
    yesterday = timezones.local_today() - timedelta(days=1)
    return dates.next_date(
        schedule.first_due,
        max(yesterday, last or yesterday),
        schedule.every,
        dates.WorkOrderPeriod(schedule.unit),
    )


async def update(
    session: AsyncSession,
    org: str,
    schedule_id: str,
    body: schemas.WorkOrderScheduleUpdate,
) -> WorkOrderSchedule:
    schedule = await service.by_id(
        session, WorkOrderSchedule, org, schedule_id, lock=True
    )
    service.check_version(schedule, body.version)
    changes = body.model_dump(exclude_unset=True, exclude={"version"})
    if all(getattr(schedule, field) == value for field, value in changes.items()):
        return schedule
    transitions.move_schedule(schedule, active=body.active, ended=bool(body.ended))
    if body.template_id is not None and body.template_id != schedule.template_id:
        await service.by_id(session, WorkOrderTemplate, org, body.template_id)
        schedule.template_id = body.template_id
    if "asset_id" in body.model_fields_set and body.asset_id != schedule.asset_id:
        if body.asset_id is not None:
            asset = await service.active_asset(session, org, body.asset_id)
            schedule.place = asset.place
        schedule.asset_id = body.asset_id
    if body.place is not None:
        schedule.place = body.place

    first = body.first_due or schedule.first_due
    every = body.every or schedule.every
    unit = body.unit.value if body.unit else schedule.unit
    if (first, every, unit) != (schedule.first_due, schedule.every, schedule.unit):
        schedule.first_due, schedule.every, schedule.unit = first, every, unit
        schedule.next_due = await _next_due(session, schedule)
    schedule.version += 1
    await session.flush()
    return schedule


async def generate_due(session: AsyncSession, *, today: date) -> int:
    """Claim due schedules. The order and the new cursor commit together."""
    due = await session.scalars(
        select(WorkOrderSchedule)
        .join(
            OrganisationApp,
            OrganisationApp.organisation_id == WorkOrderSchedule.organisation_id,
        )
        .join(
            PlatformOrganisation,
            PlatformOrganisation.id == WorkOrderSchedule.organisation_id,
        )
        .where(
            OrganisationApp.app_key == "workorders",
            OrganisationApp.enabled.is_(True),
            PlatformOrganisation.status == OrganisationStatus.ACTIVE.value,
            WorkOrderSchedule.active.is_(True),
            WorkOrderSchedule.ended.is_(False),
            WorkOrderSchedule.next_due <= today,
        )
        .order_by(WorkOrderSchedule.organisation_id, WorkOrderSchedule.id)
        .with_for_update(of=WorkOrderSchedule, skip_locked=True)
        .execution_options(populate_existing=True)
    )
    created = 0
    for schedule in due:
        org = schedule.organisation_id
        if schedule.asset_id:
            in_service = await session.scalar(
                select(WorkOrderAsset.in_service)
                .where(
                    WorkOrderAsset.organisation_id == org,
                    WorkOrderAsset.id == schedule.asset_id,
                )
                .with_for_update(read=True)
            )
            if not in_service:
                continue
        template = await service.by_id(
            session, WorkOrderTemplate, org, schedule.template_id
        )
        await service.open_order(
            session,
            org,
            title=template.title,
            description=template.description,
            priority=template.priority,
            category=template.category,
            template=template,
            place=schedule.place,
            asset_id=schedule.asset_id,
            schedule_id=schedule.id,
            scheduled_for=schedule.next_due,
            due_at=dates.end_of_day(schedule.next_due),
        )
        schedule.next_due = dates.next_date(
            schedule.first_due,
            today,
            schedule.every,
            dates.WorkOrderPeriod(schedule.unit),
        )
        schedule.version += 1
        created += 1
    await session.flush()
    return created
