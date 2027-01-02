"""Signed-in, department-scoped purchase orders."""

from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response

from src import idempotency
from src.audit import service as audit
from src.auth import step_up
from src.dependencies import SessionDep, TokenDep
from src.feature_flags.dependencies import require_flag
from src.feature_flags.releases import PURCHASE_ORDERS
from src.idempotency import RequiredIdempotencyKey
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, CONFLICT, NOT_FOUND
from src.organisations.dependencies import OrgContext
from src.pagination import PaginationDep

from . import dependencies as deps
from . import purchase_schemas as s
from . import purchases as service
from . import transitions
from .exceptions import StoresPermissionError, StoresStateError
from .models import BudgetCurrency, PurchaseStatus
from .models import PurchaseAction as Action

router = APIRouter(
    prefix="/org/purchase-orders",
    dependencies=[Depends(require_flag(PURCHASE_ORDERS.key))],
    responses={**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND, **CONFLICT},
)


@router.get(
    "/settings",
    response_model=s.PurchaseSettings | None,
    status_code=200,
    summary="Read department approval levels",
    description="Null until configured for this currency.",
    operation_id="storesGetPurchaseSettings",
)
async def get_settings(
    *, session: SessionDep, org: deps.PurchaseManager, currency: BudgetCurrency
) -> Any:
    return await service.settings(session, await service.desk(session, org), currency)


@router.get(
    "/signers",
    response_model=list[s.PurchasePerson],
    status_code=200,
    summary="List eligible department signers",
    description="Live grants in this department, before exclusions for a particular order.",
    operation_id="storesListPurchaseSigners",
)
async def signers(*, session: SessionDep, org: deps.PurchaseManager) -> Any:
    return await service.people(session, await service.desk(session, org))


@router.put(
    "/settings",
    response_model=s.PurchaseSettings,
    status_code=200,
    summary="Replace approval levels",
    description="Supply the current version or zero for the first set. Requires fresh two-step verification.",
    operation_id="storesSetPurchaseSettings",
)
async def put_settings(
    *,
    session: SessionDep,
    org: deps.PurchaseManager,
    body: s.PurchaseSettings,
    token: TokenDep,
) -> Any:
    here = await service.desk(session, org, writing=True)
    if service.CONFIGURE not in here.keys:
        raise StoresPermissionError()
    await step_up.require_step_up(
        session, org.user, token, app_key=None, include_ops=True
    )
    audit.set_actor(session, here.actor)
    policy = await service.configure(session, here, body)
    await session.commit()
    return policy


@router.get(
    "",
    response_model=s.PurchasePage,
    status_code=200,
    summary="List department purchase orders",
    description="Newest first. Waiting for me includes backups and excludes earlier signers.",
    operation_id="storesListPurchaseOrders",
)
async def list_orders(
    *,
    session: SessionDep,
    org: deps.PurchaseReader,
    paging: PaginationDep,
    status: PurchaseStatus | None = None,
    waiting_for_me: bool = False,
    mine: bool = False,
    asset_id: Annotated[str | None, Query(min_length=1, max_length=200)] = None,
    budget_year: Annotated[int | None, Query(ge=2000, le=2200)] = None,
    requisition_id: UUID | None = None,
) -> Any:
    return await service.orders(
        session,
        await service.desk(session, org),
        paging,
        status,
        waiting_for_me,
        mine,
        asset_id,
        budget_year,
        requisition_id,
    )


@router.get(
    "/{order_id}",
    response_model=s.PurchaseDetail,
    status_code=200,
    summary="Read a purchase order",
    description="Includes frozen rounds, eligible signers and actions available to this person.",
    operation_id="storesGetPurchaseOrder",
)
async def get_order(
    *, session: SessionDep, org: deps.PurchaseReader, order_id: UUID
) -> Any:
    here = await service.desk(session, org)
    return await service.detail(
        session, here, await service.load(session, here, order_id)
    )


@router.get(
    "/{order_id}/print",
    response_model=s.PurchasePrint,
    status_code=200,
    summary="Print an approved order",
    description="Supplier copy for manual dispatch, available only after final approval.",
    operation_id="storesPrintPurchaseOrder",
)
async def print_order(
    *, session: SessionDep, org: deps.PurchaseReader, order_id: UUID
) -> Any:
    here = await service.desk(session, org)
    order = await service.load(session, here, order_id)
    if order.status != PurchaseStatus.APPROVED:
        raise StoresStateError("Approval is incomplete")
    detail = await service.detail(session, here, order)
    last = detail.rounds[-1]
    return s.PurchasePrint.model_validate(
        {
            **last.content.model_dump(),
            "organisation_id": here.org,
            "department_id": here.department,
            "number": order.number,
            "issue_year": order.issue_year,
            "approved_at": last.decisions[-1].decided_at,
        }
    )


