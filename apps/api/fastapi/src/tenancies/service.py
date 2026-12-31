"""Property records. Lock the tenancy before changing its state or any child."""

import logging
import uuid
from collections.abc import Sequence
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

from sqlalchemy import ColumnElement, Select, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src import seen
from src.audit import service as audit_service
from src.exceptions import AppValidationError, NotFoundError
from src.models import BaseModel
from src.pagination import PaginationParams
from src.storage import uploads
from src.utils.datetime import utc_now
from src.utils.timezones import local_today

from . import events, schemas, transitions
from .exceptions import TenancyConflict
from .models import (
    OCCUPYING,
    Handover,
    HandoverTemplate,
    IssuedItem,
    Tenancy,
    TenancyDocument,
    TenancyDocumentKind,
    TenancyStatus,
    Tenant,
    Unit,
)
from .register import KEY_HANDED_OUT, KEY_TAKEN_BACK

logger = logging.getLogger(__name__)

#: Insurance is renewed yearly. A later date is a typing mistake that would keep the
#: reminders silent for years.
INSURANCE_YEARS = 5
#: One text for a record that does not exist and for one of another organisation.
NOT_FOUND = "This record was not found. Go back to the list and open it again"

#: A tenancy with its unit's code and name and its tenant's company name, and
#: whether it is insured today.
type LeaseRow = tuple[Tenancy, str, str, str, bool]


async def get[
    T: (
        Unit,
        Tenant,
        Tenancy,
        TenancyDocument,
        HandoverTemplate,
        Handover,
        IssuedItem,
    )
](
    session: AsyncSession,
    model: type[T],
    org: str,
    record_id: uuid.UUID,
    *,
    lock: bool = False,
) -> T:
    query = select(model).where(model.organisation_id == org, model.id == record_id)
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    row = await session.scalar(query)
    if row is None:
        raise NotFoundError(NOT_FOUND)
    return row


async def page[T](
    session: AsyncSession, query: Select[tuple[T]], pagination: PaginationParams
) -> tuple[Sequence[T], int]:
    count = await session.scalar(
        select(func.count()).select_from(query.order_by(None).subquery())
    )
    rows = await session.scalars(query.offset(pagination.skip).limit(pagination.limit))
    return rows.all(), count or 0


async def units(
    session: AsyncSession,
    org: str,
    pagination: PaginationParams,
    q: str | None,
    *,
    unit_id: uuid.UUID | None = None,
) -> tuple[list[tuple[Unit, str | None]], int]:
    today = local_today()
    query = (
        select(Unit, Tenant.company_name)
        .outerjoin(
            Tenancy,
            (Tenancy.unit_id == Unit.id)
            & (Tenancy.organisation_id == org)
            & Tenancy.status.in_(OCCUPYING)
            & (Tenancy.start_date <= today)
            & (Tenancy.end_date > today),
        )
        .outerjoin(
            Tenant, (Tenant.id == Tenancy.tenant_id) & (Tenant.organisation_id == org)
        )
        .where(Unit.organisation_id == org)
    )
    if unit_id is not None:
        query = query.where(Unit.id == unit_id)
    if q:
        query = query.where(
            or_(
                *(
                    col.icontains(q, autoescape=True)
                    for col in (
                        Unit.code,
                        Unit.name,
                        Unit.site,
                        Unit.place,
                        Tenant.company_name,
                    )
                )
            )
        )
    count = await session.scalar(select(func.count()).select_from(query.subquery()))
    rows = await session.execute(
        query.order_by(Unit.code).offset(pagination.skip).limit(pagination.limit)
    )
    return [(unit, name) for unit, name in rows], count or 0


async def save_unit(
    session: AsyncSession,
    org: str,
    data: schemas.TenancyUnitInput,
    unit: Unit | None = None,
) -> Unit:
    unit = unit or Unit(organisation_id=org)
    unit.code = data.code.upper()
    unit.name, unit.kind = data.name, data.kind.value
    unit.site, unit.place = data.site, data.place
    unit.size_m2 = Decimal(str(data.size_m2)) if data.size_m2 is not None else None
    unit.in_use = data.in_use
    session.add(unit)
    try:
        await session.flush()
    except IntegrityError as exc:
        if getattr(exc.orig, "sqlstate", None) != "23505":
            raise
        raise TenancyConflict(
            "Another unit has this code. Choose a different code"
        ) from exc
    return unit


