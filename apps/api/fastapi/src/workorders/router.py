"""Work order routes in the organisation zone (ADR-0025, ADR-0067)."""

from collections.abc import Awaitable, Callable, Iterable
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Query, Response, status

from src import idempotency
from src.auth import shown_names
from src.dependencies import SessionDep
from src.exceptions import AuthorizationError
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, CONFLICT, NOT_FOUND
from src.organisations import dependencies as org_dependencies
from src.organisations import grants
from src.organisations.dependencies import OrgContext
from src.pagination import PaginatedResponse, PaginationDep

from . import dependencies as deps
from . import history, schedules, schemas, service
from .models import (
    WorkOrder,
    WorkOrderAsset,
    WorkOrderCheck,
    WorkOrderEvent,
    WorkOrderLine,
    WorkOrderPriority,
    WorkOrderSchedule,
    WorkOrderStatus,
    WorkOrderStep,
    WorkOrderTemplate,
)

router = APIRouter(prefix="/workorders", tags=["workorders"])
READ_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND}
WRITE_ERRORS = {**READ_ERRORS, **CONFLICT}


type Names = dict[UUID, str | None]


async def _names(session: SessionDep, ids: Iterable[UUID | None]) -> Names:
    return await shown_names.names_of(session, {i for i in ids if i is not None})


def _people(order: WorkOrder) -> tuple[UUID | None, ...]:
    return (order.requested_by, order.assigned_to, order.completed_by, order.closed_by)


def _name(names: Names, user_id: UUID | None) -> str | None:
    return None if user_id is None else names.get(user_id)


def _order(order: WorkOrder, names: Names) -> schemas.WorkOrderPublic:
    view = schemas.WorkOrderPublic.model_validate(order, from_attributes=True)
    view.requested_by_name = _name(names, order.requested_by)
    view.assigned_to_name = _name(names, order.assigned_to)
    view.completed_by_name = _name(names, order.completed_by)
    view.closed_by_name = _name(names, order.closed_by)
    return view


def _check(check: WorkOrderCheck, names: Names) -> schemas.WorkOrderCheckPublic:
    view = schemas.WorkOrderCheckPublic.model_validate(check, from_attributes=True)
    view.done_by_name = _name(names, check.done_by)
    return view


def _line(line: WorkOrderLine, names: Names) -> schemas.WorkOrderLinePublic:
    view = schemas.WorkOrderLinePublic.model_validate(line, from_attributes=True)
    view.author_name = _name(names, line.author_id)
    view.hidden_by_name = _name(names, line.hidden_by)
    view.from_source = line.source_file_id is not None
    if line.hidden_at is not None:
        view.text = view.part = None
        view.minutes = view.quantity = None
        view.file_id = None
    return view


def _event(
    event: WorkOrderEvent, lines: dict[str, WorkOrderLine], names: Names
) -> schemas.WorkOrderEventPublic:
    reason = event.reason
    if event.line_id is not None:
        line = lines.get(event.line_id)
        reason = line.text if line is not None and line.hidden_at is None else None
    return schemas.WorkOrderEventPublic(
        at=event.at,
        recorded_at=event.created_at,
        occurred_at=event.occurred_at,
        by=event.by,
        by_name=_name(names, event.by),
        what=WorkOrderStep(event.what),
        reason=reason,
    )


async def _detail(session: SessionDep, order: WorkOrder) -> schemas.WorkOrderDetail:
    checks, lines, events = await service.details(session, order)
    names = await _names(
        session,
        (
            *_people(order),
            *(c.done_by for c in checks),
            *(line.author_id for line in lines),
            *(line.hidden_by for line in lines),
            *(event.by for event in events),
        ),
    )
    return schemas.WorkOrderDetail(
        **_order(order, names).model_dump(),
        opening=history.opening(events),
        checks=[_check(c, names) for c in checks],
        lines=[_line(line, names) for line in lines],
        history=[_event(e, {line.id: line for line in lines}, names) for e in events],
    )


async def _may_name(
    session: SessionDep, org: OrgContext, template_id: str | None, asset_id: str | None
) -> None:
    """Naming a template or an asset shows part of it, so it needs its read key."""
    if not template_id and not asset_id:
        return
    keys = await grants.effective_keys(session, membership=org.membership)
    if (template_id and "workorders.templates.read" not in keys) or (
        asset_id and "workorders.assets.read" not in keys
    ):
        raise AuthorizationError()