async def _write(
    session: SessionDep,
    org: OrgContext,
    response: Response,
    key: str,
    body: s.PurchaseDraft | s.PurchaseSeen,
    *,
    order_id: UUID | None = None,
    action: Action | None = None,
    token: str | None = None,
) -> s.PurchaseDetail:
    here = await service.desk(session, org, writing=True)
    audit.set_actor(session, here.actor)
    order = (
        await service.load(session, here, order_id, writing=True) if order_id else None
    )
    required = {
        None: {service.WRITE},
        Action.SUBMIT: {service.SUBMIT},
        Action.WITHDRAW: {service.WITHDRAW},
        Action.RETURN: {service.DECIDE, service.RECOVER},
        Action.REJECT: {service.DECIDE},
        Action.APPROVE: {service.DECIDE},
    }
    if not here.keys.intersection(required[action]):
        raise StoresPermissionError()

    async def change() -> idempotency.HandlerResult:
        if (
            order is not None
            and isinstance(body, (s.PurchaseEdit, s.PurchaseSeen))
            and body.version != order.version
        ):
            raise StoresStateError("Reload the order before acting")
        if isinstance(body, s.PurchaseDraft):
            saved = await service.save_draft(session, here, body, order)
            return 200, {"id": str(saved.id)}
        assert order is not None
        assert action is not None
        if action == Action.SUBMIT:
            await service.submit(session, here, order)
        elif action == Action.WITHDRAW:
            if here.actor != order.preparer_id:
                raise StoresPermissionError()
            transitions.move_purchase(order, action)
        else:
            assert isinstance(body, s.PurchaseVote)
            assert token
            await step_up.require_step_up(
                session, org.user, token, app_key=None, include_ops=True
            )
            await service.decide(session, here, order, action, body)
        return 200, {"id": str(order.id)}

    result = await idempotency.run_idempotent(
        session,
        scope=f"purchase:{here.actor}",
        organisation_id=here.org,
        key=key,
        request_body={
            "order": str(order_id),
            "action": action,
            "body": body.model_dump(mode="json"),
        },
        handler=change,
    )
    if result.replayed:
        response.headers["Idempotency-Replayed"] = "true"
    await session.flush()
    current = await service.load(session, here, UUID(result.body["id"]))
    answer = await service.detail(session, here, current)
    await session.commit()
    return answer


@router.post(
    "",
    response_model=s.PurchaseDetail,
    status_code=200,
    summary="Draft a purchase order",
    description="Use an approved single-line requisition and the full quoted price.",
    operation_id="storesCreatePurchaseOrder",
)
async def draft(
    *,
    session: SessionDep,
    org: deps.PurchaseWriter,
    response: Response,
    key: RequiredIdempotencyKey,
    body: s.PurchaseDraft,
) -> Any:
    return await _write(session, org, response, key, body)


@router.put(
    "/{order_id}",
    response_model=s.PurchaseDetail,
    status_code=200,
    summary="Replace draft terms",
    description="The preparer can edit a new or returned draft.",
    operation_id="storesUpdatePurchaseOrder",
)
async def edit(
    *,
    session: SessionDep,
    org: deps.PurchaseWriter,
    response: Response,
    key: RequiredIdempotencyKey,
    order_id: UUID,
    body: s.PurchaseEdit,
) -> Any:
    return await _write(session, org, response, key, body, order_id=order_id)


@router.post(
    "/{order_id}/submit",
    response_model=s.PurchaseDetail,
    status_code=200,
    summary="Submit a purchase order",
    description="Freeze the draft and all approval levels in a new round.",
    operation_id="storesSubmitPurchaseOrder",
)
async def submit_order(
    *,
    session: SessionDep,
    org: deps.PurchaseSender,
    response: Response,
    key: RequiredIdempotencyKey,
    order_id: UUID,
    body: s.PurchaseSeen,
) -> Any:
    return await _write(
        session, org, response, key, body, order_id=order_id, action=Action.SUBMIT
    )


@router.post(
    "/{order_id}/approve",
    response_model=s.PurchaseDetail,
    status_code=200,
    summary="Approve a purchase order",
    description="Approve the displayed step and issue the number on the last approval.",
    operation_id="storesApprovePurchaseOrder",
)
async def approve_order(
    *,
    session: SessionDep,
    org: deps.PurchaseSigner,
    response: Response,
    key: RequiredIdempotencyKey,
    order_id: UUID,
    body: s.PurchaseVote,
    token: TokenDep,
) -> Any:
    return await _write(
        session,
        org,
        response,
        key,
        body,
        order_id=order_id,
        action=Action.APPROVE,
        token=token,
    )


@router.post(
    "/{order_id}/return",
    response_model=s.PurchaseDetail,
    status_code=200,
    summary="Return a purchase order",
    description="Send the order back for changes with a reason.",
    operation_id="storesReturnPurchaseOrder",
)
async def return_order(
    *,
    session: SessionDep,
    org: deps.PurchaseReturner,
    response: Response,
    key: RequiredIdempotencyKey,
    order_id: UUID,
    body: s.PurchaseReason,
    token: TokenDep,
) -> Any:
    return await _write(
        session,
        org,
        response,
        key,
        body,
        order_id=order_id,
        action=Action.RETURN,
        token=token,
    )


@router.post(
    "/{order_id}/reject",
    response_model=s.PurchaseDetail,
    status_code=200,
    summary="Reject a purchase order",
    description="End the order with a reason.",
    operation_id="storesRejectPurchaseOrder",
)
async def reject_order(
    *,
    session: SessionDep,
    org: deps.PurchaseSigner,
    response: Response,
    key: RequiredIdempotencyKey,
    order_id: UUID,
    body: s.PurchaseReason,
    token: TokenDep,
) -> Any:
    return await _write(
        session,
        org,
        response,
        key,
        body,
        order_id=order_id,
        action=Action.REJECT,
        token=token,
    )


@router.post(
    "/{order_id}/withdraw",
    response_model=s.PurchaseDetail,
    status_code=200,
    summary="Withdraw a purchase order",
    description="The preparer can withdraw a draft or pending order.",
    operation_id="storesWithdrawPurchaseOrder",
)
async def withdraw_order(
    *,
    session: SessionDep,
    org: deps.PurchaseWithdrawer,
    response: Response,
    key: RequiredIdempotencyKey,
    order_id: UUID,
    body: s.PurchaseSeen,
) -> Any:
    return await _write(
        session, org, response, key, body, order_id=order_id, action=Action.WITHDRAW
    )
