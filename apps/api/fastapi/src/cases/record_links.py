"""The ``cases.case`` record kind for other domains' links (src/organisations/record_links.py).

A viewer sees a case's reference and title only when they hold the read key of
that case's own programme in the same organisation.
"""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations import grants, record_links
from src.organisations.models import Membership

from .hazard_models import PublicReport
from .models import Case

KIND = "cases.case"
REPORT_KIND = "cases.public_report"


async def _resolve(
    session: AsyncSession,
    organisation_id: str,
    membership: Membership,
    ids: list[str],
) -> dict[str, record_links.RecordLink]:
    if membership.organisation_id != organisation_id:
        return {}
    held = await grants.effective_keys(session, membership=membership)
    rows = await session.execute(
        select(Case.id, Case.reference, Case.title, Case.programme).where(
            Case.organisation_id == organisation_id, Case.id.in_(ids)
        )
    )
    return {
        row.id: record_links.RecordLink(title=f"{row.reference} {row.title}")
        for row in rows
        if f"{row.programme}.cases.read" in held
    }


async def _resolve_report(
    session: AsyncSession,
    organisation_id: str,
    membership: Membership,
    ids: list[str],
) -> dict[str, record_links.RecordLink]:
    """Where a case came from, for those who may read reports of its programme. The
    words of the report are not in it. A report cannot be named as the source of a new
    case (``service.create_case``): it becomes one by being sorted."""
    if membership.organisation_id != organisation_id:
        return {}
    held = await grants.effective_keys(session, membership=membership)
    rows = await session.execute(
        select(PublicReport.id, PublicReport.programme).where(
            PublicReport.organisation_id == organisation_id, PublicReport.id.in_(ids)
        )
    )
    return {
        row.id: record_links.RecordLink(title="Report without sign-in")
        for row in rows
        if f"{row.programme}.reports.read" in held
    }


def register() -> None:
    record_links.register(KIND, _resolve)
    record_links.register(REPORT_KIND, _resolve_report)