async def _saved(session: SessionDep, order: WorkOrder) -> schemas.WorkOrderDetail:
    view = await _detail(session, order)
    await session.commit()
    return view


async def _once(
    session: SessionDep,
    response: Response,
    org: OrgContext,
    key: str,
    order_id: str,
    body: schemas.WorkOrderInput,
    action: str,
    work: Callable[[], Awaitable[WorkOrder]],
) -> schemas.WorkOrderDetail:
    """Do ``work`` once per person, order and key, then answer the order as it is now.

    Only the order id is kept for a replay, so a line that is hidden later does not
    live on in a stored answer. The replay is answered before the version is looked at.
    """
    await service.by_id(session, WorkOrder, org.organisation_id, order_id)

    async def handler() -> idempotency.HandlerResult:
        return status.HTTP_200_OK, {"order_id": (await work()).id}

    result = await idempotency.run_idempotent(
        session,
        scope=f"workorders:{org.user.id}:{order_id}",
        organisation_id=org.organisation_id,
        key=key,
        request_body={"action": action, **body.model_dump(mode="json")},
        handler=handler,
    )
    if result.replayed:
        response.headers["Idempotency-Replayed"] = "true"
    order = await service.by_id(session, WorkOrder, org.organisation_id, order_id)
    return await _saved(session, order)


@router.get(
    "/org/me",
    response_model=schemas.WorkOrderMe,
    status_code=status.HTTP_200_OK,
    summary="What the signed-in person may do here",
    description="The account id and the work order keys held now. Needs at least one key.",
    operation_id="workordersGetMe",
    responses=READ_ERRORS,
)
async def me(*, session: SessionDep, org: deps.Holder) -> Any:
    keys = await grants.effective_keys(session, membership=org.membership)
    return schemas.WorkOrderMe(
        user_id=org.user.id,
        can=sorted(key for key in keys if key.startswith("workorders.")),
    )


@router.get(
    "/org/orders/summary",
    response_model=schemas.WorkOrderSummary,
    status_code=status.HTTP_200_OK,
    summary="Count the work orders",
    description=(
        "By status, late, without anybody, waiting to be checked, and the age of what "
        "is outstanding."
    ),
    operation_id="workordersGetSummary",
    responses=READ_ERRORS,
)
async def summary(*, session: SessionDep, org: deps.OrderReader) -> Any:
    return await service.summary(session, org.organisation_id)


@router.get(
    "/org/orders",
    response_model=PaginatedResponse[schemas.WorkOrderPublic],
    status_code=status.HTTP_200_OK,
    summary="List work orders",
    operation_id="workordersListOrders",
    description=(
        "Filter by status (repeat it for several), own assignments, own reports, "
        "lateness, priority, nobody assigned, asset, place, team, source, number or "
        "search text. `sort`: `created` (newest first), `due` (late first, no due "
        "time last) or `priority`. Work that is over comes last in the last two."
    ),
    responses=READ_ERRORS,
)
async def list_orders(
    *,
    session: SessionDep,
    org: deps.OrderReader,
    pagination: PaginationDep,
    status_filter: Annotated[
        list[WorkOrderStatus] | None, Query(alias="status", max_length=7)
    ] = None,
    mine: bool = False,
    reported_by_me: bool = False,
    late: bool = False,
    unassigned: bool = False,
    priority: Annotated[list[WorkOrderPriority] | None, Query(max_length=4)] = None,
    sort: schemas.WorkOrderSort = schemas.WorkOrderSort.CREATED,
    asset_id: Annotated[schemas.SearchText | None, Query(max_length=100)] = None,
    number: Annotated[schemas.SearchText | None, Query(max_length=30)] = None,
    team: Annotated[schemas.SearchText | None, Query(max_length=100)] = None,
    source_kind: Annotated[schemas.SearchText | None, Query(max_length=60)] = None,
    source_id: Annotated[schemas.SearchText | None, Query(max_length=100)] = None,
    place: Annotated[schemas.SearchText | None, Query(max_length=200)] = None,
    place_kind: Annotated[schemas.SearchText | None, Query(max_length=60)] = None,
    place_id: Annotated[schemas.SearchText | None, Query(max_length=100)] = None,
    q: Annotated[schemas.SearchText | None, Query(max_length=200)] = None,
) -> Any:
    rows, count = await service.list_orders(
        session,
        org.organisation_id,
        pagination,
        status=status_filter or (),
        assignee=org.user.id if mine else None,
        reporter=org.user.id if reported_by_me else None,
        late=late,
        exact={
            "asset_id": asset_id,
            "number": number,
            "team": team,
            "source_kind": source_kind,
            "source_id": source_id,
            "place_kind": place_kind,
            "place_id": place_id,
        },
        place=place,
        q=q,
        priorities=priority or (),
        unassigned=unassigned,
        sort=sort,
    )
    names = await _names(session, (i for row in rows for i in _people(row)))
    return PaginatedResponse(
        data=[_order(row, names) for row in rows],
        count=count,
        page=pagination.page,
        size=pagination.size,
    )


