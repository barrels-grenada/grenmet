"""Audit that contacts, notes and names changed, never what they say.

Each kind of record is its own history subject (the id is the organisation's), read
with the same key as the record itself. ``tenancy_contacts`` and ``tenancy_person``
rows are staged by ``service.set_contacts`` and ``privacy.export_person``.
"""

from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import registry
from src.auth.models import User
from src.organisations import grants, service
from src.organisations.models import OrganisationStatus

from . import models

#: History subject and record type -> the key that reads it.
READ_KEYS = {
    "tenancy_unit": "tenancies.units.read",
    "tenancy_tenant": "tenancies.tenants.read",
    "tenancy_contacts": "tenancies.contacts.read",
    "tenancy_tenancy": "tenancies.leases.read",
    "tenancy_document": "tenancies.documents.read",
    "tenancy_template": "tenancies.templates.read",
    "tenancy_handover": "tenancies.handovers.read",
    "tenancy_issued_item": "tenancies.items.read",
    "tenancy_person": "tenancies.people.export",
}


def _reader(key: str) -> registry.ReadCheck:
    async def can_read(session: AsyncSession, actor: User, entity_id: str) -> bool:
        member = await service.find_membership(
            session, user_id=actor.id, organisation_id=entity_id
        )
        if not member or member.organisation.status != OrganisationStatus.ACTIVE.value:
            return False
        return key in await grants.effective_keys(session, membership=member.membership)

    return can_read


_CHECKS = {subject: _reader(key) for subject, key in READ_KEYS.items()}


def register() -> None:
    for subject, check in _CHECKS.items():
        registry.register_entity(subject, check)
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
            entity_id_attr="organisation_id",
            exclude=(
                "contacts",
                "contact_revision",
                "officer",
                "representative",
                "issued_to",
                "lines",
                "end_reason",
                "withdrawn_reason",
                "lost_reason",
            ),
        )
