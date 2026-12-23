"""Stores change-history registrations: tracked models and who may read them."""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import registry
from src.audit.registry import parse_uuid
from src.auth.models import User
from src.auth.organisation_scope import holds_organisation_wide, permitted_departments
from src.auth.policy import has_permission
from src.staff.models import EmploymentRecord

from . import access
from .models import (
    BudgetDeputy,
    BudgetRequest,
    BudgetRequestDecision,
    BudgetRequestStatus,
    Requisition,
    RequisitionLine,
    StockLevel,
    StockMovement,
    StoreItem,
    StoreLocation,
)


async def _organisation_of(session: AsyncSession, actor: User) -> str | None:
    organisation_id: str | None = await session.scalar(
        select(EmploymentRecord.organisation_id).where(
            EmploymentRecord.user_id == actor.id
        )
    )
    return organisation_id


def _catalogue(model: type[StoreItem | StoreLocation]) -> registry.ReadCheck:
    """Items and locations: anyone with stores.view in the record's organisation."""

    async def check(session: AsyncSession, actor: User, entity_id: str) -> bool:
        record_id = parse_uuid(entity_id)
        if record_id is None or not has_permission(
            current_user=actor, permission_key="stores.view"
        ):
            return False
        record = await session.get(model, record_id)
        if record is None:
            return False
        organisation_id = getattr(record, "organisation_id", None)
        return actor.is_superuser or organisation_id == await _organisation_of(
            session, actor
        )

    return check


async def _requisition(session: AsyncSession, actor: User, entity_id: str) -> bool:
    record_id: uuid.UUID | None = parse_uuid(entity_id)
    record = await session.get(Requisition, record_id) if record_id else None
    if record is None:
        return False
    if record.requester_user_id == actor.id:
        return True
    for key in ("stores.approve", "stores.manage"):
        if has_permission(current_user=actor, permission_key=key) and (
            record.department_id
            in await permitted_departments(session, actor, record.organisation_id, key)
        ):
            return True
    return False


async def _may_read_budget_deputy(
    session: AsyncSession, actor: User, entity_id: str
) -> bool:
    """History of who the deputy was: only whoever may name the deputy."""
    organisation_id = await _organisation_of(session, actor)
    return (
        organisation_id == entity_id
        and has_permission(
            current_user=actor, permission_key=access.BUDGET_DEPUTY_MANAGE
        )
        and await holds_organisation_wide(
            session, actor, organisation_id, access.BUDGET_DEPUTY_MANAGE
        )
    )


async def _budget_request(session: AsyncSession, actor: User, entity_id: str) -> bool:
    """History of a budget request: the person who asks, and whoever may read it."""
    record_id: uuid.UUID | None = parse_uuid(entity_id)
    record = await session.get(BudgetRequest, record_id) if record_id else None
    if record is None:
        return False
    if record.requester_user_id == actor.id:
        return True
    if record.status == BudgetRequestStatus.DRAFT:
        return False
    for key in (
        access.BUDGET_READ,
        access.BUDGET_APPROVE_MANAGER,
        access.BUDGET_APPROVE_DIRECTOR,
    ):
        if has_permission(current_user=actor, permission_key=key) and (
            record.department_id
            in await permitted_departments(session, actor, record.organisation_id, key)
        ):
            return True
    for key in (access.BUDGET_APPROVE_GENERAL, access.BUDGET_RECEIVE):
        if has_permission(
            current_user=actor, permission_key=key
        ) and await holds_organisation_wide(
            session, actor, record.organisation_id, key
        ):
            return True
    return False


def register() -> None:
    registry.register_entity("stores_budget_request", _budget_request)
    registry.track(
        BudgetRequest,
        record_type="stores_budget_request",
        label="Budget request",
    )
    registry.track(
        BudgetRequestDecision,
        record_type="stores_budget_request_decision",
        entity_type="stores_budget_request",
        entity_id_attr="request_id",
        label="Budget request decision",
    )
    registry.track(
        BudgetDeputy,
        record_type="stores_budget_deputy",
        entity_type="stores_budget_deputy",
        entity_id_attr="organisation_id",
        label="Budget deputy",
    )
    registry.register_entity("stores_budget_deputy", _may_read_budget_deputy)
    registry.register_entity("stores_item", _catalogue(StoreItem))
    registry.track(StoreItem, record_type="stores_item", label="Stock item")
    registry.track(
        StockLevel,
        record_type="stock_level",
        entity_type="stores_item",
        entity_id_attr="item_id",
        label="Stock level",
    )
    registry.track(
        StockMovement,
        record_type="stock_movement",
        entity_type="stores_item",
        entity_id_attr="item_id",
        label="Stock movement",
    )
    registry.register_entity("store_location", _catalogue(StoreLocation))
    registry.track(StoreLocation, record_type="store_location", label="Store location")
    registry.register_entity("stores_requisition", _requisition)
    registry.track(
        Requisition, record_type="stores_requisition", label="Stores requisition"
    )
    registry.track(
        RequisitionLine,
        record_type="stores_requisition_line",
        entity_type="stores_requisition",
        entity_id_attr="requisition_id",
        label="Requisition line",
    )