@router.post(
    "/org/orders",
    response_model=schemas.WorkOrderDetail,
    status_code=status.HTTP_201_CREATED,
    summary="Report a maintenance need",
    description="Open a numbered order. A template copies its checklist.",
    operation_id="workordersCreateOrder",
    responses=WRITE_ERRORS,
)
async def report(
    *,
    session: SessionDep,
    response: Response,
    org: deps.Reporter,
    key: idempotency.RequiredIdempotencyKey,
    body: schemas.WorkOrderCreate,
) -> Any:
    await _may_name(session, org, body.template_id, body.asset_id)

    async def handler() -> idempotency.HandlerResult:
        order = await service.report(session, org.organisation_id, org.user.id, body)
        view = await _detail(session, order)
        return status.HTTP_201_CREATED, view.model_dump(mode="json")

    # The stored answer is replayed as it was: a reporter may not read what others
    # added to the order since.
    result = await idempotency.run_idempotent(
        session,
        scope=f"workorders:{org.user.id}:new",
        organisation_id=org.organisation_id,
        key=key,
        request_body=body.model_dump(mode="json"),
        handler=handler,
    )
    await session.commit()
    if result.replayed:
        response.headers["Idempotency-Replayed"] = "true"
    return result.body


@router.get(
    "/org/orders/{order_id}",
    response_model=schemas.WorkOrderDetail,
    status_code=status.HTTP_200_OK,
    summary="Read a work order",
    description="Includes its current version, checklist and work history.",
    operation_id="workordersGetOrder",
    responses=READ_ERRORS,
)
async def get_order(
    *, session: SessionDep, org: deps.OrderReader, order_id: str
) -> Any:
    return await _detail(
        session, await service.by_id(session, WorkOrder, org.organisation_id, order_id)
    )


@router.patch(
    "/org/orders/{order_id}",
    response_model=schemas.WorkOrderDetail,
    status_code=status.HTTP_200_OK,
    summary="Assign a work order",
    description=(
        "Give open work to one active member or a team, or change who has it "
        "until it is done. Work in progress or on hold keeps its status."
    ),
    operation_id="workordersAssignOrder",
    responses=WRITE_ERRORS,
)
async def assign(
    *,
    session: SessionDep,
    org: deps.Assigner,
    order_id: str,
    body: schemas.WorkOrderAssignment,
) -> Any:
    order = await service.assign(
        session, org.organisation_id, order_id, org.user.id, body
    )
    return await _saved(session, order)


@router.patch(
    "/org/orders/{order_id}/details",
    response_model=schemas.WorkOrderDetail,
    status_code=status.HTTP_200_OK,
    summary="Correct an order or add checks to it",
    description=(
        "A field left out stays as it is. A null `due_at` or `asset_id` clears it. "
        "Checks, or those of a template, are added until the work is done."
    ),
    operation_id="workordersEditOrder",
    responses=WRITE_ERRORS,
)
async def edit_order(
    *,
    session: SessionDep,
    org: deps.Editor,
    order_id: str,
    body: schemas.WorkOrderEdit,
) -> Any:
    await _may_name(session, org, body.template_id, body.asset_id)
    order = await service.edit(
        session, org.organisation_id, order_id, org.user.id, body
    )
    return await _saved(session, order)


