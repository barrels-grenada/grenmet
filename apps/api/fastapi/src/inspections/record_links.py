"""The ``inspections.finding`` record kind for other domains' links."""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations import grants, record_links
from src.organisations.models import Membership

from .models import Finding
from .readers import readable

KIND = "inspections.finding"


async def _resolve(
    session: AsyncSession,
    organisation_id: str,
    membership: Membership,
    ids: list[str],
) -> dict[str, record_links.RecordLink]:
    if membership.organisation_id != organisation_id:
        return {}
    held = await grants.effective_keys(session, membership=membership)
    if "inspections.findings.read" not in held:
        return {}
    rows = await session.execute(
        select(Finding.id, Finding.title).where(
            Finding.organisation_id == organisation_id,
            Finding.id.in_(ids),
            readable(
                viewer_id=membership.user_id,
                sees_persons="inspections.persons.read" in held,
            ),
        )
    )
    return {row.id: record_links.RecordLink(title=row.title) for row in rows}


def register() -> None:
    record_links.register(KIND, _resolve)
