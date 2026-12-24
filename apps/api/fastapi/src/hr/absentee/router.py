import uuid
from typing import Any

from fastapi import APIRouter, Response, status

from src.dependencies import CurrentUser, SessionDep
from src.hr.filenames import preview_filename
from src.hr.filing import file_once
from src.hr.submission import submission_list, submission_public
from src.idempotency import OptionalIdempotencyKey
from src.models import ApiError
from src.pagination import PaginationDep
from src.utils.pdf_response import PDF_HEADERS_DOC, pdf_response

from . import service
from .models import AbsenteeReport
from .schemas import (
    AbsenteeReportCreate,
    AbsenteeReportListPublic,
    AbsenteeReportPublic,
    AbsenteeReportSubmit,
)

router = APIRouter(prefix="/hr", tags=["hr-absentee"])


@router.post(
    "/absentee-reports/preview-pdf",
    operation_id="hrPreviewAbsenteeReportPdf",
    response_model=None,
    status_code=status.HTTP_200_OK,
    summary="Preview an absentee report PDF",
    description="Render an unsaved absentee report with the Python signed-document renderer. Requires scoped absentee.report.create access. Stores no report or signature.",
    responses={
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "Invalid shift or absence times",
        },
        200: {
            "content": {"application/pdf": {}},
            "description": "Draft PDF preview",
            "headers": PDF_HEADERS_DOC,
        },
        403: {
            "model": ApiError,
            "description": "Employee or department is outside the reporter's scope",
        },
        422: {"description": "Invalid report fields"},
    },
)
async def preview_absentee_report_pdf(
    *, session: SessionDep, current_user: CurrentUser, payload: AbsenteeReportCreate
) -> Response:
    pdf = await service.preview_absentee_report_pdf(
        session=session, current_user=current_user, payload=payload
    )
    return pdf_response(pdf, preview_filename("absentee_report"))


@router.post(
    "/absentee-reports",
    response_model=AbsenteeReportPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Create absentee report",
    description="Create an absentee report. Requires absentee.report.create permission. An Idempotency-Key header makes sending again return the first form.",
    responses={
        status.HTTP_201_CREATED: {"description": "Absentee report created"},
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "Required reason details are missing",
        },
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Insufficient permission",
        },
        status.HTTP_409_CONFLICT: {
            "model": ApiError,
            "description": "The Idempotency-Key already sent other answers, or its first request is still running",
        },
    },
)
async def create_absentee_report(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    idempotency_key: OptionalIdempotencyKey,
    payload: AbsenteeReportCreate,
) -> Any:
    result = await file_once(
        session,
        model=AbsenteeReport,
        actor=current_user,
        permission_key="absentee.report.create",
        department_id=payload.department_id,
        key=idempotency_key,
        payload=payload,
        create=lambda: service.create_absentee_report(
            session=session,
            current_user=current_user,
            payload=payload,
            commit=False,
        ),
    )
    await session.commit()
    return await submission_public(session, result, AbsenteeReportPublic)


@router.post(
    "/absentee-reports/{absentee_report_id}/submit",
    response_model=AbsenteeReportPublic,
    summary="Submit a draft absentee report",
    description="Submit a previously-saved DRAFT absentee report, attaching named co-approvers. Requires absentee.report.create permission and ownership of the report.",
    responses={
        status.HTTP_200_OK: {"description": "Absentee report submitted"},
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "Absentee report is not a draft",
        },
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Not allowed to submit this absentee report",
        },
        status.HTTP_404_NOT_FOUND: {
            "model": ApiError,
            "description": "Absentee report not found",
        },
    },
)
async def submit_absentee_report(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    absentee_report_id: uuid.UUID,
    payload: AbsenteeReportSubmit,
) -> Any:
    result = await service.submit_absentee_report(
        session=session,
        current_user=current_user,
        absentee_report_id=absentee_report_id,
        payload=payload,
    )
    return await submission_public(session, result, AbsenteeReportPublic)


@router.patch(
    "/absentee-reports/{absentee_report_id}",
    response_model=AbsenteeReportPublic,
    summary="Edit a draft absentee report",
    description="Update a still-DRAFT absentee report in place. Requires absentee.report.create permission and ownership.",
    responses={
        status.HTTP_200_OK: {"description": "Absentee report updated"},
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "Absentee report is not a draft",
        },
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Not allowed to edit this absentee report",
        },
        status.HTTP_404_NOT_FOUND: {
            "model": ApiError,
            "description": "Absentee report not found",
        },
    },
)
async def update_absentee_report(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    absentee_report_id: uuid.UUID,
    payload: AbsenteeReportCreate,
) -> Any:
    result = await service.update_absentee_report(
        session=session,
        current_user=current_user,
        absentee_report_id=absentee_report_id,
        payload=payload,
    )
    return await submission_public(session, result, AbsenteeReportPublic)


@router.delete(
    "/absentee-reports/{absentee_report_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete a draft absentee report",
    description="Delete an own DRAFT absentee report. Requires absentee.report.create permission and ownership.",
    responses={
        status.HTTP_204_NO_CONTENT: {"description": "Absentee report deleted"},
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "Absentee report is not a draft",
        },
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Not allowed to delete this absentee report",
        },
        status.HTTP_404_NOT_FOUND: {
            "model": ApiError,
            "description": "Absentee report not found",
        },
    },
)
async def delete_absentee_report(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    absentee_report_id: uuid.UUID,
) -> None:
    await service.delete_absentee_report(
        session=session,
        current_user=current_user,
        absentee_report_id=absentee_report_id,
    )


@router.get(
    "/absentee-reports",
    response_model=AbsenteeReportListPublic,
    summary="List absentee reports",
    description="List reports about the current employee or filed by them. A department filter requires scoped absentee.report.read.department access.",
    responses={
        status.HTTP_200_OK: {"description": "Absentee reports returned"},
        status.HTTP_403_FORBIDDEN: {
            "model": ApiError,
            "description": "Insufficient permission",
        },
    },
)
async def read_absentee_reports(
    session: SessionDep,
    current_user: CurrentUser,
    pagination: PaginationDep,
    department_id: str | None = None,
) -> Any:
    rows, total = await service.list_absentee_reports(
        session=session,
        current_user=current_user,
        department_id=department_id,
        skip=pagination.skip,
        limit=pagination.limit,
    )
    return AbsenteeReportListPublic(
        data=await submission_list(session, rows, AbsenteeReportPublic),
        count=total,
        page=pagination.page,
        size=pagination.size,
    )