@router.get(
    "/org/assignees",
    response_model=PaginatedResponse[schemas.WorkOrderAssigneePublic],
    status_code=status.HTTP_200_OK,
    summary="List people an order can be assigned to",
    description="Active members of the organisation: account id and name only.",
    operation_id="workordersListAssignees",
    responses=READ_ERRORS,
)
async def list_assignees(
    *, session: SessionDep, org: deps.Assigner, pagination: PaginationDep
) -> Any:
    people, count = await service.assignees(session, org.organisation_id, pagination)
    return PaginatedResponse(
        data=[
            schemas.WorkOrderAssigneePublic(user_id=user_id, name=name)
            for user_id, name in people
        ],
        count=count,
        page=pagination.page,
        size=pagination.size,
    )


@router.post(
    "/org/orders/{order_id}/take",
    response_model=schemas.WorkOrderDetail,
    status_code=status.HTTP_200_OK,
    summary="Take an open order yourself",
    description=(
        "Change the status from `open` to `assigned`, with the caller as the person who "
        "has it. Any other status is a 409: giving work over needs the assign key."
    ),
    operation_id="workordersTakeOrder",
    responses=WRITE_ERRORS,
)
async def take(
    *,
    session: SessionDep,
    response: Response,
    org: deps.Starter,
    key: idempotency.RequiredIdempotencyKey,
    order_id: str,
    body: schemas.WorkOrderVersion,
) -> Any:
    async def work() -> WorkOrder:
        return await service.take(
            session, org.organisation_id, order_id, org.user.id, body
        )

    return await _once(session, response, org, key, order_id, body, "take", work)


@router.post(
    "/org/orders/{order_id}/start",
    response_model=schemas.WorkOrderDetail,
    status_code=status.HTTP_200_OK,
    summary="Start or resume assigned work",
    description="Change the status to `in_progress` at the supplied order version.",
    operation_id="workordersStartOrder",
    responses=WRITE_ERRORS,
)
async def start(
    *,
    session: SessionDep,
    response: Response,
    org: deps.Starter,
    key: idempotency.RequiredIdempotencyKey,
    order_id: str,
    body: schemas.WorkOrderMove,
) -> Any:
    async def work() -> WorkOrder:
        return await service.start(
            session, org.organisation_id, order_id, org.user.id, body
        )

    return await _once(session, response, org, key, order_id, body, "start", work)


@router.post(
    "/org/orders/{order_id}/pause",
    response_model=schemas.WorkOrderDetail,
    status_code=status.HTTP_200_OK,
    summary="Put work in progress on hold",
    description="Change the status to `waiting`, with the reason and the day it may go on.",
    operation_id="workordersPauseOrder",
    responses=WRITE_ERRORS,
)
async def pause(
    *,
    session: SessionDep,
    response: Response,
    org: deps.Pauser,
    key: idempotency.RequiredIdempotencyKey,
    order_id: str,
    body: schemas.WorkOrderPause,
) -> Any:
    async def work() -> WorkOrder:
        return await service.pause(
            session, org.organisation_id, order_id, org.user.id, body
        )

    return await _once(session, response, org, key, order_id, body, "pause", work)


@router.post(
    "/org/orders/{order_id}/complete",
    response_model=schemas.WorkOrderDetail,
    status_code=status.HTTP_200_OK,
    summary="Mark work done after all required checks",
    description="Change the status to `done` at the supplied order version.",
    operation_id="workordersCompleteOrder",
    responses=WRITE_ERRORS,
)
async def complete(
    *,
    session: SessionDep,
    response: Response,
    org: deps.Finisher,
    key: idempotency.RequiredIdempotencyKey,
    order_id: str,
    body: schemas.WorkOrderMove,
) -> Any:
    async def work() -> WorkOrder:
        return await service.change_status(
            session,
            org.organisation_id,
            order_id,
            body.version,
            WorkOrderStatus.DONE,
            actor_id=org.user.id,
            occurred_at=body.occurred_at,
        )

    return await _once(session, response, org, key, order_id, body, "complete", work)


