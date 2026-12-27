"""Change history without what people wrote, where they stood or what a report is about.

The subject is ``guarding`` with the organisation's id, read with a Security key: owners
and administrators do not see it through their role.
"""

from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import registry
from src.auth.models import User
from src.exceptions import AppException
from src.organisations import grants
from src.organisations import service as org_service

from . import models as m

SUBJECT = "guarding"


async def _may_read(session: AsyncSession, actor: User, organisation_id: str) -> bool:
    try:
        resolved = await org_service.resolve_membership(
            session, user_id=actor.id, organisation_id=organisation_id
        )
    except AppException:
        return False
    return await grants.has_org_permission(
        session,
        membership=resolved.membership,
        permission_key="guarding.history.read",
    )


def register() -> None:
    registry.register_entity(SUBJECT, _may_read)
    private = (
        "name",
        "points",
        "patrol_name",
        "note",
        "summary",
        "accepted_alone",
        "stopped_reason",
        "kind",
        "place",
        "text",
        "action_taken",
        "outcome",
        "closed_alone",
    )
    # Who stood where is no secret of the security manager's, but it is one to the readers
    # of the platform's whole log: they see that something changed, not whom or where.
    masked = (
        "airport",
        "user_id",
        "officer_id",
        "post_id",
        "patrol_id",
        "placed_by",
        "reported_by",
        "incident_id",
    )
    for model in (m.Workplace, m.Post, m.Patrol, m.Shift, m.Duty, m.Round, m.Report):
        registry.track(
            model,
            record_type=f"guarding_{model.__tablename__}",
            entity_type=SUBJECT,
            entity_id_attr="organisation_id",
            exclude=private,
            sensitive=masked,
        )