#: The details of a unit or a company as their pages name them.
FIELD_WORDS = {
    "active": "whether it is active",
    "activity": "the activity",
    "code": "the code",
    "company_name": "the name",
    "in_use": "whether it is in use",
    "kind": "the kind",
    "name": "the name",
    "place": "the place",
    "site": "the site",
    "size_m2": "the size",
}


def _merged(
    now: BaseModel, shown: BaseModel | None, wanted: dict[str, Any]
) -> dict[str, Any]:
    """The record with the person's own changes. Other fields stay as they are now."""
    if shown is None:
        return wanted
    before = now.model_dump()
    overtaken = seen.overtaken(before, shown.model_dump(), wanted)
    if overtaken:
        fields = " and ".join(FIELD_WORDS[field] for field in overtaken)
        raise TenancyConflict(
            f"Somebody else changed {fields} meanwhile. Nothing was saved. "
            "Open the page again to see what stands there now"
        )
    return before | seen.changes(before, shown.model_dump(), wanted)


async def update_unit(
    session: AsyncSession, org: str, unit_id: uuid.UUID, data: schemas.TenancyUnitUpdate
) -> Unit:
    unit = await get(session, Unit, org, unit_id, lock=True)
    now = schemas.TenancyUnitInput.model_validate(unit, from_attributes=True)
    # A code is kept in capitals, however it was typed.
    wanted = data.model_dump(exclude={"seen"}) | {"code": data.code.upper()}
    return await save_unit(
        session,
        org,
        schemas.TenancyUnitInput(**_merged(now, data.seen, wanted)),
        unit,
    )


async def delete_unit(session: AsyncSession, org: str, unit_id: uuid.UUID) -> None:
    unit = await get(session, Unit, org, unit_id, lock=True)
    if await session.scalar(
        select(Tenancy.id)
        .where(Tenancy.organisation_id == org, Tenancy.unit_id == unit.id)
        .limit(1)
    ):
        raise TenancyConflict(
            'This unit has a tenancy or a draft, so its record stays. Switch off "in use" instead'
        )
    await session.delete(unit)
    await session.flush()


async def tenants(
    session: AsyncSession,
    org: str,
    pagination: PaginationParams,
    q: str | None,
    *,
    tenant_id: uuid.UUID | None = None,
) -> tuple[Sequence[Tenant], int]:
    query = select(Tenant).where(Tenant.organisation_id == org)
    if tenant_id is not None:
        query = query.where(Tenant.id == tenant_id)
    if q:
        query = query.where(
            or_(
                Tenant.company_name.icontains(q, autoescape=True),
                Tenant.activity.icontains(q, autoescape=True),
            )
        )
    return await page(
        session, query.order_by(Tenant.company_name, Tenant.id), pagination
    )


async def save_tenant(
    session: AsyncSession,
    org: str,
    data: schemas.TenancyTenantInput,
    tenant: Tenant | None = None,
) -> Tenant:
    """The company itself. Contacts have their own routes and keys."""
    tenant = tenant or Tenant(organisation_id=org, contacts=[])
    tenant.company_name, tenant.activity = data.company_name, data.activity
    tenant.active = data.active
    session.add(tenant)
    await session.flush()
    return tenant


async def update_tenant(
    session: AsyncSession,
    org: str,
    tenant_id: uuid.UUID,
    data: schemas.TenancyTenantUpdate,
) -> Tenant:
    tenant = await get(session, Tenant, org, tenant_id, lock=True)
    now = schemas.TenancyTenantInput.model_validate(tenant, from_attributes=True)
    merged = _merged(now, data.seen, data.model_dump(exclude={"seen"}))
    return await save_tenant(session, org, schemas.TenancyTenantInput(**merged), tenant)