@router.post(
    "/org/orders/{order_id}/close",
    response_model=schemas.WorkOrderDetail,
    status_code=status.HTTP_200_OK,
    summary="Lock a completed order",
    description=(
        "Confirm done work and lock the order. The person who completed it is refused "
        "(403 with `code` `completed_by_you`)."
    ),
    operation_id="workordersCloseOrder",
    responses=WRITE_ERRORS
    | {
        403: {
            "model": schemas.WorkOrderCloseRefusal,
            "description": "Permission missing, or the caller completed this work",
        }
    },
)
async def close(
    *,
    session: SessionDep,
    response: Response,
    org: deps.Closer,
    key: idempotency.RequiredIdempotencyKey,
    order_id: str,
    body: schemas.WorkOrderVersion,
) -> Any:
    async def work() -> WorkOrder:
        return await service.change_status(
            session,
            org.organisation_id,
            order_id,
            body.version,
            WorkOrderStatus.CLOSED,
            actor_id=org.user.id,
        )

    return await _once(session, response, org, key, order_id, body, "close", work)


@router.post(
    "/org/orders/{order_id}/resume",
    response_model=schemas.WorkOrderDetail,
    status_code=status.HTTP_200_OK,
    summary="Send done work back",
    description="Done work that is not right goes back to `in_progress`. The reason joins the lines.",
    operation_id="workordersSendBackOrder",
    responses=WRITE_ERRORS,
)
async def send_back(
    *,
    session: SessionDep,
    response: Response,
    org: deps.Closer,
    key: idempotency.RequiredIdempotencyKey,
    order_id: str,
    body: schemas.WorkOrderReason,
) -> Any:
    async def work() -> WorkOrder:
        return await service.send_back(
            session, org.organisation_id, order_id, org.user.id, body
        )

    return await _once(session, response, org, key, order_id, body, "send-back", work)


@router.post(
    "/org/orders/{order_id}/reopen",
    response_model=schemas.WorkOrderDetail,
    status_code=status.HTTP_200_OK,
    summary="Return closed work to the board without an assignment",
    description="Change the status to `open`. The assignment and the checklist ticks are cleared.",
    operation_id="workordersReopenOrder",
    responses=WRITE_ERRORS,
)
async def reopen(
    *,
    session: SessionDep,
    response: Response,
    org: deps.Reopener,
    key: idempotency.RequiredIdempotencyKey,
    order_id: str,
    body: schemas.WorkOrderVersion,
) -> Any:
    async def work() -> WorkOrder:
        return await service.change_status(
            session,
            org.organisation_id,
            order_id,
            body.version,
            WorkOrderStatus.OPEN,
            actor_id=org.user.id,
        )

    return await _once(session, response, org, key, order_id, body, "reopen", work)


@router.post(
    "/org/orders/{order_id}/cancel",
    response_model=schemas.WorkOrderDetail,
    status_code=status.HTTP_200_OK,
    summary="Cancel outstanding work",
    description="Change the status to `cancelled`. The module that asked for the order hears the reason.",
    operation_id="workordersCancelOrder",
    responses=WRITE_ERRORS,
)
async def cancel(
    *,
    session: SessionDep,
    response: Response,
    org: deps.Canceller,
    key: idempotency.RequiredIdempotencyKey,
    order_id: str,
    body: schemas.WorkOrderReason,
) -> Any:
    async def work() -> WorkOrder:
        return await service.change_status(
            session,
            org.organisation_id,
            order_id,
            body.version,
            WorkOrderStatus.CANCELLED,
            actor_id=org.user.id,
            reason=body.reason,
        )

    return await _once(session, response, org, key, order_id, body, "cancel", work)


@router.patch(
    "/org/orders/{order_id}/checks/{check_id}",
    response_model=schemas.WorkOrderDetail,
    status_code=status.HTTP_200_OK,
    summary="Tick or clear a checklist item",
    description=(
        "Before the work is done. Needs no version and does not raise it. Setting "
        "what is set already changes nothing. With `opening` a tick made before the "
        "order was opened again is refused with 409. A change older than the newest "
        "one is not kept: the item in the answer says how it stands."
    ),
    operation_id="workordersUpdateCheck",
    responses=WRITE_ERRORS,
)
async def tick(
    *,
    session: SessionDep,
    response: Response,
    org: deps.Checker,
    key: idempotency.RequiredIdempotencyKey,
    order_id: str,
    check_id: str,
    body: schemas.WorkOrderCheckUpdate,
) -> Any:
    async def work() -> WorkOrder:
        return await service.tick(
            session, org.organisation_id, order_id, check_id, org.user.id, body
        )

    return await _once(
        session, response, org, key, order_id, body, f"tick:{check_id}", work
    )


