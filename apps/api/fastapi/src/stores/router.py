import uuid
from collections.abc import Awaitable, Callable
from typing import Annotated, Any

from fastapi import APIRouter, Query, Response, status

from src import idempotency
from src.dependencies import CurrentUser, SessionDep
from src.idempotency import RequiredIdempotencyKey
from src.models import ApiError, ValidationErrorResponse
from src.openapi_responses import (
    AUTHENTICATED,
    BAD_REQUEST,
    CONFLICT,
    NOT_FOUND,
    ResponseMap,
)
from src.pagination import PaginationDep

from . import access, budget, purchase_router, service
from .dependencies import BudgetContext, BudgetPageOrganisation, StoresContext
from .models import BudgetRequestStatus, RequisitionStatus, StoreItem, StoreLocation
from .schemas import (
    BudgetApprove,
    BudgetCancel,
    BudgetDeputyPerson,
    BudgetDeputyPublic,
    BudgetDeputySet,
    BudgetNote,
    BudgetReceive,
    BudgetRequestCreate,
    BudgetRequestListPublic,
    BudgetRequestPublic,
    BudgetRequestUpdate,
    BudgetSubmit,
    ItemCreate,
    ItemListPublic,
    ItemPublic,
    ItemUpdate,
    LocationCreate,
    LocationListPublic,
    LocationPublic,
    LocationUpdate,
    RequisitionApprove,
    RequisitionCreate,
    RequisitionDeliver,
    RequisitionListPublic,
    RequisitionPublic,
    RequisitionReject,
    RequisitionUpdate,
    StockLevelListPublic,
    StockLevelPublic,
    StockMovementCreate,
    StockMovementListPublic,
    StockMovementPublic,
    StoresAccessPublic,
)

router = APIRouter(prefix="/stores", tags=["stores"])
router.include_router(purchase_router.router)

ERRORS = {**AUTHENTICATED, **NOT_FOUND, **CONFLICT, **BAD_REQUEST}

RETRY_DESCRIPTION = (
    " An optional Idempotency-Key replays the first answer for the same request "
    "after checking the caller's current access. Replays include "
    "Idempotency-Replayed: true. Reusing the key for a different request returns 409."
)

#: A refusal the service words itself (a deputy who cannot open requests) answers
#: ``{"detail": "<string>"}`` (ApiError), beside the request validation 422.
DEPUTY_REFUSED: ResponseMap = {
    422: {
        "model": ApiError | ValidationErrorResponse,
        "description": "The person cannot be the deputy (not employed, or without "
        "the deputy role), or the request is malformed",
    },
}


async def _book(
    session: SessionDep,
    ctx: StoresContext,
    response: Response,
    *,
    key: str | None,
    scope: str,
    request_body: dict[str, Any],
    handler: Callable[[], Awaitable[idempotency.HandlerResult]],
) -> dict[str, Any]:
    if key is None:
        status_code, body = await handler()
    else:
        result = await idempotency.run_idempotent(
            session,
            scope=scope,
            organisation_id=ctx.organisation_id,
            key=key,
            request_body={**request_body, "user_id": str(ctx.user.id)},
            handler=handler,
        )
        status_code, body = result.status_code, result.body
        if result.replayed:
            response.headers["Idempotency-Replayed"] = "true"
    await session.commit()
    response.status_code = status_code
    return body


async def _public(
    session: SessionDep, ctx: StoresContext, requisition: Any
) -> RequisitionPublic:
    return (await service.to_public(session, ctx, [requisition]))[0]


@router.get(
    "/access",
    operation_id="storesGetAccess",
    response_model=StoresAccessPublic,
    summary="Stores access for the caller",
    description="Organisation, department and which stores actions the caller may take. UI hint only; every endpoint still enforces its permission.",
    responses=AUTHENTICATED,
)
async def get_access(*, session: SessionDep, ctx: BudgetContext) -> Any:
    base = await service.get_access(session, ctx)
    return budget.with_budget_access(base, await budget.read_access_flags(session, ctx))


