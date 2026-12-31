"""Immutable templates. Move-out starts with the confirmed move-in inventory."""

import uuid
from collections.abc import Sequence

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import shown_names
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


async def shown(
    session: AsyncSession, checks: Sequence[Handover]
) -> list[schemas.TenancyHandoverPublic]:
    """Checks with the names of the accounts that recorded and confirmed them."""
    names = await shown_names.names_of(
        session,
        {who for c in checks for who in (c.recorded_by, c.confirmed_by) if who},
    )
    rows = []
    for check in checks:
        row = schemas.TenancyHandoverPublic.model_validate(check, from_attributes=True)
        if check.recorded_by:
            row.recorded_by_name = names.get(check.recorded_by)
        if check.confirmed_by:
            row.confirmed_by_name = names.get(check.confirmed_by)
        rows.append(row)
    return rows


async def start(
    session: AsyncSession, org: str, data: schemas.TenancyHandoverCreate
) -> Handover:
    await service.current_lease(session, org, data.tenancy_id)
    existing = await for_lease(session, org, data.tenancy_id)
    if any(row.kind == data.kind.value for row in existing):
        raise TenancyConflict(
            "This tenancy already has this check. Open it and continue there"
        )
    if data.kind is TenancyHandoverKind.IN:
        if data.template_id is None:
            raise AppValidationError("A move-in check needs a list. Choose one")
        template = await service.get(session, HandoverTemplate, org, data.template_id)
        template_id = template.id
        lines = template.lines
    else:
        if data.template_id is not None:
            raise AppValidationError(
                "A move-out check uses the list of the move-in check. Leave the list empty"
            )
        if not existing or existing[0].confirmed_at is None:
            raise TenancyConflict(
                "The move-in check is not confirmed yet. Confirm it first"
            )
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
    if check.confirmed_at is not None:
        raise TenancyConflict(
            "This check is confirmed and cannot change. Note differences in the move-out check"
        )
    return check


async def record(
    session: AsyncSession,
    org: str,
    check_id: uuid.UUID,
    data: schemas.TenancyHandoverUpdate,
    actor_id: uuid.UUID,
) -> Handover:
    check = await _editable(session, org, check_id)
    if "revision" in data.model_fields_set and check.revision != data.revision:
        raise TenancyConflict(
            "The conditions changed after you opened this check. Load it again and repeat your change"
        )
    if [(r.area, r.item) for r in data.lines] != [
        (line["area"], line["item"]) for line in check.lines
    ]:
        raise AppValidationError(
            "The lines do not match the list. Load the check again and fill in every line"
        )
    check.lines = [
        {**line, "condition": reading.condition, "note": reading.note}
        for line, reading in zip(check.lines, data.lines, strict=True)
    ]
    # The lines stay out of history; this says who saved them and when.
    check.revision += 1
    check.recorded_by = actor_id
    await session.flush()
    return check


async def confirm(
    session: AsyncSession,
    org: str,
    check_id: uuid.UUID,
    data: schemas.TenancyHandoverConfirm,
    actor_id: uuid.UUID,
) -> Handover:
    check = await _editable(session, org, check_id)
    if any(not line.get("condition") for line in check.lines):
        raise TenancyConflict(
            "Some conditions are missing. Record the condition of every item first"
        )
    if check.revision != data.revision:
        raise TenancyConflict(
            "The conditions changed after you opened this check. Read them again, then confirm"
        )
    if check.recorded_by == actor_id:
        raise TenancyConflict(
            "You recorded these conditions last. Ask a colleague to read and confirm them"
        )
    check.officer = data.officer
    check.representative = data.representative
    check.confirmed_at = utc_now()
    check.confirmed_by = actor_id
    await session.flush()
    return check