@router.post(
    "/org/orders/{order_id}/comments",
    response_model=schemas.WorkOrderDetail,
    status_code=status.HTTP_200_OK,
    summary="Append a comment",
    description="Append to the order history. Needs no version and does not raise it.",
    operation_id="workordersCreateComment",
    responses=WRITE_ERRORS,
)
async def add_comment(
    *,
    session: SessionDep,
    response: Response,
    org: deps.Commenter,
    key: idempotency.RequiredIdempotencyKey,
    order_id: str,
    body: schemas.WorkOrderCommentCreate,
) -> Any:
    async def work() -> WorkOrder:
        return await service.append_line(
            session, org.organisation_id, order_id, org.user.id, body
        )

    return await _once(session, response, org, key, order_id, body, "comment", work)


@router.post(
    "/org/orders/{order_id}/lines",
    response_model=schemas.WorkOrderDetail,
    status_code=status.HTTP_200_OK,
    summary="Record time spent or a part used",
    description="Append to the order history. Needs no version and does not raise it.",
    operation_id="workordersCreateLine",
    responses=WRITE_ERRORS,
)
async def add_line(
    *,
    session: SessionDep,
    response: Response,
    org: deps.LineWriter,
    key: idempotency.RequiredIdempotencyKey,
    order_id: str,
    body: schemas.WorkOrderLineCreate,
) -> Any:
    async def work() -> WorkOrder:
        return await service.append_line(
            session, org.organisation_id, order_id, org.user.id, body
        )

    return await _once(session, response, org, key, order_id, body, "line", work)


@router.post(
    "/org/orders/{order_id}/lines/{line_id}/hide",
    response_model=schemas.WorkOrderDetail,
    status_code=status.HTTP_200_OK,
    summary="Hide a line and detach its photo",
    description=(
        "The line stays in place without its content, with who hid it and why. Works "
        "on a locked order too, and cannot be undone."
    ),
    operation_id="workordersHideLine",
    responses=WRITE_ERRORS,
)
async def hide_line(
    *,
    session: SessionDep,
    response: Response,
    org: deps.LineHider,
    key: idempotency.RequiredIdempotencyKey,
    order_id: str,
    line_id: str,
    body: schemas.WorkOrderLineHide,
) -> Any:
    async def work() -> WorkOrder:
        return await service.hide_line(
            session,
            org.organisation_id,
            order_id,
            line_id,
            org.user.id,
            body.reason,
        )

    return await _once(
        session, response, org, key, order_id, body, f"hide:{line_id}", work
    )


@router.post(
    "/org/orders/{order_id}/attachments",
    response_model=schemas.WorkOrderDetail,
    status_code=status.HTTP_200_OK,
    summary="Attach a completed workorder-photo upload",
    description="Append to the order history. Needs no version and does not raise it.",
    operation_id="workordersCreatePhoto",
    responses=WRITE_ERRORS,
)
async def add_photo(
    *,
    session: SessionDep,
    response: Response,
    org: deps.PhotoWriter,
    key: idempotency.RequiredIdempotencyKey,
    order_id: str,
    body: schemas.WorkOrderPhotoCreate,
) -> Any:
    async def work() -> WorkOrder:
        return await service.append_line(
            session, org.organisation_id, order_id, org.user.id, body
        )

    return await _once(session, response, org, key, order_id, body, "photo", work)


@router.get(
    "/org/assets",
    response_model=PaginatedResponse[schemas.WorkOrderAssetPublic],
    status_code=status.HTTP_200_OK,
    summary="List maintenance assets",
    description="Search by asset name, code or place. Includes retired assets.",
    operation_id="workordersListAssets",
    responses=READ_ERRORS,
)
async def list_assets(
    *,
    session: SessionDep,
    org: deps.AssetReader,
    pagination: PaginationDep,
    q: Annotated[schemas.SearchText | None, Query(max_length=200)] = None,
) -> Any:
    rows, count = await service.list_assets(session, org.organisation_id, pagination, q)
    return PaginatedResponse(
        data=[
            schemas.WorkOrderAssetPublic.model_validate(r, from_attributes=True)
            for r in rows
        ],
        count=count,
        page=pagination.page,
        size=pagination.size,
    )


