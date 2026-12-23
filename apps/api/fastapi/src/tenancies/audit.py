"""Audit that contacts, notes and signatures changed, never what they say."""

from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import registry
from src.auth.models import User
from src.organisations import grants, service
from src.organisations.models import OrganisationStatus

from . import models


async def can_read(session: AsyncSession, actor: User, entity_id: str) -> bool:
    member = await service.find_membership(
        session, user_id=actor.id, organisation_id=entity_id
    )
    if not member or member.organisation.status != OrganisationStatus.ACTIVE.value:
        return False
    return "tenancies.leases.read" in await grants.effective_keys(
        session, membership=member.membership
    )


def register() -> None:
    registry.register_entity("tenancies", can_read)
    for model in (
        models.Unit,
        models.Tenant,
        models.Tenancy,
        models.TenancyDocument,
        models.HandoverTemplate,
        models.Handover,
        models.IssuedItem,
    ):
        registry.track(
            model,
            record_type=f"tenancy_{model.__tablename__}",
            entity_type="tenancies",
            entity_id_attr="organisation_id",
            exclude=(
                "contacts",
                "officer",
                "representative",
                "issued_to",
                "lines",
                "end_reason",
            ),
        )
