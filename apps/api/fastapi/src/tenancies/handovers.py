"""Immutable templates. Move-out starts with the signed move-in inventory."""

import uuid
from collections.abc import Sequence

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.exceptions import AppValidationError
from src.pagination import PaginationParams
from src.utils.datetime import utc_now

from . import schemas, service
from .exceptions import TenancyConflict
from .models import Handover, HandoverTemplate, Tenancy, TenancyHandoverKind


async def create_template(
    session: AsyncSession, org: str, data: schemas.TenancyTemplateCreate
) -> HandoverTemplate:
    template = HandoverTemplate(organisation_id=org, **data.model_dump())
    session.add(template)
    await session.flush()
    return template


async def templates(
    session: AsyncSession, org: str, pagination: PaginationParams
) -> tuple[Sequence[HandoverTemplate], int]:
    query = select(HandoverTemplate).where(HandoverTemplate.organisation_id == org)
    return await service.page(
        session, query.order_by(HandoverTemplate.name, HandoverTemplate.id), pagination
    )


async def for_lease(
    session: AsyncSession, org: str, tenancy_id: uuid.UUID
) -> Sequence[Handover]:
    await service.get(session, Tenancy, org, tenancy_id)
    return (
        await session.scalars(
            select(Handover)
            .where(Handover.organisation_id == org, Handover.tenancy_id == tenancy_id)
            .order_by(Handover.kind)
        )
    ).all()


async def start(
    session: AsyncSession, org: str, data: schemas.TenancyHandoverCreate
) -> Handover:
    await service.current_lease(session, org, data.tenancy_id)
    existing = await for_lease(session, org, data.tenancy_id)
    if any(row.kind == data.kind.value for row in existing):
        raise TenancyConflict("This check already exists")
    if data.kind is TenancyHandoverKind.IN:
        if data.template_id is None:
            raise AppValidationError("Choose a move-in template")
        template = await service.get(session, HandoverTemplate, org, data.template_id)
        template_id = template.id
        lines = template.lines
    else:
        if data.template_id is not None:
            raise AppValidationError("Move-out uses the move-in template")
        if not existing or existing[0].signed_at is None:
            raise TenancyConflict("Sign the move-in check first")
        template_id = existing[0].template_id
        lines = [
            {
                "area": line["area"],
                "item": line["item"],
                "previous_condition": line["condition"],
                "previous_note": line.get("note"),
            }
            for line in existing[0].lines
        ]
    check = Handover(
        organisation_id=org,
        tenancy_id=data.tenancy_id,
        kind=data.kind.value,
        template_id=template_id,
        lines=lines,
    )
    session.add(check)
    await session.flush()
    return check


async def _editable(session: AsyncSession, org: str, check_id: uuid.UUID) -> Handover:
    check = await service.get(session, Handover, org, check_id)
    await service.current_lease(session, org, check.tenancy_id)
    check = await service.get(session, Handover, org, check_id, lock=True)
    if check.signed_at is not None:
        raise TenancyConflict("A signed check cannot change")
    return check


async def record(
    session: AsyncSession,
    org: str,
    check_id: uuid.UUID,
    data: schemas.TenancyHandoverUpdate,
) -> Handover:
    check = await _editable(session, org, check_id)
    if [(r.area, r.item) for r in data.lines] != [
        (line["area"], line["item"]) for line in check.lines
    ]:
        raise AppValidationError("Return every item in template order")
    check.lines = [
        {**line, "condition": reading.condition, "note": reading.note}
        for line, reading in zip(check.lines, data.lines, strict=True)
    ]
    await session.flush()
    return check


async def sign(
    session: AsyncSession,
    org: str,
    check_id: uuid.UUID,
    data: schemas.TenancySignatures,
) -> Handover:
    check = await _editable(session, org, check_id)
    if any(not line.get("condition") for line in check.lines):
        raise TenancyConflict("Record the condition of every item before signing")
    check.officer = data.officer
    check.representative = data.representative
    check.signed_at = utc_now()
    await session.flush()
    return check
