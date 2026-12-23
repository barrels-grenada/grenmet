"""Every repair and report takes the vehicle lock used by release."""

from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations.dependencies import OrgContext
from src.pagination import PaginatedResponse, PaginationParams
from src.utils.datetime import utc_now

from . import schemas as s
from . import service, transitions, vehicles, work_orders
from .models import Defect, PhoneRequest, Vehicle


async def record(
    session: AsyncSession,
    org: OrgContext,
    vehicle: Vehicle,
    *,
    safety: bool,
    note: str,
    check_id: UUID | None = None,
    point: str | None = None,
    receipt: PhoneRequest | None = None,
    body: s.Report | None = None,
    existing: Defect | None = None,
) -> Defect:
    if existing is None:
        defect = Defect(
            id=receipt.result_id if receipt else uuid4(),
            organisation_id=org.organisation_id,
            vehicle_id=vehicle.id,
            point=point,
            check_id=check_id,
            safety=safety,
            note=note,
            reported_by=org.user.id,
            reported_at=utc_now(),
        )
        if receipt and body:
            defect.client_key = body.client_key
            defect.client_time = body.client_time
            defect.request_hash = receipt.request_hash
        session.add(defect)
        request_order = safety
    else:
        defect = existing
        request_order = safety and not defect.safety
        if request_order:
            # Keep the original report. The new check records the safety finding.
            defect.safety = True
    if safety and vehicle.status == "in_service":
        entry = vehicles.block(vehicle, org.user.id, "Safety defect")
        if receipt and body:
            entry.client_key = body.client_key
            entry.client_time = body.client_time
            entry.request_hash = receipt.request_hash
        session.add(entry)
    await session.flush()
    if request_order and defect.work_order_status in ("not_asked", "refused"):
        await work_orders.ask(session, defect, vehicle, automatic=True, remark=note)
    return defect


async def report(
    session: AsyncSession, org: OrgContext, vehicle_id: UUID, body: s.Report
) -> Defect:
    receipt, new = await service.claim(session, org, "defect", vehicle_id, body)
    if not new:
        return await service.get(
            session, Defect, org.organisation_id, receipt.result_id
        )
    vehicle = await vehicles.editable(session, org, vehicle_id)
    return await record(
        session,
        org,
        vehicle,
        safety=body.safety,
        note=body.note,
        receipt=receipt,
        body=body,
    )


async def repair(
    session: AsyncSession, org: OrgContext, defect_id: UUID, body: s.Repair
) -> Defect:
    row = await service.get(session, Defect, org.organisation_id, defect_id)
    await service.get(session, Vehicle, org.organisation_id, row.vehicle_id, lock=True)
    row = await service.get(session, Defect, org.organisation_id, defect_id, lock=True)
    transitions.move_defect(row)
    row.repaired_by = org.user.id
    row.repaired_at = utc_now()
    row.repair_note = body.note
    await session.flush()
    return row


async def order(session: AsyncSession, org: OrgContext, defect_id: UUID) -> Defect:
    row = await service.get(session, Defect, org.organisation_id, defect_id, lock=True)
    vehicle = await service.get(session, Vehicle, org.organisation_id, row.vehicle_id)
    await work_orders.ask(session, row, vehicle)
    return row


async def search(
    session: AsyncSession,
    org: OrgContext,
    paging: PaginationParams,
    *,
    is_open: bool | None,
    vehicle_id: UUID | None,
    safety: bool | None,
) -> PaginatedResponse[s.DefectPublic]:
    query = select(Defect).where(Defect.organisation_id == org.organisation_id)
    if is_open is not None:
        query = query.where(Defect.status == ("open" if is_open else "repaired"))
    if vehicle_id:
        query = query.where(Defect.vehicle_id == vehicle_id)
    if safety is not None:
        query = query.where(Defect.safety == safety)
    return await service.page(
        session,
        query.order_by(Defect.reported_at.desc(), Defect.id),
        paging,
        s.DefectPublic,
    )