# --- Catalogue -----------------------------------------------------------------


@router.get(
    "/items",
    operation_id="storesListItems",
    response_model=ItemListPublic,
    summary="List stock items",
    description="Catalogue of the caller's organisation with total on-hand. Requires stores.view.",
    responses=AUTHENTICATED,
)
async def list_items(
    *,
    session: SessionDep,
    ctx: StoresContext,
    pagination: PaginationDep,
    q: Annotated[str | None, Query(max_length=100)] = None,
    category: Annotated[str | None, Query(max_length=100)] = None,
    active: bool | None = None,
) -> Any:
    rows, total = await service.list_items(
        session,
        ctx,
        q=q,
        category=category,
        active=active,
        skip=pagination.skip,
        limit=pagination.limit,
    )
    return ItemListPublic(
        data=[
            ItemPublic(
                id=item.id,
                sku=item.sku,
                name=item.name,
                category=item.category,
                unit=item.unit,
                is_active=item.is_active,
                on_hand=on_hand,
            )
            for item, on_hand in rows
        ],
        count=total,
        page=pagination.page,
        size=pagination.size,
    )


def _item_public(item: Any, on_hand: int) -> ItemPublic:
    return ItemPublic(
        id=item.id,
        sku=item.sku,
        name=item.name,
        category=item.category,
        unit=item.unit,
        is_active=item.is_active,
        on_hand=on_hand,
    )


@router.post(
    "/items",
    operation_id="storesCreateItem",
    response_model=ItemPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Add a stock item",
    description="Requires an organisation-wide stores.manage grant.",
    responses=ERRORS,
)
async def create_item(
    *, session: SessionDep, ctx: StoresContext, payload: ItemCreate
) -> Any:
    item = await service.create_item(session, ctx, payload)
    return _item_public(item, 0)


@router.patch(
    "/items/{item_id}",
    operation_id="storesUpdateItem",
    response_model=ItemPublic,
    summary="Edit or retire a stock item",
    description="Requires an organisation-wide stores.manage grant. Items are deactivated, never deleted.",
    responses=ERRORS,
)
async def update_item(
    *,
    session: SessionDep,
    ctx: StoresContext,
    item_id: uuid.UUID,
    payload: ItemUpdate,
) -> Any:
    item = await service.update_item(session, ctx, item_id, payload)
    return _item_public(item, await service.on_hand_for(session, item.id))


# --- Locations -----------------------------------------------------------------


@router.get(
    "/locations",
    operation_id="storesListLocations",
    response_model=LocationListPublic,
    summary="List store locations",
    description="Requires stores.view.",
    responses=AUTHENTICATED,
)
async def list_locations(*, session: SessionDep, ctx: StoresContext) -> Any:
    rows = await service.list_locations(session, ctx)
    return LocationListPublic(
        data=[LocationPublic.model_validate(r, from_attributes=True) for r in rows],
        count=len(rows),
    )


@router.post(
    "/locations",
    operation_id="storesCreateLocation",
    response_model=LocationPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Add a store location",
    description="Requires an organisation-wide stores.manage grant.",
    responses=ERRORS,
)
async def create_location(
    *, session: SessionDep, ctx: StoresContext, payload: LocationCreate
) -> Any:
    return await service.create_location(session, ctx, payload)


@router.patch(
    "/locations/{location_id}",
    operation_id="storesUpdateLocation",
    response_model=LocationPublic,
    summary="Rename or retire a store location",
    description="Requires an organisation-wide stores.manage grant.",
    responses=ERRORS,
)
async def update_location(
    *,
    session: SessionDep,
    ctx: StoresContext,
    location_id: uuid.UUID,
    payload: LocationUpdate,
) -> Any:
    return await service.update_location(session, ctx, location_id, payload)


# --- Stock ---------------------------------------------------------------------


