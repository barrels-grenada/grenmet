"""Shared request receipts and scoped reads."""

from uuid import UUID, uuid4

from sqlalchemy import Select, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit
from src.exceptions import NotFoundError
from src.idempotency import hash_request
from src.models import BaseModel
from src.organisations.dependencies import OrgContext
from src.pagination import PaginatedResponse, PaginationParams

from . import models as m
from . import schemas as s
from .transitions import Conflict


async def claim(
    session: AsyncSession, org: OrgContext, action: str, target: UUID, body: s.Phone
) -> tuple[m.PhoneRequest, bool]:
    """Reserve across every phone action. Keep a reference, never a second copy of personal data."""
    audit.set_actor(session, org.user.id)
    digest = hash_request(
        [org.user.id, action, target, body.model_dump(exclude_unset=True)]
    )
    receipt = m.PhoneRequest(
        organisation_id=org.organisation_id,
        client_key=body.client_key,
        request_hash=digest,
        result_id=uuid4(),
    )
    try:
        async with session.begin_nested():
            session.add(receipt)
            await session.flush()
    except IntegrityError:
        previous = await session.get(
            m.PhoneRequest, (org.organisation_id, body.client_key)
        )
        if previous is None:
            raise
        if previous.request_hash != digest:
            raise Conflict("This client key was used for another request") from None
        return previous, False
    return receipt, True


async def get[
    T: (m.Key, m.Vehicle, m.Defect, m.KeyEvent, m.VehicleEvent, m.VehicleCheck)
](
    session: AsyncSession,
    model: type[T],
    organisation_id: str,
    item_id: UUID,
    *,
    lock: bool = False,
) -> T:
    query = select(model).where(
        model.organisation_id == organisation_id, model.id == item_id
    )
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    row = await session.scalar(query)
    if row is None:
        raise NotFoundError()
    return row


async def page[T, P: BaseModel](
    session: AsyncSession,
    query: Select[tuple[T]],
    paging: PaginationParams,
    schema: type[P],
) -> PaginatedResponse[P]:
    count = await session.scalar(
        select(func.count()).select_from(query.order_by(None).subquery())
    )
    rows = await session.scalars(query.offset(paging.skip).limit(paging.size))
    return PaginatedResponse(
        data=[schema.model_validate(row) for row in rows],
        count=count or 0,
        page=paging.page,
        size=paging.size,
    )


async def register(
    session: AsyncSession, org: OrgContext, row: m.Key | m.Vehicle
) -> None:
    audit.set_actor(session, org.user.id)
    session.add(row)
    try:
        await session.flush()
    except IntegrityError:
        raise Conflict("Number in use. Give every copy its own number.") from None
