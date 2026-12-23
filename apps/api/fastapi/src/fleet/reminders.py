"""Each organisation commits independently, including its reminder markers."""

import logging
from datetime import datetime, timedelta
from uuid import uuid4

from sqlalchemy import delete, or_, select, text, union, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from src.organisations import service
from src.utils.timezones import GRENADA, utc_to_local

from . import notifications as bells
from .models import Key, KeyEvent, PhoneRequest, Vehicle

logger = logging.getLogger(__name__)
RECEIPT_BATCH_SIZE = 500
RECEIPT_RETENTION = timedelta(days=60)


async def remind(session: AsyncSession, org: str, now: datetime) -> int:
    if not await service.is_app_enabled(session, organisation_id=org, app_key="fleet"):
        return 0
    today = utc_to_local(now, GRENADA).date()
    members, officers, managers = await bells.recipients(session, org)
    count = 0
    vehicles = (
        select(Vehicle)
        .where(
            Vehicle.organisation_id == org,
            Vehicle.status != "retired",
            or_(
                *(
                    getattr(Vehicle, field) <= today + timedelta(days=30)
                    for field in bells.DATES
                )
            ),
        )
        .order_by(Vehicle.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    for vehicle in await session.scalars(vehicles):
        for field, name in bells.DATES.items():
            due = getattr(vehicle, field)
            if due is None or not managers:
                continue
            days = (due - today).days
            stage = 3 if days < 0 else 2 if days <= 7 else 1 if days <= 30 else 0
            marker = name + "_stage"
            if stage > getattr(vehicle, marker):
                threshold = {1: 30, 2: 7, 3: 0}[stage]
                # The locked stage advances with the bell. A changed date
                # resets it, even if the old date is later restored.
                count += await bells.bell(
                    session,
                    org,
                    f"fleet.{name}_{threshold}",
                    vehicle.number,
                    managers,
                    str(uuid4()),
                )
                setattr(vehicle, marker, stage)
    keys = (
        select(Key)
        .where(
            Key.organisation_id == org,
            Key.status == "out",
            Key.due_back_at < now,
            Key.reminded_due.is_distinct_from(Key.due_back_at),
        )
        .order_by(Key.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    for key in await session.scalars(keys):
        users = officers.copy()
        if key.holder_user_id in members and key.holder_user_id is not None:
            users.add(key.holder_user_id)
        if users:
            count += await bells.bell(
                session,
                org,
                bells.OVERDUE,
                key.number,
                users,
                f"{key.id}:{key.due_back_at}",
            )
            key.reminded_due = key.due_back_at
    await session.flush()
    return count


async def remove_holders(session: AsyncSession, org: str, now: datetime) -> int:
    # A handover stays on the same loan. A later checkout cannot make the
    # new contractor's name eligible on an earlier return date.
    end = aliased(KeyEvent)
    returned = (
        select(end.id)
        .where(
            end.organisation_id == KeyEvent.organisation_id,
            end.key_id == KeyEvent.key_id,
            end.loan_id == KeyEvent.loan_id,
            end.action.in_(("taken_back", "found", "retired")),
            end.recorded_at + text("interval '12 months'") <= now,
        )
        .exists()
    )
    rows = await session.scalars(
        update(KeyEvent)
        .where(
            KeyEvent.organisation_id == org,
            KeyEvent.holder_user_id.is_(None),
            KeyEvent.holder_name.is_not(None),
            returned,
        )
        .values(holder_name=None, holder_company=None, holder_removed_at=now)
        .returning(KeyEvent.id)
        .execution_options(synchronize_session=False)
    )
    return len(rows.all())


async def _remove_receipts(session: AsyncSession, org: str, now: datetime) -> int:
    expired = (
        select(PhoneRequest.client_key)
        .where(
            PhoneRequest.organisation_id == org,
            PhoneRequest.created_at < now - RECEIPT_RETENTION,
        )
        .order_by(PhoneRequest.created_at, PhoneRequest.client_key)
        .limit(RECEIPT_BATCH_SIZE)
        .with_for_update(skip_locked=True)
    )
    removed = await session.scalars(
        delete(PhoneRequest)
        .where(
            PhoneRequest.organisation_id == org, PhoneRequest.client_key.in_(expired)
        )
        .returning(PhoneRequest.client_key)
        .execution_options(synchronize_session=False)
    )
    return len(removed.all())


async def sweep(session: AsyncSession, now: datetime, *, cleanup: bool = False) -> int:
    others = (
        select(PhoneRequest.organisation_id).where(
            PhoneRequest.created_at < now - RECEIPT_RETENTION
        )
        if cleanup
        else select(Vehicle.organisation_id)
    )
    orgs = list(
        await session.scalars(
            union(select(Key.organisation_id), others).order_by("organisation_id")
        )
    )
    total = 0
    receipts = 0
    process = remove_holders if cleanup else remind
    for org in orgs:
        try:
            count = await process(session, org, now)
            # commit: one organisation after the other, so a failure undoes only its own
            await session.commit()
            total += count
            if cleanup:
                while True:
                    removed = await _remove_receipts(session, org, now)
                    # commit: release locks between bounded receipt batches
                    await session.commit()
                    receipts += removed
                    if removed < RECEIPT_BATCH_SIZE:
                        break
        except Exception as error:
            await session.rollback()
            logger.error(
                "Fleet job failed for one organisation",
                extra={"organisation_id": org, "error_type": type(error).__name__},
            )
    if cleanup:
        logger.info(
            "Fleet cleanup completed",
            extra={"phone_requests_removed": receipts, "holders_removed": total},
        )
    return total