async def set_contacts(
    session: AsyncSession, tenant: Tenant, contacts: list[dict[str, str | None]]
) -> None:
    """Every change of contacts comes through here. The caller holds the row lock.

    History gets its own subject, so it needs the contact key, and says only that the
    list changed."""
    if tenant.contacts == contacts:
        return
    before = tenant.contact_revision
    tenant.contacts = contacts
    tenant.contact_revision = before + 1
    await audit_service.record_change(
        session,
        entity_type="tenancy_contacts",
        entity_id=tenant.organisation_id,
        record_type="tenancy_contacts",
        record_id=str(tenant.id),
        action="update",
        changes={"contact_revision": (before, before + 1)},
        organisation_id=tenant.organisation_id,
    )
    await session.flush()


async def save_contacts(
    session: AsyncSession, org: str, tenant_id: uuid.UUID, data: schemas.TenancyContacts
) -> Tenant:
    tenant = await get(session, Tenant, org, tenant_id, lock=True)
    if data.revision != tenant.contact_revision:
        # Also after an account deletion: an old form must not bring a person back.
        raise TenancyConflict(
            "The contacts changed after you opened them. Load them again and repeat your change"
        )
    await set_contacts(
        session, tenant, [c.model_dump(mode="json") for c in data.contacts]
    )
    return tenant


def _insured(org: str) -> ColumnElement[bool]:
    return (
        select(TenancyDocument.id)
        .where(
            TenancyDocument.organisation_id == org,
            TenancyDocument.tenancy_id == Tenancy.id,
            TenancyDocument.kind == TenancyDocumentKind.INSURANCE.value,
            TenancyDocument.expiry_date >= local_today(),
            TenancyDocument.withdrawn_at.is_(None),
        )
        .exists()
    )


def _listing(org: str) -> Select[tuple[Tenancy, str, str, str, bool]]:
    return (
        select(Tenancy, Unit.code, Unit.name, Tenant.company_name, _insured(org))
        .join(Unit, (Unit.id == Tenancy.unit_id) & (Unit.organisation_id == org))
        .join(
            Tenant, (Tenant.id == Tenancy.tenant_id) & (Tenant.organisation_id == org)
        )
        .where(Tenancy.organisation_id == org)
    )


async def lease(session: AsyncSession, org: str, tenancy_id: uuid.UUID) -> LeaseRow:
    row = (
        await session.execute(_listing(org).where(Tenancy.id == tenancy_id))
    ).one_or_none()
    if row is None:
        raise NotFoundError(NOT_FOUND)
    return row[0], row[1], row[2], row[3], row[4]


async def leases(
    session: AsyncSession,
    org: str,
    pagination: PaginationParams,
    q: str | None,
    state: TenancyStatus | None,
    ending_in_days: int | None,
    uninsured: bool,
) -> tuple[list[LeaseRow], int]:
    today = local_today()
    query = _listing(org)
    if q:
        query = query.where(
            or_(
                Unit.code.icontains(q, autoescape=True),
                Unit.name.icontains(q, autoescape=True),
                Tenant.company_name.icontains(q, autoescape=True),
            )
        )
    if state is not None:
        query = query.where(Tenancy.status == state.value)
    if ending_in_days is not None or uninsured:
        query = query.where(Tenancy.status.in_(OCCUPYING))
    if ending_in_days is not None:
        # No lower bound: a tenancy nobody closed on its end date is the most urgent.
        query = query.where(Tenancy.end_date <= today + timedelta(days=ending_in_days))
    if uninsured:
        query = query.where(~_insured(org))
    count = await session.scalar(
        select(func.count()).select_from(query.with_only_columns(Tenancy.id).subquery())
    )
    rows = await session.execute(
        query.order_by(Tenancy.end_date, Tenancy.id)
        .offset(pagination.skip)
        .limit(pagination.limit)
    )
    return [(row[0], row[1], row[2], row[3], row[4]) for row in rows], count or 0


