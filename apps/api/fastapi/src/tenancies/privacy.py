"""One contact person's data: export, and removal when their account is deleted.

Contacts have no account link, so a person is found by email, and by typed name once
the contact entry is gone. Names on a confirmed handover or an item line stay: they are
the organisation's evidence of who was there.
"""

import uuid
from collections.abc import Sequence

from sqlalchemy import ColumnElement, cast, func, or_, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.auth.account_deletion import AccountDeletion
from src.auth.models import User
from src.utils.email_hash import normalise_email

from . import schemas, service
from .models import Handover, IssuedItem, Tenancy, Tenant


def _in_handover(names: set[str]) -> ColumnElement[bool]:
    return or_(
        func.lower(Handover.officer).in_(names),
        func.lower(Handover.representative).in_(names),
    )


def _has_contact(address: str) -> ColumnElement[bool]:
    return cast(Tenant.contacts, JSONB).contains([{"email": address}])


def _names_person(org: str, name: str) -> ColumnElement[bool]:
    """A hand-over or an item of one of the company's tenancies carries the name."""
    return Tenant.id.in_(
        select(Tenancy.tenant_id).where(
            Tenancy.organisation_id == org,
            or_(
                select(Handover.id)
                .where(Handover.tenancy_id == Tenancy.id, _in_handover({name}))
                .exists(),
                select(IssuedItem.id)
                .where(
                    IssuedItem.tenancy_id == Tenancy.id,
                    func.lower(IssuedItem.issued_to) == name,
                )
                .exists(),
            ),
        )
    )


async def _tenants(
    session: AsyncSession, *where: ColumnElement[bool]
) -> Sequence[Tenant]:
    query = select(Tenant).where(*where)
    return (
        await session.scalars(
            query.order_by(Tenant.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).all()


async def export_person(
    session: AsyncSession,
    org: str,
    person: schemas.TenancyPersonLookup,
    *,
    actor_id: uuid.UUID,
) -> schemas.TenancyPersonExport:
    address = normalise_email(person.email)
    typed = {person.name.lower()} if person.name else set()
    found = or_(_has_contact(address), *(_names_person(org, name) for name in typed))
    records = []
    for tenant in await _tenants(session, Tenant.organisation_id == org, found):
        contacts = [c for c in tenant.contacts if c["email"] == address]
        names = typed | {(c["name"] or "").lower() for c in contacts}
        leases = select(Tenancy.id).where(
            Tenancy.organisation_id == org, Tenancy.tenant_id == tenant.id
        )
        handovers = await session.scalars(
            select(Handover.confirmed_at)
            .where(
                Handover.organisation_id == org,
                Handover.tenancy_id.in_(leases),
                _in_handover(names),
            )
            .order_by(Handover.confirmed_at)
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
                handovers=[at for at in handovers if at is not None],
                items=[
                    schemas.TenancyItemPublic.model_validate(i, from_attributes=True)
                    for i in items
                ],
            )
        )
    audit_service.stage_entry(
        session,
        entity_type="tenancy_person",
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
    for tenant in await _tenants(session, _has_contact(address)):
        await service.set_contacts(
            session, tenant, [c for c in tenant.contacts if c["email"] != address]
        )