@router.get(
    "/stock",
    operation_id="storesListStock",
    response_model=StockLevelListPublic,
    summary="List stock levels",
    description="On-hand quantity per item and location. Requires stores.view.",
    responses=AUTHENTICATED,
)
async def list_stock(
    *,
    session: SessionDep,
    ctx: StoresContext,
    pagination: PaginationDep,
    location_id: uuid.UUID | None = None,
    item_id: uuid.UUID | None = None,
) -> Any:
    rows, total = await service.list_stock(
        session,
        ctx,
        location_id=location_id,
        item_id=item_id,
        skip=pagination.skip,
        limit=pagination.limit,
    )
    return StockLevelListPublic(
        data=[
            StockLevelPublic(
                item_id=item.id,
                sku=item.sku,
                item_name=item.name,
                category=item.category,
                unit=item.unit,
                location_id=location.id,
                location_name=location.name,
                quantity=level.quantity,
            )
            for level, item, location in rows
        ],
        count=total,
        page=pagination.page,
        size=pagination.size,
    )


def _movement_public(movement: Any, item: Any, location: Any) -> StockMovementPublic:
    return StockMovementPublic(
        id=movement.id,
        item_id=item.id,
        sku=item.sku,
        item_name=item.name,
        location_id=location.id,
        location_name=location.name,
        kind=movement.kind,
        quantity_delta=movement.quantity_delta,
        balance_after=movement.balance_after,
        reason=movement.reason,
        requisition_id=movement.requisition_id,
        created_by_user_id=movement.created_by_user_id,
        created_at=movement.created_at,
    )


@router.post(
    "/stock-movements",
    operation_id="storesCreateStockMovement",
    response_model=StockMovementPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Record a receipt, issue or stock-count adjustment",
    description="Stock never goes below zero. Issues and adjustments need a reason. Requires an organisation-wide stores.manage grant."
    + RETRY_DESCRIPTION,
    responses=ERRORS,
)
async def create_stock_movement(
    *,
    session: SessionDep,
    ctx: StoresContext,
    response: Response,
    key: idempotency.OptionalIdempotencyKey,
    payload: StockMovementCreate,
) -> Any:
    await access.require_organisation_wide_manage(session, ctx)

    async def handler() -> idempotency.HandlerResult:
        movement = await service.record_movement(session, ctx, payload)
        item = await session.get(StoreItem, movement.item_id)
        location = await session.get(StoreLocation, movement.location_id)
        public = _movement_public(movement, item, location)
        return status.HTTP_201_CREATED, public.model_dump(mode="json")

    return await _book(
        session,
        ctx,
        response,
        key=key,
        scope="stores.stock-movement",
        request_body=payload.model_dump(mode="json"),
        handler=handler,
    )


@router.get(
    "/stock-movements",
    operation_id="storesListStockMovements",
    response_model=StockMovementListPublic,
    summary="List stock movements",
    description="Newest first; includes deliveries against requisitions. Requires stores.view.",
    responses=AUTHENTICATED,
)
async def list_stock_movements(
    *,
    session: SessionDep,
    ctx: StoresContext,
    pagination: PaginationDep,
    item_id: uuid.UUID | None = None,
    location_id: uuid.UUID | None = None,
    requisition_id: uuid.UUID | None = None,
) -> Any:
    rows, total = await service.list_movements(
        session,
        ctx,
        item_id=item_id,
        location_id=location_id,
        requisition_id=requisition_id,
        skip=pagination.skip,
        limit=pagination.limit,
    )
    return StockMovementListPublic(
        data=[_movement_public(m, i, loc) for m, i, loc in rows],
        count=total,
        page=pagination.page,
        size=pagination.size,
    )


# --- Requisitions --------------------------------------------------------------

REQUISITION_VISIBILITY = (
    "Requires stores.view. Requesters see their own requisitions. Department approvers "
    "and managers see non-drafts in scope. With purchase-orders enabled, eligible "
    "order preparers can also read approved requisitions in their current department."
)