async def create_lease(
    session: AsyncSession, org: str, data: schemas.TenancyCreate
) -> Tenancy:
    await get(session, Unit, org, data.unit_id, lock=True)
    await get(session, Tenant, org, data.tenant_id)
    lease = Tenancy(organisation_id=org, **data.model_dump())
    session.add(lease)
    await session.flush()
    return lease


async def move(
    session: AsyncSession,
    org: str,
    tenancy_id: uuid.UUID,
    target: TenancyStatus,
    reason: str | None = None,
) -> Tenancy:
    lease = await get(session, Tenancy, org, tenancy_id, lock=True)
    transitions.check_move(lease, target)
    if target is TenancyStatus.ACTIVE:
        if lease.end_date <= local_today():
            raise TenancyConflict(
                "The period of this draft is already over. Draft a new tenancy with the right dates"
            )
        unit = await get(session, Unit, org, lease.unit_id, lock=True)
        tenant = await get(session, Tenant, org, lease.tenant_id, lock=True)
        if not unit.in_use:
            raise TenancyConflict(
                "This unit is not in use. Switch it on in the unit register first"
            )
        if not tenant.active:
            raise TenancyConflict(
                "This company is not active. Switch it on in the company register first"
            )
    if target is TenancyStatus.ENDED and not reason:
        outstanding = await session.scalar(
            select(IssuedItem.id)
            .where(
                IssuedItem.organisation_id == org,
                IssuedItem.tenancy_id == lease.id,
                *OUT,
            )
            .limit(1)
        )
        if outstanding:
            raise TenancyConflict(
                "Keys or equipment are still out. Take them back or record them as lost, or give a reason"
            )
    transitions.move_tenancy(lease, target)
    if target is TenancyStatus.ENDED:
        lease.end_reason = reason
        lease.ended_on = local_today()
    try:
        await session.flush()
    except IntegrityError as exc:
        if getattr(exc.orig, "sqlstate", None) != "23P01":
            raise
        raise TenancyConflict(
            "Another tenancy of this unit covers these dates. Choose other dates or end the other tenancy first"
        ) from exc
    logger.info(
        "Tenancy status changed",
        extra={"organisation_id": org, "subject_id": str(lease.id)},
    )
    return lease


async def attach(
    session: AsyncSession,
    org: str,
    tenancy_id: uuid.UUID,
    data: schemas.TenancyDocumentCreate,
) -> TenancyDocument:
    lease = await get(session, Tenancy, org, tenancy_id, lock=True)
    if lease.status == TenancyStatus.ENDED.value:
        raise TenancyConflict(
            "This tenancy has ended, so its documents are closed. Add the document to the current tenancy"
        )
    if data.kind is TenancyDocumentKind.INSURANCE and data.expiry_date is not None:
        _check_insurance_end(data.expiry_date)
    if not await uploads.lock_usable(
        session, data.file_id, organisation_id=org, purpose="tenancy-document"
    ):
        raise AppValidationError(
            "The upload of this file is not finished. Upload it again and then add it"
        )
    document = TenancyDocument(
        organisation_id=org,
        tenancy_id=lease.id,
        file_id=data.file_id,
        kind=data.kind.value,
        expiry_date=data.expiry_date,
    )
    session.add(document)
    try:
        await session.flush()
    except IntegrityError as exc:
        if getattr(exc.orig, "sqlstate", None) != "23505":
            raise
        raise TenancyConflict(
            "This file is already a document of this tenancy. Withdraw it first to add it with other details"
        ) from exc
    return document


def _check_insurance_end(end: date) -> None:
    today = local_today()
    if (end.year, end.month, end.day) > (
        today.year + INSURANCE_YEARS,
        today.month,
        today.day,
    ):
        raise AppValidationError(
            f"This insurance end date is more than {INSURANCE_YEARS} years ahead. Check the year on the certificate"
        )


