from typing import Any

from fastapi import APIRouter, Response, status

from src.dependencies import CurrentUser, SessionDep
from src.hr.dependencies import ShiftSwapDep
from src.hr.filenames import preview_filename
from src.hr.filing import file_once
from src.hr.roster.schemas import (
    RosterRulesPublic,
    violation_public,
    with_rule_warnings,
)
from src.hr.submission import submission_list, submission_public
from src.idempotency import OptionalIdempotencyKey
from src.models import ApiError
from src.openapi_responses import AUTHENTICATED
from src.pagination import PaginationDep
from src.utils.pdf_response import PDF_HEADERS_DOC, pdf_response

from . import service, swap_rules
from .models import ShiftSwapRequest
from .schemas import (
    ShiftSwapAction,
    ShiftSwapRequestCreate,
    ShiftSwapRequestPublic,
    ShiftSwapRequestsPublic,
    ShiftSwapRuleCheckPublic,
    ShiftSwapSubmit,
)

router = APIRouter(prefix="/hr", tags=["hr-exchange"])


@router.post(
    "/shift-swaps/preview-pdf",
    operation_id="hrPreviewShiftSwapPdf",
    response_class=Response,
    status_code=status.HTTP_200_OK,
    summary="Preview a shift exchange PDF",
    description="Render unsaved exchange values with resolved employee names without creating a request or signature.",
    responses={
        200: {
            "content": {"application/pdf": {}},
            "description": "Draft PDF",
            "headers": PDF_HEADERS_DOC,
        },
        400: {"model": ApiError, "description": "Invalid exchange"},
        403: {"model": ApiError, "description": "Insufficient permission"},
    },
)
async def preview_shift_swap(
    *, session: SessionDep, current_user: CurrentUser, payload: ShiftSwapRequestCreate
) -> Response:
    pdf = await service.preview_shift_swap_pdf(
        session=session, current_user=current_user, payload=payload
    )
    return pdf_response(pdf, preview_filename("shift_swap"))


@router.get(
    "/shift-swaps/me",
    response_model=ShiftSwapRequestsPublic,
    summary="List my shift swap requests",
    description=(
        "Return shift swap requests the current user created and those sent to them "
        "as the colleague, newest first. A request still being written (draft or "
        "returned) is shown to its author only."
    ),
    responses={
        **AUTHENTICATED,
        status.HTTP_200_OK: {"description": "Shift swap requests returned"},
    },
)
async def list_my_shift_swaps(
    session: SessionDep, current_user: CurrentUser, pagination: PaginationDep
) -> Any:
    swaps, total = await service.list_my_shift_swap_requests(
        session=session,
        current_user=current_user,
        skip=pagination.skip,
        limit=pagination.limit,
    )
    return ShiftSwapRequestsPublic(
        data=await submission_list(session, swaps, ShiftSwapRequestPublic),
        count=total,
        page=pagination.page,
        size=pagination.size,
    )


@router.post(
    "/shift-swaps",
    response_model=ShiftSwapRequestPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Create shift swap request",
    description="Create a shift swap request. Requires shift_swap.request.create.self permission. An Idempotency-Key header makes sending again return the first form.",
    responses={
        status.HTTP_201_CREATED: {"description": "Shift swap request created"},
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Insufficient permission",
        },
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "Invalid participants or roster conflict",
        },
        status.HTTP_409_CONFLICT: {
            "model": ApiError,
            "description": "The Idempotency-Key already sent other answers, or its first request is still running",
        },
    },
)
async def create_shift_swap(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    idempotency_key: OptionalIdempotencyKey,
    payload: ShiftSwapRequestCreate,
) -> Any:
    result = await file_once(
        session,
        model=ShiftSwapRequest,
        actor=current_user,
        permission_key="shift_swap.request.create.self",
        department_id=payload.department_id,
        key=idempotency_key,
        payload=payload,
        create=lambda: service.create_shift_swap_request(
            session=session,
            current_user=current_user,
            payload=payload,
            commit=False,
        ),
    )
    await session.commit()
    return await submission_public(session, result, ShiftSwapRequestPublic)


@router.post(
    "/shift-swaps/{shift_swap_id}/submit",
    response_model=ShiftSwapRequestPublic,
    summary="Submit a draft shift swap request",
    description="Submit a previously-saved DRAFT shift swap request, attaching named co-approvers. Requires shift_swap.request.create.self permission and ownership of the request.",
    responses={
        status.HTTP_200_OK: {"description": "Shift swap request submitted"},
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "Shift swap request is not a draft",
        },
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Not allowed to submit this shift swap request",
        },
        status.HTTP_404_NOT_FOUND: {
            "model": ApiError,
            "description": "Shift swap request not found",
        },
    },
)
async def submit_shift_swap(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    shift_swap: ShiftSwapDep,
    payload: ShiftSwapSubmit,
) -> Any:
    result = await service.submit_shift_swap_request(
        session=session,
        current_user=current_user,
        shift_swap_id=shift_swap.id,
        payload=payload,
    )
    return await submission_public(session, result, ShiftSwapRequestPublic)


