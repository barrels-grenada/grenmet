"""Sorting reports sent without sign-in (staff), under ``/cases/org/{programme}``.

Reading needs ``<programme>.reports.read``, sorting ``<programme>.reports.sort``, the name
and contact ``<programme>.reports.contact`` (each reading is recorded). Routers commit;
service functions flush.
"""

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Path, Query

from src.dependencies import SessionDep
from src.exceptions import AppValidationError
from src.models import ApiError
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, CONFLICT, NOT_FOUND
from src.pagination import PaginationDep

from . import report_public, report_retention, report_sorting
from .dependencies import CaseContext, require_case_permission
from .hazard_models import ReportStatus
from .report_schemas import (
    PublicReportEntry,
    ReportContact,
    ReportErase,
    ReportErased,
    ReportPage,
    ReportSort,
)

router = APIRouter(tags=["cases"])

ReportReader = Annotated[CaseContext, Depends(require_case_permission("reports.read"))]
ReportSorter = Annotated[CaseContext, Depends(require_case_permission("reports.sort"))]
ReportContactReader = Annotated[
    CaseContext, Depends(require_case_permission("reports.contact"))
]

ReportEraser = Annotated[
    CaseContext, Depends(require_case_permission("reports.delete"))
]

READ_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND}
WRITE_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND, **CONFLICT}

#: A report id as the service issues it: ``rpt_`` and 16 hex characters.
ReportId = Annotated[
    str,
    Path(pattern=r"^rpt_[0-9a-f]{16}$", max_length=20, description="A report id."),
]


def _report(row: report_sorting.Row) -> PublicReportEntry:
    report = row.report
    return PublicReportEntry(
        id=report.id,
        status=report.status,
        words=report.words,
        words_removed_at=report.words_removed_at,
        where=report.where_detail,
        occurred_at=report.occurred_at,
        received_at=report.created_at,
        place_id=report.place_id,
        place_name=row.place_name,
        has_contact=report.reporter_contact is not None,
        contact_removed_at=report.contact_removed_at,
        photo_file_id=str(report.photo_file_id) if report.photo_file_id else None,
        case_id=report.case_id,
        case_reference=row.case_reference,
        incident_id=report.incident_id,
        close_reason=report.close_reason,
        sorted_at=report.sorted_at,
    )


@router.get(
    "/reports",
    response_model=ReportPage,
    summary="List reports sent without sign-in",
    description=(
        "Oldest first for `status=to_sort`, newest first otherwise. The name and "
        "contact are never in the list."
    ),
    operation_id="casesListReports",
    responses=READ_ERRORS,
)
async def list_reports(
    *,
    session: SessionDep,
    context: ReportReader,
    pagination: PaginationDep,
    status_filter: Annotated[ReportStatus | None, Query(alias="status")] = None,
) -> Any:
    rows, count = await report_sorting.list_reports(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        status=status_filter,
        pagination=pagination,
    )
    size = pagination.size
    return ReportPage(
        data=[_report(row) for row in rows],
        count=count,
        page=pagination.page,
        size=size,
        total_pages=(count + size - 1) // size if count > 0 else 1,
    )


@router.get(
    "/reports/{report_id}",
    response_model=PublicReportEntry,
    summary="Read a report sent without sign-in",
    description=(
        "Without the name and contact. `photo_file_id` names the picture, read through "
        "the storage link route."
    ),
    operation_id="casesGetReport",
    responses=READ_ERRORS,
)
async def get_report(
    *, session: SessionDep, context: ReportReader, report_id: ReportId
) -> Any:
    return _report(
        await report_sorting.get_report(
            session,
            organisation_id=context.organisation_id,
            programme=context.programme,
            report_id=report_id,
        )
    )


@router.get(
    "/reports/{report_id}/contact",
    response_model=ReportContact,
    summary="Read the name and contact on a report",
    description=(
        "Needs the contact key. Each reading is written to the audit trail. Both are "
        "null when the person stayed anonymous."
    ),
    operation_id="casesGetReportContact",
    responses=READ_ERRORS,
)
async def get_report_contact(
    *, session: SessionDep, context: ReportContactReader, report_id: ReportId
) -> Any:
    report = await report_sorting.read_contact(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        report_id=report_id,
        reader=context.org.user,
    )
    await session.commit()
    return ReportContact(name=report.reporter_name, contact=report.reporter_contact)


@router.post(
    "/reports/{report_id}/sort",
    response_model=PublicReportEntry,
    summary="Sort a report",
    description=(
        "Makes the report a case (`title` needed; the words, place and time carry "
        "over), links it to an incident the caller may see (`incident_id`), or closes "
        "it (`reason`). A report already sorted is a 409, also for the second of two "
        "people sorting at the same moment."
    ),
    operation_id="casesSortReport",
    responses=WRITE_ERRORS,
)
async def sort_report(
    *,
    session: SessionDep,
    context: ReportSorter,
    report_id: ReportId,
    payload: ReportSort,
) -> Any:
    row = await report_sorting.sort_report(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        membership=context.org.membership,
        sorter=context.org.user,
        report_id=report_id,
        payload=payload,
    )
    await session.commit()
    return _report(row)


@router.post(
    "/reports/{report_id}/erase",
    response_model=ReportErased,
    summary="Remove the whole content of a report",
    description=(
        "Removes the words, place detail, name, contact and photo at once; the reason "
        "is written to the audit trail, the removed text is not. A report still waiting "
        "is closed in the same step. In a case already made from the report, the copy "
        "of the words and place is replaced while it is still what sorting wrote; text "
        "staff changed stays, and `case_text_removed` says whether anything of the "
        "report is left there (null without a case). The answer holds nothing of the "
        "report. Removing twice is a 409; a picture that cannot be removed from "
        "storage is a 503 and nothing changes."
    ),
    operation_id="casesEraseReport",
    responses={**WRITE_ERRORS, 503: {"model": ApiError, "description": "Storage"}},
)
async def erase_report(
    *,
    session: SessionDep,
    context: ReportEraser,
    report_id: ReportId,
    payload: ReportErase,
) -> Any:
    reason = report_public.plain_text(
        payload.reason, "reason", limit=1000, multiline=True
    )
    if not reason:
        raise AppValidationError("A reason is needed")
    erased = await report_retention.erase(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        report_id=report_id,
        actor_id=context.org.user.id,
        reason=reason,
    )
    row = await report_sorting.get_report(
        session,
        organisation_id=context.organisation_id,
        programme=context.programme,
        report_id=report_id,
    )
    report = erased.report
    answer = ReportErased(
        id=report.id,
        words_removed_at=erased.removed_at,
        status=report.status,
        case_id=report.case_id,
        case_reference=row.case_reference,
        case_text_removed=erased.case_text_removed,
    )
    await session.commit()
    return answer
