"""Preventive work is due on the organisation's Grenada calendar."""

from datetime import date, time

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.exceptions import AppValidationError
from src.organisations.models import (
    OrganisationApp,
    OrganisationStatus,
    PlatformOrganisation,
)
from src.utils.timezones import GRENADA, local_to_utc

from . import dates, schemas, service
from .models import WorkOrderAsset, WorkOrderSchedule, WorkOrderTemplate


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


async def set_active(
    session: AsyncSession, org: str, schedule_id: str, active: bool
) -> WorkOrderSchedule:
    schedule = await service.by_id(
        session, WorkOrderSchedule, org, schedule_id, lock=True
    )
    schedule.active = active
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
            due_at=local_to_utc(schedule.next_due, time(23, 59, 59), GRENADA),
        )
        schedule.next_due = dates.next_date(
            schedule.first_due,
            today,
            schedule.every,
            dates.WorkOrderPeriod(schedule.unit),
        )
        created += 1
    await session.flush()
    return created