@router.patch(
    "/shift-swaps/{shift_swap_id}",
    response_model=ShiftSwapRequestPublic,
    summary="Edit a draft shift swap request",
    description="Update a still-DRAFT shift swap request in place. Requires shift_swap.request.create.self permission and ownership.",
    responses={
        status.HTTP_200_OK: {"description": "Shift swap request updated"},
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "Shift swap request is not a draft",
        },
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Not allowed to edit this shift swap request",
        },
        status.HTTP_404_NOT_FOUND: {
            "model": ApiError,
            "description": "Shift swap request not found",
        },
    },
)
async def update_shift_swap(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    shift_swap: ShiftSwapDep,
    payload: ShiftSwapRequestCreate,
) -> Any:
    result = await service.update_shift_swap_request(
        session=session,
        current_user=current_user,
        shift_swap_id=shift_swap.id,
        payload=payload,
    )
    return await submission_public(session, result, ShiftSwapRequestPublic)


@router.delete(
    "/shift-swaps/{shift_swap_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete a draft shift swap request",
    description="Delete an own DRAFT shift swap request. Requires shift_swap.request.create.self permission and ownership.",
    responses={
        status.HTTP_204_NO_CONTENT: {"description": "Shift swap request deleted"},
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "Shift swap request is not a draft",
        },
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Not allowed to delete this shift swap request",
        },
        status.HTTP_404_NOT_FOUND: {
            "model": ApiError,
            "description": "Shift swap request not found",
        },
    },
)
async def delete_shift_swap(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    shift_swap: ShiftSwapDep,
) -> None:
    await service.delete_shift_swap_request(
        session=session,
        current_user=current_user,
        shift_swap_id=shift_swap.id,
    )


@router.patch(
    "/shift-swaps/{shift_swap_id}/action",
    response_model=ShiftSwapRequestPublic,
    summary="Action shift swap request",
    description="Approve or reject a shift swap request. Requires shift_swap.request.action and scope over the requesting user.",
    responses=with_rule_warnings(
        {
            status.HTTP_200_OK: {"description": "Shift swap request updated"},
            status.HTTP_403_FORBIDDEN: {
                "model": ApiError,
                "description": "Not allowed to action this shift swap",
            },
            status.HTTP_404_NOT_FOUND: {
                "model": ApiError,
                "description": "Shift swap request not found",
            },
            status.HTTP_400_BAD_REQUEST: {
                "model": ApiError,
                "description": "Invalid stage action or changed roster",
            },
        }
    ),
)
async def action_shift_swap(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    shift_swap: ShiftSwapDep,
    payload: ShiftSwapAction,
) -> Any:
    result = await service.action_shift_swap_request(
        session=session,
        current_user=current_user,
        shift_swap_id=shift_swap.id,
        payload=payload,
    )
    return await submission_public(session, result, ShiftSwapRequestPublic)


@router.get(
    "/shift-swaps/{shift_swap_id}/rule-check",
    response_model=ShiftSwapRuleCheckPublic,
    operation_id="hrCheckShiftSwapRules",
    summary="Check a shift exchange against department roster rules",
    description=(
        "Return the roster rule breaches this exchange would introduce for the two "
        "employees, and short notice for each exchanged date. Final approval of an "
        "exchange with breaches needs a rule_override_reason. Available to the two "
        "employees and to holders of roster.view in the department scope; while the "
        "request is still being written (draft or returned), to its author only."
    ),
    responses={
        status.HTTP_200_OK: {"description": "Rule check returned"},
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Not permitted to view this swap",
        },
        status.HTTP_404_NOT_FOUND: {
            "model": ApiError,
            "description": "Shift swap not found",
        },
    },
)
async def check_shift_swap_rules(
    session: SessionDep, current_user: CurrentUser, swap: ShiftSwapDep
) -> Any:
    rules, violations = await swap_rules.check_swap_rules(
        session=session, current_user=current_user, swap=swap
    )
    return ShiftSwapRuleCheckPublic(
        shift_swap_id=swap.id,
        rules=RosterRulesPublic(
            department_id=swap.department_id,
            min_rest_hours=None,
            max_consecutive_days=rules.max_consecutive_shifts,
            max_weekly_hours=rules.shift_weekly_hours,
        ),
        violations=[violation_public(v) for v in violations],
        count=len(violations),
    )
