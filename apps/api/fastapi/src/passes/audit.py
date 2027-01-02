"""Record state changes without storing personal or free-text values.

The subject is ``passes`` with the organisation's id, read with a pass key: owners and
administrators do not see it through their role.
"""

from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import registry
from src.auth.models import User
from src.exceptions import AppException
from src.organisations import grants
from src.organisations import service as org_service

from .models import AccessPass, PassConditions, PassLevel, VisitorPass

SUBJECT = "passes"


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
        permission_key="passes.history.read",
    )


def register() -> None:
    registry.register_entity(SUBJECT, _may_read)
    for model, record_type, exclude in (
        (
            AccessPass,
            "access_pass",
            (
                "applicant_id",
                "applicant_name",
                "phone",
                "company",
                "note",
                "reason",
                "conditions_version",
                "issued_by",
                "number",
                "level",
                "level_code",
            ),
        ),
        (VisitorPass, "visitor_pass", ("visitor", "host", "escort", "company")),
        (PassLevel, "pass_level", ("code",)),
        (PassConditions, "pass_conditions", ("text",)),
    ):
        registry.track(
            model,
            record_type=record_type,
            entity_type=SUBJECT,
            entity_id_attr="organisation_id",
            exclude=exclude,
            without_values=("label",) if model is PassLevel else (),
        )
