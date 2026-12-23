"""Sorting the reports sent without sign-in (ADR-0069 decision 9).

A report waits as ``to_sort`` until somebody with ``<programme>.reports.sort`` makes it a
case, links it to an incident, or closes it with a reason. Two people sorting the same
report at once: the second waits on the row lock, then finds it sorted and gets 409.
Service functions flush; routers commit.
"""

from collections.abc import Sequence
from datetime import UTC
from typing import Any, NamedTuple

from sqlalchemy import Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.auth.models import User
from src.exceptions import AppValidationError
from src.organisations import record_links
from src.organisations.models import Membership
from src.pagination import PaginationParams

from . import report_public, service, transitions
from .audit import SUBJECT
from .exceptions import CaseConflictError, CaseNotFoundError
from .hazard_models import PublicReport, ReportPlace, ReportStatus
from .models import Case, Programme
from .record_links import REPORT_KIND
from .report_schemas import ReportOutcome, ReportSort
from .schemas import CaseCreate

INCIDENT_KIND = "incidents.incident"


def case_location(place_name: str, where_detail: str | None) -> str:
    """The location sorting writes on a case: the place of the label first, then what the
    person added to it."""
    return ", ".join(filter(None, [place_name, where_detail]))[:200]


class Row(NamedTuple):
    report: PublicReport
    place_name: str
    case_reference: str | None


def _query() -> Select[Any]:
    return (
        select(PublicReport, ReportPlace.name, Case.reference)
        .join(ReportPlace, ReportPlace.id == PublicReport.place_id)
        .outerjoin(Case, Case.id == PublicReport.case_id)
    )


async def list_reports(
    session: AsyncSession,
    *,
    organisation_id: str,
    programme: Programme,
    status: ReportStatus | None,
    pagination: PaginationParams,
) -> tuple[Sequence[Row], int]:
    where = [
        PublicReport.organisation_id == organisation_id,
        PublicReport.programme == programme.value,
    ]
    if status is not None:
        where.append(PublicReport.status == status.value)
    count = await session.scalar(
        select(func.count()).select_from(PublicReport).where(*where)
    )
    # The waiting queue is read oldest first, sorted reports newest first.
    order = (
        (PublicReport.created_at.asc(), PublicReport.id.asc())
        if status is ReportStatus.TO_SORT
        else (PublicReport.created_at.desc(), PublicReport.id.desc())
    )
    rows = await session.execute(
        _query()
        .where(*where)
        .order_by(*order)
        .offset(pagination.skip)
        .limit(pagination.limit)
    )
    return [Row(*row) for row in rows.all()], int(count or 0)


async def get_report(
    session: AsyncSession,
    *,
    organisation_id: str,
    programme: Programme,
    report_id: str,
    lock: bool = False,
) -> Row:
    query = _query().where(
        PublicReport.id == report_id,
        PublicReport.organisation_id == organisation_id,
        PublicReport.programme == programme.value,
    )
    if lock:
        query = query.with_for_update(of=PublicReport)
    found = (await session.execute(query)).first()
    if found is None:
        raise CaseNotFoundError("Report")
    return Row(*found)


async def read_contact(
    session: AsyncSession,
    *,
    organisation_id: str,
    programme: Programme,
    report_id: str,
    reader: User,
) -> PublicReport:
    """The name and contact. Each reading writes an audit entry."""
    row = await get_report(
        session,
        organisation_id=organisation_id,
        programme=programme,
        report_id=report_id,
    )
    audit_service.stage_entry(
        session,
        entity_type=SUBJECT,
        entity_id=organisation_id,
        record_type="public_report",
        record_id=row.report.id,
        organisation_id=organisation_id,
        action="view_contact",
        actor_user_id=reader.id,
        changes=[],
    )
    return row.report


async def sort_report(
    session: AsyncSession,
    *,
    organisation_id: str,
    programme: Programme,
    membership: Membership,
    sorter: User,
    report_id: str,
    payload: ReportSort,
) -> Row:
    row = await get_report(
        session,
        organisation_id=organisation_id,
        programme=programme,
        report_id=report_id,
        lock=True,
    )
    report = row.report
    if report.words is None:
        raise CaseConflictError(
            "The content of this report was removed, so it cannot be sorted. Nothing more can be done with it."
        )
    if report.status != ReportStatus.TO_SORT.value:
        raise CaseConflictError(
            "This report is already sorted. Open the case or incident it became."
        )
    if payload.outcome is ReportOutcome.CASE:
        title = report_public.plain_text(
            payload.title or "", "title", limit=200, multiline=False
        )
        if not title:
            raise AppValidationError("A case needs a title. Type one and try again.")
        case = await service.create_case(
            session,
            organisation_id=organisation_id,
            programme=programme,
            membership=membership,
            reporter=sorter,
            payload=CaseCreate(
                title=title,
                description=report.words,
                # The place of the label first, then what the person added to it.
                location=case_location(row.place_name, report.where_detail),
                occurred_at=(
                    report.occurred_at.replace(tzinfo=UTC)
                    if report.occurred_at
                    else None
                ),
            ),
        )
        case.source_kind, case.source_id = REPORT_KIND, report.id
        transitions.move_report(
            report, ReportStatus.MADE_CASE, actor_id=sorter.id, case_id=case.id
        )
        await session.flush()
        return Row(report, row.place_name, case.reference)
    if payload.outcome is ReportOutcome.INCIDENT:
        incident_id = (payload.incident_id or "").strip()
        found = await record_links.resolve(
            session,
            organisation_id=organisation_id,
            membership=membership,
            refs=[(INCIDENT_KIND, incident_id)] if incident_id else [],
        )
        if (INCIDENT_KIND, incident_id) not in found:
            raise AppValidationError(
                "You cannot open that incident. Pick one you can see, or ask for access."
            )
        transitions.move_report(
            report,
            ReportStatus.LINKED_INCIDENT,
            actor_id=sorter.id,
            incident_id=incident_id,
        )
        await session.flush()
        return Row(report, row.place_name, None)
    reason = report_public.plain_text(
        payload.reason or "", "reason", limit=1000, multiline=True
    )
    if not reason:
        raise AppValidationError(
            "Closing a report needs a reason. Write one and try again."
        )
    transitions.move_report(
        report, ReportStatus.CLOSED, actor_id=sorter.id, reason=reason
    )
    await session.flush()
    return Row(report, row.place_name, None)
