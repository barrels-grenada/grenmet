"""Work order routes in the organisation zone (ADR-0025, ADR-0067)."""

from typing import Annotated, Any

from fastapi import APIRouter, Query, status

from src.dependencies import SessionDep
from src.exceptions import AuthorizationError
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, CONFLICT, NOT_FOUND
from src.organisations import grants
from src.pagination import PaginatedResponse, PaginationDep

from . import dependencies as deps
from . import schedules, schemas, service
from .models import (
    WorkOrder,
    WorkOrderAsset,
    WorkOrderSchedule,
    WorkOrderStatus,
    WorkOrderTemplate,
)

router = APIRouter(prefix="/workorders", tags=["workorders"])
READ_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND}
WRITE_ERRORS = {**READ_ERRORS, **CONFLICT}


async def _detail(session: SessionDep, order: WorkOrder) -> schemas.WorkOrderDetail:
    checks, lines = await service.details(session, order)
    public = schemas.WorkOrderPublic.model_validate(order, from_attributes=True)
    return schemas.WorkOrderDetail(
        **public.model_dump(),
        checks=[
            schemas.WorkOrderCheckPublic.model_validate(c, from_attributes=True)
            for c in checks
        ],
        lines=[
            schemas.WorkOrderLinePublic.model_validate(line, from_attributes=True)
            for line in lines
        ],
    )


async def _saved(session: SessionDep, order: WorkOrder) -> schemas.WorkOrderDetail:
    view = await _detail(session, order)
    await session.commit()
    return view


@router.get(
    "/org/orders",
    response_model=PaginatedResponse[schemas.WorkOrderPublic],
    status_code=status.HTTP_200_OK,
    summary="List work orders",
    operation_id="workordersListOrders",
    description="Filter the board by status, personal assignment, lateness, asset, number or search text.",
    responses=READ_ERRORS,
)
async def list_orders(
    *,
    session: SessionDep,
    org: deps.OrderReader,
    pagination: PaginationDep,
    status_filter: Annotated[WorkOrderStatus | None, Query(alias="status")] = None,
    mine: bool = False,
    late: bool = False,
    asset_id: Annotated[schemas.SearchText | None, Query(max_length=100)] = None,
    number: Annotated[schemas.SearchText | None, Query(max_length=30)] = None,
    q: Annotated[schemas.SearchText | None, Query(max_length=200)] = None,
) -> Any:
    rows, count = await service.list_orders(
        session,
        org.organisation_id,
        pagination,
        status=status_filter,
        assignee=org.user.id if mine else None,
        late=late,
        asset_id=asset_id,
        number=number,
        q=q,
    )
    return PaginatedResponse(
        data=[
            schemas.WorkOrderPublic.model_validate(r, from_attributes=True)
            for r in rows
        ],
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
    *, session: SessionDep, org: deps.Reporter, body: schemas.WorkOrderCreate
) -> Any:
    # A report-only grant must not turn the response into a template or asset lookup.
    if body.template_id or body.asset_id:
        keys = await grants.effective_keys(session, membership=org.membership)
        if (body.template_id and "workorders.templates.read" not in keys) or (
            body.asset_id and "workorders.assets.read" not in keys
        ):
            raise AuthorizationError()
    order = await service.report(session, org.organisation_id, org.user.id, body)
    return await _saved(session, order)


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
    description="Assign open work to one active member or a team, or correct it before work starts.",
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
    order = await service.change_status(
        session,
        org.organisation_id,
        order_id,
        body.version,
        WorkOrderStatus.ASSIGNED,
        assignment=body,
    )
    return await _saved(session, order)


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
    org: deps.Starter,
    order_id: str,
    body: schemas.WorkOrderVersion,
) -> Any:
    order = await service.change_status(
        session,
        org.organisation_id,
        order_id,
        body.version,
        WorkOrderStatus.IN_PROGRESS,
    )
    return await _saved(session, order)


@router.post(
    "/org/orders/{order_id}/pause",
    response_model=schemas.WorkOrderDetail,
    status_code=status.HTTP_200_OK,
    summary="Put work in progress on hold",
    description="Change the status to `waiting` at the supplied order version.",
    operation_id="workordersPauseOrder",
    responses=WRITE_ERRORS,
)
async def pause(
    *,
    session: SessionDep,
    org: deps.Pauser,
    order_id: str,
    body: schemas.WorkOrderVersion,
) -> Any:
    order = await service.change_status(
        session, org.organisation_id, order_id, body.version, WorkOrderStatus.WAITING
    )
    return await _saved(session, order)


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
    org: deps.Finisher,
    order_id: str,
    body: schemas.WorkOrderVersion,
) -> Any:
    order = await service.change_status(
        session, org.organisation_id, order_id, body.version, WorkOrderStatus.DONE
    )
    return await _saved(session, order)


@router.post(
    "/org/orders/{order_id}/close",
    response_model=schemas.WorkOrderDetail,
    status_code=status.HTTP_200_OK,
    summary="Lock a completed order",
    description="Change the status to `closed` at the supplied order version.",
    operation_id="workordersCloseOrder",
    responses=WRITE_ERRORS,
)
async def close(
    *,
    session: SessionDep,
    org: deps.Closer,
    order_id: str,
    body: schemas.WorkOrderVersion,
) -> Any:
    order = await service.change_status(
        session, org.organisation_id, order_id, body.version, WorkOrderStatus.CLOSED
    )
    return await _saved(session, order)


