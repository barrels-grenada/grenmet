"""Maintain the tenant projection even when fleet is disabled."""

from pydantic import Field, ValidationError
from sqlalchemy import ColumnElement, func, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from src.integration_events import IntegrationEvent
from src.models import BaseModel
from src.outbox import TerminalFailure

from . import notifications, schemas
from .models import Key, KeyWithTenant

OUT = "tenancies.key_handed_out"
BACK = "tenancies.key_taken_back"


class TenantKey(BaseModel):
    item_id: str = Field(min_length=1, max_length=100)
    number: schemas.Number
    tenancy_id: str = Field(min_length=1, max_length=100)
    at: schemas.Timestamp


def outstanding() -> ColumnElement[bool]:
    return (
        select(KeyWithTenant.item_id)
        .where(
            KeyWithTenant.organisation_id == Key.organisation_id,
            func.lower(KeyWithTenant.number) == func.lower(Key.number),
            KeyWithTenant.out_at.is_not(None),
            or_(
                KeyWithTenant.back_at.is_(None),
                KeyWithTenant.out_at > KeyWithTenant.back_at,
            ),
        )
        .exists()
    )


async def receive(session: AsyncSession, event: IntegrationEvent) -> None:
    org = event.organisation_id
    if not org or event.name not in (OUT, BACK):
        return
    try:
        body = TenantKey.model_validate(event.data.model_dump())
    except ValidationError:
        raise TerminalFailure("Invalid tenant key event") from None
    # Serialise with sign-out before publishing the projection.
    key = await session.scalar(
        select(Key)
        .where(
            Key.organisation_id == org,
            func.lower(Key.number) == func.lower(body.number),
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    await session.execute(
        insert(KeyWithTenant)
        .values(
            organisation_id=org,
            item_id=body.item_id,
            number=body.number,
            tenancy_id=body.tenancy_id,
        )
        .on_conflict_do_nothing()
    )
    row = await session.get(
        KeyWithTenant, (org, body.item_id), with_for_update=True, populate_existing=True
    )
    assert row is not None
    if event.name == BACK:
        if row.back_at is None or body.at > row.back_at:
            row.back_at = body.at
    elif row.out_at is None or body.at > row.out_at:
        row.out_at = body.at
        row.number = body.number
        row.tenancy_id = body.tenancy_id
        if (
            key
            and key.status == "out"
            and (row.back_at is None or row.back_at < body.at)
        ):
            _, officers, _ = await notifications.recipients(session, org)
            await notifications.bell(
                session, org, notifications.TENANT, key.number, officers, str(event.id)
            )
    await session.flush()
