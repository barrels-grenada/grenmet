from datetime import timedelta
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.exceptions import AppValidationError
from src.organisations.dependencies import OrgContext
from src.pagination import PaginatedResponse, PaginationParams
from src.utils.datetime import utc_now
from src.utils.timezones import GRENADA, utc_to_local

from . import check_lists, defects, service, vehicles
from . import schemas as s
from .models import Defect, Vehicle, VehicleCheck


async def checklist(
    session: AsyncSession, org: OrgContext, vehicle_id: UUID
) -> s.CheckList:
    vehicle = await service.get(session, Vehicle, org.organisation_id, vehicle_id)
    return check_lists.LISTS[vehicle.kind][-1]


async def submit(
    session: AsyncSession, org: OrgContext, vehicle_id: UUID, body: s.CheckSend
) -> VehicleCheck:
    receipt, new = await service.claim(session, org, "check", vehicle_id, body)
    if not new:
        return await service.get(
            session, VehicleCheck, org.organisation_id, receipt.result_id
        )
    vehicle = await vehicles.editable(session, org, vehicle_id)
    result, faults = check_lists.evaluate(vehicle.kind, body)
    now = utc_now()
    effective = min(body.client_time, now)
    if (
        result != "failed"
        and body.odometer_km is not None
        and not body.odometer_corrected
    ):
        latest = await session.scalar(
            select(VehicleCheck.odometer_km)
            .where(
                VehicleCheck.organisation_id == org.organisation_id,
                VehicleCheck.vehicle_id == vehicle_id,
                VehicleCheck.odometer_km.is_not(None),
                VehicleCheck.effective_at < effective,
            )
            .order_by(
                VehicleCheck.effective_at.desc(),
                VehicleCheck.received_at.desc(),
                VehicleCheck.id.desc(),
            )
            .limit(1)
        )
        if latest is not None and body.odometer_km < latest:
            raise AppValidationError(
                "The odometer shows less than at the last check. Correct it, or confirm it."
            )
    day = (
        utc_to_local(effective, GRENADA).date()
        if now - effective <= timedelta(hours=48)
        else None
    )
    check = VehicleCheck(
        id=receipt.result_id,
        organisation_id=org.organisation_id,
        vehicle_id=vehicle_id,
        checked_by=org.user.id,
        received_at=now,
        effective_at=effective,
        check_day=day,
        result=result,
        request_hash=receipt.request_hash,
        **body.model_dump(),
    )
    session.add(check)
    await session.flush()
    if faults:
        # Lock matching rows as order replies can change them independently.
        rows = await session.scalars(
            select(Defect)
            .where(
                Defect.organisation_id == org.organisation_id,
                Defect.vehicle_id == vehicle_id,
                Defect.status == "open",
                Defect.point.in_([point.key for point in faults]),
            )
            .order_by(Defect.id)
            .with_for_update()
        )
        existing = {row.point: row for row in rows}
        remarks = {a.key: a.remark for a in body.answers}
        for point in faults:
            remark = remarks[point.key]
            assert remark is not None
            await defects.record(
                session,
                org,
                vehicle,
                check_id=check.id,
                point=point.key,
                safety=point.safety,
                note=remark,
                existing=existing.get(point.key),
            )
    return check


async def history(
    session: AsyncSession, org: OrgContext, vehicle_id: UUID, paging: PaginationParams
) -> PaginatedResponse[s.CheckPublic]:
    await service.get(session, Vehicle, org.organisation_id, vehicle_id)
    return await service.page(
        session,
        select(VehicleCheck)
        .where(
            VehicleCheck.organisation_id == org.organisation_id,
            VehicleCheck.vehicle_id == vehicle_id,
        )
        .order_by(
            VehicleCheck.effective_at.desc(),
            VehicleCheck.received_at.desc(),
            VehicleCheck.id,
        ),
        paging,
        s.CheckPublic,
    )