@router.post(
    "/org/orders/{order_id}/reopen",
    response_model=schemas.WorkOrderDetail,
    status_code=status.HTTP_200_OK,
    summary="Return closed work to the board without an assignment",
    description="Change the status to `open` at the supplied order version.",
    operation_id="workordersReopenOrder",
    responses=WRITE_ERRORS,
)
async def reopen(
    *,
    session: SessionDep,
    org: deps.Reopener,
    order_id: str,
    body: schemas.WorkOrderVersion,
) -> Any:
    order = await service.change_status(
        session, org.organisation_id, order_id, body.version, WorkOrderStatus.OPEN
    )
    return await _saved(session, order)


@router.post(
    "/org/orders/{order_id}/cancel",
    response_model=schemas.WorkOrderDetail,
    status_code=status.HTTP_200_OK,
    summary="Cancel outstanding work",
    description="Change the status to `cancelled` at the supplied order version.",
    operation_id="workordersCancelOrder",
    responses=WRITE_ERRORS,
)
async def cancel(
    *,
    session: SessionDep,
    org: deps.Canceller,
    order_id: str,
    body: schemas.WorkOrderVersion,
) -> Any:
    order = await service.change_status(
        session, org.organisation_id, order_id, body.version, WorkOrderStatus.CANCELLED
    )
    return await _saved(session, order)


@router.patch(
    "/org/orders/{order_id}/checks/{check_id}",
    response_model=schemas.WorkOrderDetail,
    status_code=status.HTTP_200_OK,
    summary="Tick or clear a checklist item",
    description="Record the member completing the check before work is done.",
    operation_id="workordersUpdateCheck",
    responses=WRITE_ERRORS,
)
async def tick(
    *,
    session: SessionDep,
    org: deps.Checker,
    order_id: str,
    check_id: str,
    body: schemas.WorkOrderCheckUpdate,
) -> Any:
    order = await service.tick(
        session, org.organisation_id, order_id, check_id, org.user.id, body
    )
    return await _saved(session, order)


@router.post(
    "/org/orders/{order_id}/comments",
    response_model=schemas.WorkOrderDetail,
    status_code=status.HTTP_200_OK,
    summary="Append a comment",
    description="Append to the order history at the supplied version.",
    operation_id="workordersCreateComment",
    responses=WRITE_ERRORS,
)
async def add_comment(
    *,
    session: SessionDep,
    org: deps.Commenter,
    order_id: str,
    body: schemas.WorkOrderCommentCreate,
) -> Any:
    order = await service.append_line(
        session, org.organisation_id, order_id, org.user.id, body
    )
    return await _saved(session, order)


@router.post(
    "/org/orders/{order_id}/lines",
    response_model=schemas.WorkOrderDetail,
    status_code=status.HTTP_200_OK,
    summary="Record time spent or a part used",
    description="Append to the order history at the supplied version.",
    operation_id="workordersCreateLine",
    responses=WRITE_ERRORS,
)
async def add_line(
    *,
    session: SessionDep,
    org: deps.LineWriter,
    order_id: str,
    body: schemas.WorkOrderLineCreate,
) -> Any:
    order = await service.append_line(
        session, org.organisation_id, order_id, org.user.id, body
    )
    return await _saved(session, order)


@router.post(
    "/org/orders/{order_id}/attachments",
    response_model=schemas.WorkOrderDetail,
    status_code=status.HTTP_200_OK,
    summary="Attach a completed workorder-photo upload",
    description="Append to the order history at the supplied version.",
    operation_id="workordersCreatePhoto",
    responses=WRITE_ERRORS,
)
async def add_photo(
    *,
    session: SessionDep,
    org: deps.PhotoWriter,
    order_id: str,
    body: schemas.WorkOrderPhotoCreate,
) -> Any:
    order = await service.append_line(
        session, org.organisation_id, order_id, org.user.id, body
    )
    return await _saved(session, order)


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
    *, session: SessionDep, org: deps.AssetCreator, body: schemas.WorkOrderAssetCreate
) -> Any:
    row = await service.create_asset(session, org.organisation_id, body)
    await session.commit()
    return row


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
    rows, count = await service.list_setup(
        session, org.organisation_id, WorkOrderTemplate, pagination
    )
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
) -> Any:
    row = await service.create_template(session, org.organisation_id, body)
    await session.commit()
    return row


@router.get(
    "/org/schedules",
    response_model=PaginatedResponse[schemas.WorkOrderSchedulePublic],
    status_code=status.HTTP_200_OK,
    summary="List maintenance schedules",
    description="Includes paused schedules and their next due dates.",
    operation_id="workordersListSchedules",
    responses=READ_ERRORS,
)
async def list_schedules(
    *, session: SessionDep, org: deps.ScheduleReader, pagination: PaginationDep
) -> Any:
    rows, count = await service.list_setup(
        session, org.organisation_id, WorkOrderSchedule, pagination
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
) -> Any:
    row = await schedules.create(session, org.organisation_id, body)
    await session.commit()
    return row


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


@router.patch(
    "/org/schedules/{schedule_id}",
    response_model=schemas.WorkOrderSchedulePublic,
    status_code=status.HTTP_200_OK,
    summary="Pause or resume a schedule",
    description="Keep the original calendar anchor and next due date.",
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
    schedule = await schedules.set_active(
        session, org.organisation_id, schedule_id, body.active
    )
    await session.commit()
    return schedule