async def _create_setup[T: (WorkOrderAsset, WorkOrderSchedule, WorkOrderTemplate)](
    session: SessionDep,
    response: Response,
    org: OrgContext,
    key: str | None,
    body: schemas.WorkOrderInput,
    model: type[T],
    work: Callable[[], Awaitable[T]],
) -> T:
    """Keep just the created id. A replay must not reveal someone else's edits."""
    if key is None:
        row = await work()
    else:

        async def handler() -> idempotency.HandlerResult:
            return status.HTTP_201_CREATED, {"id": (await work()).id}

        kind = model.__tablename__
        result = await idempotency.run_idempotent(
            session,
            scope=f"workorders:{org.user.id}:new-{kind}",
            organisation_id=org.organisation_id,
            key=key,
            request_body=body.model_dump(mode="json"),
            handler=handler,
        )
        row = await service.by_id(
            session, model, org.organisation_id, result.body["id"]
        )
        if result.replayed:
            if isinstance(row, (WorkOrderAsset, WorkOrderSchedule)) and row.version > 1:
                keys = await grants.effective_keys(session, membership=org.membership)
                if f"workorders.{kind}s.read" not in keys:
                    raise AuthorizationError()
            response.headers["Idempotency-Replayed"] = "true"
    await session.commit()
    return row


@router.post(
    "/org/assets",
    response_model=schemas.WorkOrderAssetPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Register an asset",
    description="The short code is unique within this organisation.",
    operation_id="workordersCreateAsset",
    responses=WRITE_ERRORS,
)
async def create_asset(
    *,
    session: SessionDep,
    org: deps.AssetCreator,
    body: schemas.WorkOrderAssetCreate,
    response: Response,
    key: idempotency.OptionalIdempotencyKey,
) -> Any:
    return await _create_setup(
        session,
        response,
        org,
        key,
        body,
        WorkOrderAsset,
        lambda: service.create_asset(session, org.organisation_id, body),
    )


@router.get(
    "/org/templates",
    response_model=PaginatedResponse[schemas.WorkOrderTemplatePublic],
    status_code=status.HTTP_200_OK,
    summary="List maintenance templates",
    description="Read templates and the checklist each one supplies.",
    operation_id="workordersListTemplates",
    responses=READ_ERRORS,
)
async def list_templates(
    *, session: SessionDep, org: deps.TemplateReader, pagination: PaginationDep
) -> Any:
    rows, count = await service.list_templates(session, org.organisation_id, pagination)
    return PaginatedResponse(
        data=[
            schemas.WorkOrderTemplatePublic.model_validate(r, from_attributes=True)
            for r in rows
        ],
        count=count,
        page=pagination.page,
        size=pagination.size,
    )


@router.post(
    "/org/templates",
    response_model=schemas.WorkOrderTemplatePublic,
    status_code=status.HTTP_201_CREATED,
    summary="Create a work order template",
    description="New orders copy the checklist into their own records.",
    operation_id="workordersCreateTemplate",
    responses=WRITE_ERRORS,
)
async def create_template(
    *,
    session: SessionDep,
    org: deps.TemplateCreator,
    body: schemas.WorkOrderTemplateCreate,
    response: Response,
    key: idempotency.OptionalIdempotencyKey,
) -> Any:
    return await _create_setup(
        session,
        response,
        org,
        key,
        body,
        WorkOrderTemplate,
        lambda: service.create_template(session, org.organisation_id, body),
    )


@router.get(
    "/org/schedules",
    response_model=PaginatedResponse[schemas.WorkOrderSchedulePublic],
    status_code=status.HTTP_200_OK,
    summary="List maintenance schedules",
    description="Earliest next due date first, then id. Filter by asset or active (false for paused). Omit active to include ended schedules.",
    operation_id="workordersListSchedules",
    responses=READ_ERRORS,
)
async def list_schedules(
    *,
    session: SessionDep,
    org: deps.ScheduleReader,
    pagination: PaginationDep,
    asset_id: Annotated[
        schemas.SearchText | None, Query(min_length=1, max_length=100)
    ] = None,
    active: bool | None = None,
) -> Any:
    rows, count = await schedules.list_schedules(
        session, org.organisation_id, pagination, asset_id, active
    )
    return PaginatedResponse(
        data=[
            schemas.WorkOrderSchedulePublic.model_validate(r, from_attributes=True)
            for r in rows
        ],
        count=count,
        page=pagination.page,
        size=pagination.size,
    )


