"""The ops log's own record kinds for links (``src/organisations/record_links.py``).

An action can come from a handover or a daily report. Titles carry no free text.
"""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations import day_sections, grants, record_links
from src.organisations.models import Membership
from src.utils.timezones import GRENADA, utc_to_local

from .models import OpsLogDailyReport, OpsLogHandover
from .warning_handlers import CAP_RECORD_KIND

HANDOVER_KIND = "opslog.handover"
REPORT_KIND = "opslog.daily_report"


async def _read_handovers(
    session: AsyncSession, organisation_id: str, membership: Membership, ids: list[str]
) -> dict[str, record_links.RecordLink]:
    if membership.organisation_id != organisation_id:
        return {}
    if not await grants.has_org_permission(
        session, membership=membership, permission_key="opslog.entries.read"
    ):
        return {}
    rows = await session.execute(
        select(
            OpsLogHandover.id, OpsLogHandover.log_name, OpsLogHandover.period_from
        ).where(
            OpsLogHandover.organisation_id == organisation_id,
            OpsLogHandover.id.in_(ids),
        )
    )
    return {
        row.id: record_links.RecordLink(
            title=f"Handover {row.log_name}, "
            f"{utc_to_local(row.period_from, GRENADA):%d %b %Y %H:%M}"
        )
        for row in rows
    }


async def _read_reports(
    session: AsyncSession, organisation_id: str, membership: Membership, ids: list[str]
) -> dict[str, record_links.RecordLink]:
    if membership.organisation_id != organisation_id:
        return {}
    if not await grants.has_org_permission(
        session, membership=membership, permission_key="opslog.reports.read"
    ):
        return {}
    rows = await session.execute(
        select(
            OpsLogDailyReport.id, OpsLogDailyReport.day, OpsLogDailyReport.airport
        ).where(
            OpsLogDailyReport.organisation_id == organisation_id,
            OpsLogDailyReport.id.in_(ids),
        )
    )
    return {
        row.id: record_links.RecordLink(
            title=f"Daily report {row.day:%d %b %Y}"
            + (f", {row.airport}" if row.airport else "")
        )
        for row in rows
    }


def register() -> None:
    record_links.register(HANDOVER_KIND, _read_handovers)
    record_links.register(REPORT_KIND, _read_reports)
    # Published to everybody and about the whole country, so for every airport.
    day_sections.register_entries(
        day_sections.EntrySource(
            kind=CAP_RECORD_KIND, title="CAP warnings", read_key=None, airports=None
        )
    )
