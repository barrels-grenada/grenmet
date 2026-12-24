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
from src.utils.datetime import utc_now

from . import models as m
from . import people
from . import schemas as s
from .transitions import Conflict

#: One answer for a missing record and for one of another organisation.
NOT_FOUND = "This is not in your organisation. Go back to the list and open it again."


async def claim(
    session: AsyncSession,
    org: OrgContext,
    action: str,
    target: UUID,
    body: s.Phone | s.OfferReply,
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
        created_at=utc_now(),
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
            raise Conflict(
                "This step was sent before with other content. Open the page again and repeat it."
            ) from None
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
        raise NotFoundError(NOT_FOUND)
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
    data = [schema.model_validate(row) for row in rows]
    await people.fill_names(session, data)
    return PaginatedResponse(
        data=data,
        count=count or 0,
        page=paging.page,
        size=paging.size,
    )


#: The details of a key or a vehicle as its page names them.
FIELD_WORDS = {
    "asset_code": "the asset code",
    "home_place": "where it belongs",
    "insurance_until": "the insurance date",
    "licence_until": "the licence date",
    "name": "the name",
    "note": "the note",
    "opens": "what it opens",
    "registration": "the registration",
    "service_due_on": "the service date",
    "vehicle_id": "its vehicle",
}


def refuse_overtaken(fields: list[str], what: str) -> None:
    if fields:
        raise Conflict(
            f"Somebody else changed {' and '.join(FIELD_WORDS[one] for one in fields)} meanwhile. "
            f"Nothing was saved. Open the {what} again to see what stands there now."
        )


async def register(
    session: AsyncSession, org: OrgContext, row: m.Key | m.Vehicle
) -> None:
    audit.set_actor(session, org.user.id)
    session.add(row)
    try:
        await session.flush()
    except IntegrityError:
        raise Conflict(
            "This number is taken, maybe by a retired one. Give every copy its own number."
        ) from None