@router.post(
    "/org/schedules",
    response_model=schemas.WorkOrderSchedulePublic,
    status_code=status.HTTP_201_CREATED,
    summary="Create a preventive schedule",
    description="Repeat from the first Grenada date at the given interval.",
    operation_id="workordersCreateSchedule",
    responses=WRITE_ERRORS,
)
async def create_schedule(
    *,
    session: SessionDep,
    org: deps.ScheduleCreator,
    body: schemas.WorkOrderScheduleCreate,
    response: Response,
    key: idempotency.OptionalIdempotencyKey,
) -> Any:
    return await _create_setup(
        session,
        response,
        org,
        key,
        body,
        WorkOrderSchedule,
        lambda: schedules.create(session, org.organisation_id, body),
    )


@router.get(
    "/org/assets/by-code/{code}",
    response_model=schemas.WorkOrderAssetPublic,
    status_code=status.HTTP_200_OK,
    summary="Find an asset by label code",
    description="Look up a short code within the selected organisation.",
    operation_id="workordersGetAssetByCode",
    responses=READ_ERRORS,
)
async def asset_by_code(
    *, session: SessionDep, org: deps.AssetReader, code: str
) -> Any:
    return await service.asset_by_code(session, org.organisation_id, code)


@router.get(
    "/org/assets/{asset_id}",
    response_model=schemas.WorkOrderAssetPublic,
    status_code=status.HTTP_200_OK,
    summary="Read an asset",
    description="Use the asset id on the order list for its work history.",
    operation_id="workordersGetAsset",
    responses=READ_ERRORS,
)
async def get_asset(
    *, session: SessionDep, org: deps.AssetReader, asset_id: str
) -> Any:
    return await service.by_id(session, WorkOrderAsset, org.organisation_id, asset_id)


@router.patch(
    "/org/assets/{asset_id}",
    response_model=schemas.WorkOrderAssetPublic,
    status_code=status.HTTP_200_OK,
    summary="Update or retire an asset",
    description="Taking an asset out of service preserves its code and history.",
    operation_id="workordersUpdateAsset",
    responses=WRITE_ERRORS,
)
async def update_asset(
    *,
    session: SessionDep,
    org: deps.AssetEditor,
    asset_id: str,
    body: schemas.WorkOrderAssetUpdate,
) -> Any:
    asset = await service.update_asset(session, org.organisation_id, asset_id, body)
    await session.commit()
    return asset


@router.get(
    "/org/schedules/{schedule_id}",
    response_model=schemas.WorkOrderSchedulePublic,
    status_code=status.HTTP_200_OK,
    summary="Read a preventive schedule",
    description="Read one schedule and its current version, including after it ends.",
    operation_id="workordersGetSchedule",
    responses=READ_ERRORS,
)
async def get_schedule(
    *, session: SessionDep, org: deps.ScheduleReader, schedule_id: str
) -> Any:
    return await service.by_id(
        session, WorkOrderSchedule, org.organisation_id, schedule_id
    )


@router.patch(
    "/org/schedules/{schedule_id}",
    response_model=schemas.WorkOrderSchedulePublic,
    status_code=status.HTTP_200_OK,
    summary="Edit, pause, resume or end a schedule",
    description=(
        "Send version to reject stale edits. Changing first_due, every or unit selects "
        "the first occurrence from today in Grenada after all issued dates. "
        "Pause and resume keep the due date. Set ended to true to stop permanently "
        "with workorders.schedules.end. Other edits require workorders.schedules.update."
    ),
    operation_id="workordersUpdateSchedule",
    responses=WRITE_ERRORS,
)
async def update_schedule(
    *,
    session: SessionDep,
    org: deps.ScheduleEditor,
    schedule_id: str,
    body: schemas.WorkOrderScheduleUpdate,
) -> Any:
    key = "workorders.schedules.end" if body.ended else "workorders.schedules.update"
    if not await grants.has_org_permission(
        session, membership=org.membership, permission_key=key
    ):
        org_dependencies.log_org_permission_denied(org, key)
        raise AuthorizationError()
    await _may_name(session, org, body.template_id, body.asset_id)
    schedule = await schedules.update(session, org.organisation_id, schedule_id, body)
    await session.commit()
    return schedule
