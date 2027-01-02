"""The ``incidents.incident`` record kind for other domains' links (src/organisations/record_links.py).

A viewer sees an incident's reference and title only when they hold
``incidents.incidents.read`` in the same organisation (which also needs the
organisation's ``incidents`` entitlement); otherwise the link is "not available".
"""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations import grants, record_links
from src.organisations.models import Membership

from .models import Incident, IncidentStatus

KIND = "incidents.incident"
READ_KEY = "incidents.incidents.read"


async def _resolve(
    session: AsyncSession,
    organisation_id: str,
    membership: Membership,
    ids: list[str],
    *,
    for_link: bool = False,
) -> dict[str, record_links.RecordLink]:
    if membership.organisation_id != organisation_id:
        return {}
    # Effective keys already drop products the organisation is not entitled to.
    if not await grants.has_org_permission(
        session, membership=membership, permission_key=READ_KEY
    ):
        return {}
    query = select(
        Incident.id, Incident.reference, Incident.title, Incident.airport
    ).where(Incident.organisation_id == organisation_id, Incident.id.in_(ids))
    if for_link:
        # Keep a concurrent close from changing eligibility until the link commits.
        query = query.where(
            Incident.status == IncidentStatus.OPEN.value
        ).with_for_update(read=True)
    rows = await session.execute(query)
    return {
        row.id: record_links.RecordLink(
            title=f"{row.reference} {row.title}",
            airport=row.airport if for_link else None,
        )
        for row in rows
    }


async def _open_for_link(
    session: AsyncSession,
    organisation_id: str,
    membership: Membership,
    ids: list[str],
) -> dict[str, record_links.RecordLink]:
    return await _resolve(session, organisation_id, membership, ids, for_link=True)


def register() -> None:
    record_links.register(KIND, _resolve)
    record_links.register_new_link(KIND, _open_for_link)