async def withdraw(
    session: AsyncSession,
    org: str,
    tenancy_id: uuid.UUID,
    document_id: uuid.UUID,
    reason: str,
) -> TenancyDocument:
    """The document stays on the list, marked as withdrawn, and counts for nothing."""
    await get(session, Tenancy, org, tenancy_id, lock=True)
    document = await get(session, TenancyDocument, org, document_id, lock=True)
    if document.tenancy_id != tenancy_id:
        raise NotFoundError(NOT_FOUND)
    if document.withdrawn_at is not None:
        raise TenancyConflict(
            "This document is already withdrawn. Load the list again to see it"
        )
    document.withdrawn_at, document.withdrawn_reason = utc_now(), reason
    await session.flush()
    return document


#: Neither back nor lost.
OUT = (IssuedItem.returned_at.is_(None), IssuedItem.lost_at.is_(None))


async def documents(
    session: AsyncSession, org: str, tenancy_id: uuid.UUID, pagination: PaginationParams
) -> tuple[Sequence[TenancyDocument], int]:
    await get(session, Tenancy, org, tenancy_id)
    query = select(TenancyDocument).where(
        TenancyDocument.organisation_id == org, TenancyDocument.tenancy_id == tenancy_id
    )
    return await page(
        session,
        query.order_by(TenancyDocument.created_at, TenancyDocument.id),
        pagination,
    )


async def current_lease(
    session: AsyncSession, org: str, tenancy_id: uuid.UUID
) -> Tenancy:
    lease = await get(session, Tenancy, org, tenancy_id, lock=True)
    if lease.status not in OCCUPYING:
        raise TenancyConflict(
            "This is only possible while a tenancy is active or ending. Start the tenancy first, or choose the current one"
        )
    return lease


async def issue_item(
    session: AsyncSession, org: str, data: schemas.TenancyItemCreate
) -> IssuedItem:
    await current_lease(session, org, data.tenancy_id)
    fields = data.model_dump(mode="json", exclude={"tenancy_id", "number"})
    item = IssuedItem(
        organisation_id=org,
        tenancy_id=data.tenancy_id,
        number=data.number.upper() if data.number else None,
        **fields,
    )
    session.add(item)
    try:
        await session.flush()
    except IntegrityError as exc:
        # The partial unique index decides, also between two requests at once.
        if getattr(exc.orig, "sqlstate", None) != "23505":
            raise
        raise TenancyConflict(
            "This number is already out or was lost. Take it back first, or use another number"
        ) from exc
    await events.publish_key(session, item, KEY_HANDED_OUT, item.issued_at)
    return item


async def _not_back(session: AsyncSession, org: str, item_id: uuid.UUID) -> IssuedItem:
    item = await get(session, IssuedItem, org, item_id)
    await get(session, Tenancy, org, item.tenancy_id, lock=True)
    item = await get(session, IssuedItem, org, item_id, lock=True)
    if item.returned_at is not None:
        raise TenancyConflict(
            "This was already taken back. Load the list again to see when"
        )
    return item


async def lose_item(
    session: AsyncSession, org: str, item_id: uuid.UUID, reason: str
) -> IssuedItem:
    """A lost key never came back: no event, and its number stays taken. A key that
    turns up later is taken back as usual."""
    item = await _not_back(session, org, item_id)
    if item.lost_at is not None:
        raise TenancyConflict(
            "This is already recorded as lost. Take it back if it was found"
        )
    item.lost_at, item.lost_reason = utc_now(), reason
    await session.flush()
    return item


async def return_item(
    session: AsyncSession, org: str, item_id: uuid.UUID
) -> IssuedItem:
    item = await _not_back(session, org, item_id)
    item.returned_at = utc_now()
    await session.flush()
    await events.publish_key(session, item, KEY_TAKEN_BACK, item.returned_at)
    return item


async def items(
    session: AsyncSession,
    org: str,
    tenancy_id: uuid.UUID,
    pagination: PaginationParams,
    outstanding: bool,
) -> tuple[Sequence[IssuedItem], int]:
    await get(session, Tenancy, org, tenancy_id)
    query = select(IssuedItem).where(
        IssuedItem.organisation_id == org, IssuedItem.tenancy_id == tenancy_id
    )
    if outstanding:
        query = query.where(*OUT)
    return await page(
        session, query.order_by(IssuedItem.issued_at, IssuedItem.id), pagination
    )
