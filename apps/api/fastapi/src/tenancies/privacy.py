"""One contact person's data: export, and removal when their account is deleted.

Contacts have no account link, so a person is found by email. Names on a signed
handover or an item receipt stay: they are the organisation's evidence of who signed.
"""

import uuid
from collections.abc import Sequence

from sqlalchemy import cast, func, or_, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.auth.account_deletion import AccountDeletion
from src.auth.models import User
from src.utils.email_hash import normalise_email

from . import schemas
from .models import Handover, IssuedItem, Tenancy, Tenant


async def _tenants_of(
    session: AsyncSession, email: str, org: str | None = None
) -> Sequence[Tenant]:
    query = select(Tenant).where(
        cast(Tenant.contacts, JSONB).contains([{"email": normalise_email(email)}])
    )
    if org is not None:
        query = query.where(Tenant.organisation_id == org)
    return (
        await session.scalars(
            query.order_by(Tenant.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).all()


async def export_person(
    session: AsyncSession, org: str, email: str, *, actor_id: uuid.UUID
) -> schemas.TenancyPersonExport:
    address = normalise_email(email)
    records = []
    for tenant in await _tenants_of(session, address, org):
        contacts = [c for c in tenant.contacts if c["email"] == address]
        names = {(c["name"] or "").lower() for c in contacts}
        leases = select(Tenancy.id).where(
            Tenancy.organisation_id == org, Tenancy.tenant_id == tenant.id
        )
        signed = await session.scalars(
            select(Handover.signed_at)
            .where(
                Handover.organisation_id == org,
                Handover.tenancy_id.in_(leases),
                or_(
                    func.lower(Handover.officer).in_(names),
                    func.lower(Handover.representative).in_(names),
                ),
            )
            .order_by(Handover.signed_at)
        )
        items = await session.scalars(
            select(IssuedItem)
            .where(
                IssuedItem.organisation_id == org,
                IssuedItem.tenancy_id.in_(leases),
                func.lower(IssuedItem.issued_to).in_(names),
            )
            .order_by(IssuedItem.issued_at, IssuedItem.id)
        )
        records.append(
            schemas.TenancyPersonRecord(
                company_name=tenant.company_name,
                contacts=[schemas.TenancyContact.model_validate(c) for c in contacts],
                signed_handovers=[at for at in signed if at is not None],
                items=[
                    schemas.TenancyItemPublic.model_validate(i, from_attributes=True)
                    for i in items
                ],
            )
        )
    audit_service.stage_entry(
        session,
        entity_type="tenancies",
        entity_id=org,
        record_type="tenancy_person",
        record_id=org,
        action="export",
        organisation_id=org,
        actor_user_id=actor_id,
        changes=[
            {"field": "tenants", "old": None, "new": len(records), "sensitive": False}
        ],
    )
    return schemas.TenancyPersonExport(records=records)


async def on_account_deleted(session: AsyncSession, deletion: AccountDeletion) -> None:
    """Remove the contact entries that carry the account's own address.

    Only a verified address counts. Otherwise somebody could open an account with a
    stranger's address and delete that person from an organisation's records."""
    row = (
        await session.execute(
            select(User.email, User.email_verified_at).where(
                User.id == deletion.user_id
            )
        )
    ).one_or_none()
    if row is None or row.email_verified_at is None:
        return
    address = normalise_email(row.email)
    for tenant in await _tenants_of(session, address):
        tenant.contacts = [c for c in tenant.contacts if c["email"] != address]
        tenant.contact_revision += 1
    await session.flush()
