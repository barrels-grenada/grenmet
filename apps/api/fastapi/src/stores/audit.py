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
    PurchaseDecision,
    PurchaseLine,
    PurchaseOrder,
    PurchasePolicy,
    PurchaseRound,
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
    """History of a budget request: the reading rule of the request itself (active
    employment, the read key and what is visible), so the history never shows more
    than the request does."""
    from . import budget  # budget imports this module's neighbours; keep it lazy

    record_id: uuid.UUID | None = parse_uuid(entity_id)
    if record_id is None:
        return False
    return await budget.read_visibility(session, actor, record_id)


async def _purchase(
    session: AsyncSession, actor: User, entity_id: str, *, policy: bool = False
) -> bool:
    from src.feature_flags.releases import PURCHASE_ORDERS
    from src.feature_flags.service import is_enabled

    from . import purchases

    record_id = parse_uuid(entity_id)
    return (
        record_id is not None
        and await is_enabled(session, PURCHASE_ORDERS.key)
        and await purchases.history_visible(session, actor, record_id, policy=policy)
    )


async def _policy(session: AsyncSession, actor: User, entity_id: str) -> bool:
    return await _purchase(session, actor, entity_id, policy=True)


def register() -> None:
    registry.register_entity("stores_purchase", _purchase)
    registry.register_entity("stores_purchase_policy", _policy)
    registry.track(
        PurchasePolicy, record_type="stores_purchase_policy", sensitive=("levels",)
    )
    registry.track(
        PurchaseOrder,
        record_type="stores_purchase",
        sensitive=("supplier", "budget_reference", "total_minor", "candidates"),
    )
    for model, kind, fields in (
        (PurchaseLine, "line", ("amount_minor",)),
        (PurchaseRound, "round", ("content", "levels")),
        (PurchaseDecision, "decision", ("reason",)),
    ):
        registry.track(
            model,
            record_type=f"stores_purchase_{kind}",
            entity_type="stores_purchase",
            entity_id_attr="order_id",
            sensitive=fields,
        )
    registry.register_entity("stores_budget_request", _budget_request)
    registry.track(
        BudgetRequest,
        record_type="stores_budget_request",
        label="Budget request",
        sensitive=(
            "item",
            "details",
            "budget_line",
            "replaces_item",
            "substitute_reason",
            "budgeted_amount_minor",
            "requested_amount_minor",
            "receipt_note",
            "client_key",
            "client_hash",
        ),
    )
    registry.track(
        BudgetRequestDecision,
        record_type="stores_budget_request_decision",
        entity_type="stores_budget_request",
        entity_id_attr="request_id",
        label="Budget request decision",
        sensitive=("note", "requested_amount_minor"),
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