@router.get(
    "/requisitions",
    operation_id="storesListRequisitions",
    response_model=RequisitionListPublic,
    summary="List requisitions",
    description=REQUISITION_VISIBILITY,
    responses=AUTHENTICATED,
)
async def list_requisitions(
    *,
    session: SessionDep,
    ctx: StoresContext,
    pagination: PaginationDep,
    status_filter: Annotated[
        list[RequisitionStatus] | None, Query(alias="status")
    ] = None,
    department_id: Annotated[str | None, Query(max_length=100)] = None,
    mine: bool = False,
) -> Any:
    rows, total = await service.list_requisitions(
        session,
        ctx,
        statuses=status_filter,
        department_id=department_id,
        mine=mine,
        skip=pagination.skip,
        limit=pagination.limit,
    )
    return RequisitionListPublic(
        data=await service.to_public(session, ctx, rows),
        count=total,
        page=pagination.page,
        size=pagination.size,
    )


@router.post(
    "/requisitions",
    operation_id="storesCreateRequisition",
    response_model=RequisitionPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Create a requisition",
    description="Saves a draft, or submits for approval when submit is true. Always filed under the caller's own department. Requires stores.request.",
    responses=ERRORS,
)
async def create_requisition(
    *, session: SessionDep, ctx: StoresContext, payload: RequisitionCreate
) -> Any:
    return await _public(
        session, ctx, await service.create_requisition(session, ctx, payload)
    )


