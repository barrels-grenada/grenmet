"""Sample stores: a store room, stock, and requisitions of the sample department.

Items and the store room belong to the whole GAA organisation, so real staff can see
them; their codes start with ``SAMPLE``. Only the sample department asks for anything.
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Final

from sqlalchemy import func, select

from scripts.sample_data.common import (
    SampleSeedRefusedError,
    acting_as,
    nothing_queued,
)
from scripts.sample_data.people import ACCOUNTS as PEOPLE_ACCOUNTS
from scripts.sample_data.people import DEPARTMENT_ID, ORGANISATION_ID, staff_account
from scripts.sample_data.people import check as check_department
from src.staff.models import Department
from src.stores import access, service
from src.stores.access import Context
from src.stores.models import (
    MovementKind,
    Requisition,
    RequisitionStatus,
    StockMovement,
    StoreItem,
    StoreLocation,
)
from src.stores.schemas import (
    DeliveryLine,
    ItemCreate,
    LocationCreate,
    RequisitionApprove,
    RequisitionCreate,
    RequisitionDeliver,
    RequisitionLineCreate,
    RequisitionReject,
    StockMovementCreate,
)

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

    from scripts.sample_data.common import Database, SeedResult

LOCATION: Final = ("SAMPLE-ROOM", "Sample store room (made-up data)")
#: Code, name, category, unit, how many arrive.
ITEMS: Final = (
    ("SAMPLE-PAPER", "Sample copy paper A4", "Office", "ream", 60),
    ("SAMPLE-PENS", "Sample ballpoint pens", "Office", "box", 25),
    ("SAMPLE-GLOVES", "Sample work gloves", "Safety", "pair", 40),
    ("SAMPLE-VEST", "Sample reflective vest", "Safety", "each", 12),
    ("SAMPLE-SOAP", "Sample hand soap", "Cleaning", "litre", 8),
)
S: Final = RequisitionStatus
#: Purpose, where it ends up, and what is asked for.
REQUISITIONS: Final = (
    ("SAMPLE: paper for the office", S.DELIVERED, {"SAMPLE-PAPER": 5}),
    (
        "SAMPLE: safety gear for new staff",
        S.PARTIALLY_DELIVERED,
        {"SAMPLE-GLOVES": 6, "SAMPLE-VEST": 6},
    ),
    ("SAMPLE: pens for the front desk", S.APPROVED, {"SAMPLE-PENS": 4}),
    ("SAMPLE: soap for the kitchen", S.SUBMITTED, {"SAMPLE-SOAP": 2}),
    ("SAMPLE: vests for visitors", S.REJECTED, {"SAMPLE-VEST": 12}),
    ("SAMPLE: gloves for the garden", S.DRAFT, {"SAMPLE-GLOVES": 3}),
)
ACCOUNTS: Final = (PEOPLE_ACCOUNTS[0], PEOPLE_ACCOUNTS[2])


def plan() -> list[str]:
    return [
        f"store room '{LOCATION[1]}' with {len(ITEMS)} stocked items",
        f"{len(REQUISITIONS)} requisitions of the sample department, one in each state",
    ]


def databases() -> list[Database | None]:
    """None besides the main one."""
    return []


async def check(session: AsyncSession) -> None:
    """Refuse the run when somebody else uses one of the ``SAMPLE`` codes.

    In capitals or not: the service allows only one of the two."""
    await check_department(session)
    own_items = {(sku, name) for sku, name, *_ in ITEMS}
    rooms = await session.execute(
        select(StoreLocation.code, StoreLocation.name).where(
            StoreLocation.organisation_id == ORGANISATION_ID,
            func.lower(StoreLocation.code) == LOCATION[0].lower(),
        )
    )
    items = await session.execute(
        select(StoreItem.sku, StoreItem.name).where(
            StoreItem.organisation_id == ORGANISATION_ID,
            func.lower(StoreItem.sku).in_([sku.lower() for sku, _name in own_items]),
        )
    )
    foreign = [room for room in rooms.tuples() if room != LOCATION]
    foreign += [item for item in items.tuples() if item not in own_items]
    for code, name in foreign:
        raise SampleSeedRefusedError(
            f"The stores code {code} is called '{name}': this tool did not make it, or "
            "somebody has changed it since"
        )


async def seed(session: AsyncSession, result: SeedResult) -> None:
    if await session.get(Department, DEPARTMENT_ID) is None:
        result.skipped.append("stores: load the area 'people' first")
        return
    manager, officer = [
        Context(
            acting_as(await staff_account(session, account, result)),
            ORGANISATION_ID,
            DEPARTMENT_ID,
        )
        for account in ACCOUNTS
    ]
    with nothing_queued():
        room = await _room(session, manager, result)
        items = {
            item[0]: await _item(session, manager, room, item, result) for item in ITEMS
        }
        for requisition in REQUISITIONS:
            await _requisition(
                session, officer, manager, room, items, requisition, result
            )


async def _room(
    session: AsyncSession, manager: Context, result: SeedResult
) -> StoreLocation:
    code, name = LOCATION
    held = await session.scalar(
        select(StoreLocation).where(
            StoreLocation.organisation_id == ORGANISATION_ID, StoreLocation.code == code
        )
    )
    if held is not None:
        return held
    result.created.append(f"store:{code}")
    return await service.create_location(
        session, manager, LocationCreate(code=code, name=name)
    )


async def _item(
    session: AsyncSession,
    manager: Context,
    room: StoreLocation,
    sample: tuple[str, str, str, str, int],
    result: SeedResult,
) -> StoreItem:
    sku, name, category, unit, arrives = sample
    item = await session.scalar(
        select(StoreItem).where(
            StoreItem.organisation_id == ORGANISATION_ID, StoreItem.sku == sku
        )
    )
    if item is None:
        item = await service.create_item(
            session,
            manager,
            ItemCreate(sku=sku, name=name, category=category, unit=unit),
        )
        result.created.append(f"item:{sku}")
    moved = await session.scalar(
        select(StockMovement.id).where(StockMovement.item_id == item.id).limit(1)
    )
    if moved is None and item.is_active and room.is_active:
        await access.require_organisation_wide_manage(session, manager)
        await service.record_movement(
            session,
            manager,
            StockMovementCreate(
                item_id=item.id,
                location_id=room.id,
                kind=MovementKind.RECEIPT,
                quantity=arrives,
                reason="SAMPLE: opening stock",
            ),
        )
        await session.commit()
    return item


async def _requisition(
    session: AsyncSession,
    officer: Context,
    manager: Context,
    room: StoreLocation,
    items: dict[str, StoreItem],
    sample: tuple[str, RequisitionStatus, dict[str, int]],
    result: SeedResult,
) -> None:
    """Made once and moved to its end. A run that broke off is finished by the next
    one, unless somebody else has decided or changed it. A requisition of anybody else
    is never touched, also when it has the same purpose."""
    purpose, end, wanted = sample
    held = await session.scalar(
        select(Requisition).where(
            Requisition.department_id == DEPARTMENT_ID,
            Requisition.requester_user_id == officer.user.id,
            Requisition.purpose == purpose,
        )
    )
    started = held.status if held is not None else None
    if held is not None and (
        started not in (S.SUBMITTED, S.APPROVED)
        or started == end
        or held.decided_by_user_id not in (None, manager.user.id)
    ):
        return
    if held is not None and {
        line.item_id: line.requested_quantity for line in held.lines
    } != {items[sku].id: quantity for sku, quantity in wanted.items()}:
        result.skipped.append(f"{purpose}: somebody changed its lines")
        return
    if not room.is_active or not all(items[sku].is_active for sku in wanted):
        result.skipped.append(f"{purpose}: somebody closed the store room or an item")
        return
    if held is None:
        held = await service.create_requisition(
            session,
            officer,
            RequisitionCreate(
                purpose=purpose,
                lines=[
                    RequisitionLineCreate(item_id=items[sku].id, quantity=quantity)
                    for sku, quantity in wanted.items()
                ],
                submit=end != S.DRAFT,
            ),
        )
    result.created.append(purpose if started is None else f"{purpose} (finished)")
    if end in (S.DRAFT, S.SUBMITTED):
        return
    if end == S.REJECTED:
        await service.reject_requisition(
            session, manager, held.id, RequisitionReject(note="SAMPLE: too many")
        )
        return
    if started != S.APPROVED:
        held = await service.approve_requisition(
            session, manager, held.id, RequisitionApprove()
        )
    if end == S.APPROVED:
        return
    lines = held.lines if end == S.DELIVERED else held.lines[:1]
    requisition = await service.lock_for_delivery(session, manager, held.id)
    await service.deliver_requisition(
        session,
        manager,
        requisition,
        RequisitionDeliver(
            location_id=room.id,
            lines=[
                DeliveryLine(line_id=line.id, quantity=line.approved_quantity or 0)
                for line in lines
            ],
        ),
    )
    await session.commit()