@router.get(
    "/requisitions/{requisition_id}",
    operation_id="storesGetRequisition",
    response_model=RequisitionPublic,
    summary="Get a requisition",
    description=REQUISITION_VISIBILITY + " Other requisitions return 404.",
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def get_requisition(
    *, session: SessionDep, ctx: StoresContext, requisition_id: uuid.UUID
) -> Any:
    return await _public(
        session, ctx, await service.get_requisition(session, ctx, requisition_id)
    )


@router.patch(
    "/requisitions/{requisition_id}",
    operation_id="storesUpdateRequisition",
    response_model=RequisitionPublic,
    summary="Edit a draft requisition",
    description="Requester only, while the requisition is a draft.",
    responses=ERRORS,
)
async def update_requisition(
    *,
    session: SessionDep,
    ctx: StoresContext,
    requisition_id: uuid.UUID,
    payload: RequisitionUpdate,
) -> Any:
    return await _public(
        session,
        ctx,
        await service.update_requisition(session, ctx, requisition_id, payload),
    )


@router.post(
    "/requisitions/{requisition_id}/submit",
    operation_id="storesSubmitRequisition",
    response_model=RequisitionPublic,
    summary="Submit a draft requisition",
    description="Requester only.",
    responses=ERRORS,
)
async def submit_requisition(
    *, session: SessionDep, ctx: StoresContext, requisition_id: uuid.UUID
) -> Any:
    return await _public(
        session, ctx, await service.submit_requisition(session, ctx, requisition_id)
    )


@router.post(
    "/requisitions/{requisition_id}/cancel",
    operation_id="storesCancelRequisition",
    response_model=RequisitionPublic,
    summary="Cancel a draft or submitted requisition",
    description="Requester only.",
    responses=ERRORS,
)
async def cancel_requisition(
    *, session: SessionDep, ctx: StoresContext, requisition_id: uuid.UUID
) -> Any:
    return await _public(
        session, ctx, await service.cancel_requisition(session, ctx, requisition_id)
    )


@router.post(
    "/requisitions/{requisition_id}/approve",
    operation_id="storesApproveRequisition",
    response_model=RequisitionPublic,
    summary="Approve a submitted requisition",
    description="Needs stores.approve for the requisition's department; the requester can never approve their own. Quantities may be reduced per line.",
    responses=ERRORS,
)
async def approve_requisition(
    *,
    session: SessionDep,
    ctx: StoresContext,
    requisition_id: uuid.UUID,
    payload: RequisitionApprove,
) -> Any:
    return await _public(
        session,
        ctx,
        await service.approve_requisition(session, ctx, requisition_id, payload),
    )


@router.post(
    "/requisitions/{requisition_id}/reject",
    operation_id="storesRejectRequisition",
    response_model=RequisitionPublic,
    summary="Reject a submitted requisition",
    description="Needs stores.approve for the requisition's department; a note is required.",
    responses=ERRORS,
)
async def reject_requisition(
    *,
    session: SessionDep,
    ctx: StoresContext,
    requisition_id: uuid.UUID,
    payload: RequisitionReject,
) -> Any:
    return await _public(
        session,
        ctx,
        await service.reject_requisition(session, ctx, requisition_id, payload),
    )


@router.post(
    "/requisitions/{requisition_id}/deliver",
    operation_id="storesDeliverRequisition",
    response_model=RequisitionPublic,
    summary="Deliver approved quantities from a store location",
    description="Needs stores.manage for the requisition's department. Partial delivery is allowed; stock is decremented in the same transaction and a shortfall rejects the whole delivery."
    + RETRY_DESCRIPTION,
    responses=ERRORS,
)
async def deliver_requisition(
    *,
    session: SessionDep,
    ctx: StoresContext,
    response: Response,
    key: idempotency.OptionalIdempotencyKey,
    requisition_id: uuid.UUID,
    payload: RequisitionDeliver,
) -> Any:
    requisition = await service.lock_for_delivery(session, ctx, requisition_id)

    async def handler() -> idempotency.HandlerResult:
        await service.deliver_requisition(session, ctx, requisition, payload)
        public = await _public(session, ctx, requisition)
        return status.HTTP_200_OK, public.model_dump(mode="json")

    return await _book(
        session,
        ctx,
        response,
        key=key,
        scope="stores.requisition-deliver",
        request_body={
            **payload.model_dump(mode="json"),
            "requisition_id": str(requisition_id),
        },
        handler=handler,
    )


# --- Budget requests -----------------------------------------------------------


async def _budget_saved(
    session: SessionDep, ctx: StoresContext, request: Any
) -> BudgetRequestPublic:
    """The route owns the transaction: make the answer, then commit. An answer that
    cannot be made fails the request, so it must not leave the change behind."""
    answer = await _budget_public(session, ctx, request)
    await session.commit()
    return answer


async def _budget_public(
    session: SessionDep, ctx: StoresContext, request: Any
) -> BudgetRequestPublic:
    return (await budget.to_public(session, ctx, [request]))[0]


@router.get(
    "/budget-requests",
    operation_id="storesListBudgetRequests",
    response_model=BudgetRequestListPublic,
    summary="List budget requests",
    description="The caller's own budget requests plus the non-draft ones of departments in scope. Requires stores.budget_request.read, or stores.budget_request.read_as_deputy for only what waits for you as the named deputy.",
    responses=AUTHENTICATED,
)
async def list_budget_requests(
    *,
    session: SessionDep,
    ctx: BudgetContext,
    pagination: PaginationDep,
    status_filter: Annotated[
        list[BudgetRequestStatus] | None, Query(alias="status")
    ] = None,
    department_id: Annotated[str | None, Query(max_length=100)] = None,
    mine: bool = False,
    waiting_for_me: Annotated[
        bool,
        Query(description="Only the requests the caller can decide right now"),
    ] = False,
) -> Any:
    rows, total = await budget.list_requests(
        session,
        ctx,
        statuses=status_filter,
        department_id=department_id,
        mine=mine,
        waiting_for_me=waiting_for_me,
        skip=pagination.skip,
        limit=pagination.limit,
    )
    return BudgetRequestListPublic(
        data=await budget.to_public(session, ctx, rows),
        count=total,
        page=pagination.page,
        size=pagination.size,
    )


@router.post(
    "/budget-requests",
    operation_id="storesCreateBudgetRequest",
    response_model=BudgetRequestPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Ask for a budget item",
    description="Saves a draft; sending it for decision is the submit step. Always filed under the caller's own department. The Idempotency-Key header is required: the same request sent again with the same key answers the first one, and the same key with other content is 409. Requires stores.budget_request.write.",
    responses=ERRORS,
)
async def create_budget_request(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    payload: BudgetRequestCreate,
    idempotency_key: RequiredIdempotencyKey,
    organisation: BudgetPageOrganisation = None,
) -> Any:
    ctx, request = await budget.create_request(
        session,
        current_user,
        payload,
        idempotency_key,
        page_organisation=organisation,
    )
    return await _budget_saved(session, ctx, request)


@router.get(
    "/budget-requests/{request_id}",
    operation_id="storesGetBudgetRequest",
    response_model=BudgetRequestPublic,
    summary="Get a budget request",
    description="Visible to the person who asks and to those in scope; anyone else, and anyone for another person's draft, gets 404.",
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def get_budget_request(
    *, session: SessionDep, ctx: BudgetContext, request_id: uuid.UUID
) -> Any:
    return await _budget_public(
        session, ctx, await budget.get_request(session, ctx, request_id)
    )


@router.patch(
    "/budget-requests/{request_id}",
    operation_id="storesUpdateBudgetRequest",
    response_model=BudgetRequestPublic,
    summary="Change a draft budget request",
    description="Replaces the content. Only the person who asks, and only while it is a draft. The body names the revision and round the caller was looking at: a draft that changed since answers 409.",
    responses=ERRORS,
)
async def update_budget_request(
    *,
    session: SessionDep,
    ctx: BudgetContext,
    request_id: uuid.UUID,
    payload: BudgetRequestUpdate,
) -> Any:
    return await _budget_saved(
        session,
        ctx,
        await budget.update_request(session, ctx, request_id, payload),
    )


@router.post(
    "/budget-requests/{request_id}/submit",
    operation_id="storesSubmitBudgetRequest",
    response_model=BudgetRequestPublic,
    summary="Submit a draft budget request",
    description="Requires stores.budget_request.submit. The body names the revision and round the caller was looking at: a draft that changed since answers 409. Starts a round: steps the person who asks holds are recorded as not needed. When they hold the last step, the organisation's deputy signs it; without a deputy this answers 409.",
    responses=ERRORS,
)
async def submit_budget_request(
    *,
    session: SessionDep,
    ctx: BudgetContext,
    request_id: uuid.UUID,
    payload: BudgetSubmit,
) -> Any:
    return await _budget_saved(
        session, ctx, await budget.submit_request(session, ctx, request_id, payload)
    )


@router.post(
    "/budget-requests/{request_id}/cancel",
    operation_id="storesCancelBudgetRequest",
    response_model=BudgetRequestPublic,
    summary="Cancel a budget request before its first yes",
    description="Only the person who asks, until someone has approved it in this round. The body names the revision and round the caller was looking at: a request that changed since answers 409.",
    responses=ERRORS,
)
async def cancel_budget_request(
    *,
    session: SessionDep,
    ctx: BudgetContext,
    request_id: uuid.UUID,
    payload: BudgetCancel,
) -> Any:
    return await _budget_saved(
        session, ctx, await budget.cancel_request(session, ctx, request_id, payload)
    )


@router.post(
    "/budget-requests/{request_id}/approve",
    operation_id="storesApproveBudgetRequest",
    response_model=BudgetRequestPublic,
    summary="Approve a budget request at the step it waits at",
    description="Needs the key of that step (department manager and director: for the request's department; general manager: for the whole organisation), or the named deputy when the person asking holds the last step. The body names the step and round the caller was looking at: a request that has moved on answers 409. Nobody decides about their own request or twice in one round; when nobody else is left to sign (one person holds two steps, or the accounts office is one person who asks), the organisation gives the role to one more person, and the request goes on.",
    responses=ERRORS,
)
async def approve_budget_request(
    *,
    session: SessionDep,
    ctx: BudgetContext,
    request_id: uuid.UUID,
    payload: BudgetApprove,
) -> Any:
    return await _budget_saved(
        session,
        ctx,
        await budget.approve_request(
            session, ctx, request_id, payload.step, payload.round, payload.note
        ),
    )


@router.post(
    "/budget-requests/{request_id}/reject",
    operation_id="storesRejectBudgetRequest",
    response_model=BudgetRequestPublic,
    summary="Reject a budget request (final)",
    description="Same authority and the same step and round in the body as approving; a reason is required.",
    responses=ERRORS,
)
async def reject_budget_request(
    *,
    session: SessionDep,
    ctx: BudgetContext,
    request_id: uuid.UUID,
    payload: BudgetNote,
) -> Any:
    return await _budget_saved(
        session,
        ctx,
        await budget.reject_request(
            session, ctx, request_id, payload.step, payload.round, payload.note
        ),
    )


@router.post(
    "/budget-requests/{request_id}/return",
    operation_id="storesReturnBudgetRequest",
    response_model=BudgetRequestPublic,
    summary="Return a budget request for changes",
    description="Same authority and the same step and round in the body as approving; a reason is required. The request goes back to a draft and the steps begin again after the next submit. If nobody else can sign the step, the organisation gives the role to one more person, and the request goes on.",
    responses=ERRORS,
)
async def return_budget_request(
    *,
    session: SessionDep,
    ctx: BudgetContext,
    request_id: uuid.UUID,
    payload: BudgetNote,
) -> Any:
    return await _budget_saved(
        session,
        ctx,
        await budget.return_request(
            session, ctx, request_id, payload.step, payload.round, payload.note
        ),
    )


@router.post(
    "/budget-requests/{request_id}/receive",
    operation_id="storesReceiveBudgetRequest",
    response_model=BudgetRequestPublic,
    summary="Take over an approved budget request (accounts office)",
    description="Needs stores.budget_request.receive for the whole organisation. An optional note or the accounts office's own reference, up to 100 characters. Nobody receives their own request: when the only holder asked for it, the organisation gives the role to one more person, and the request goes on.",
    responses=ERRORS,
)
async def receive_budget_request(
    *,
    session: SessionDep,
    ctx: BudgetContext,
    request_id: uuid.UUID,
    payload: BudgetReceive,
) -> Any:
    return await _budget_saved(
        session,
        ctx,
        await budget.receive_request(session, ctx, request_id, payload.note),
    )


@router.get(
    "/budget-deputy",
    operation_id="storesGetBudgetDeputy",
    response_model=BudgetDeputyPublic,
    summary="The organisation's budget deputy",
    description="Who signs the last budget step when its holder is the one asking, whether that person can still sign, and how many requests wait for them or for a person to be named. Requires stores.budget_deputy.manage for the whole organisation.",
    responses=AUTHENTICATED,
)
async def get_budget_deputy(*, session: SessionDep, ctx: BudgetContext) -> Any:
    return await budget.get_deputy(session, ctx)


@router.get(
    "/budget-deputy/people",
    operation_id="storesListPossibleBudgetDeputies",
    response_model=list[BudgetDeputyPerson],
    summary="Who can be named as budget deputy",
    description="Active employees of the organisation who hold a role that opens budget requests, without the caller: nobody names themselves. Name and department only. Requires stores.budget_deputy.manage for the whole organisation.",
    responses=AUTHENTICATED,
)
async def list_possible_budget_deputies(
    *, session: SessionDep, ctx: BudgetContext
) -> Any:
    return await budget.list_possible_deputies(session, ctx)


@router.put(
    "/budget-deputy",
    operation_id="storesSetBudgetDeputy",
    response_model=BudgetDeputyPublic,
    summary="Name the organisation's budget deputy",
    description="The deputy must be an active employee of the organisation. A request keeps the deputy it reached the last step with while that person can still sign; when none can, it waits for the next person named. A deputy named by the person who asks does not count for that person's own requests.",
    responses={**ERRORS, **DEPUTY_REFUSED},
)
async def set_budget_deputy(
    *, session: SessionDep, ctx: BudgetContext, payload: BudgetDeputySet
) -> Any:
    deputy = await budget.set_deputy(session, ctx, payload)
    await session.commit()
    return deputy
