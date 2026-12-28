"""Lost property that was found: storage, match, hand over, disposal (#1892)."""

from datetime import date, datetime

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.exceptions import AppValidationError
from src.organisations import grants
from src.organisations.dependencies import OrgContext
from src.utils.datetime import utc_now
from src.utils.timezones import local_today

from . import service, steps
from .exceptions import RequestConflictError, RequestNotFoundError
from .models import (
    FoundItem,
    FoundItemState,
    PropertyCategory,
    RequestKind,
    SenderRequest,
)
from .schemas import (
    FoundItemCreate,
    FoundItemHandOver,
    FoundItemPage,
    FoundItemPublic,
    FoundItemUnmatch,
    FoundItemUpdate,
)
from .transitions import is_closed, move_found_item

ADD_KEY = "requests.found_items.write"


def _shown(item: FoundItem, held: frozenset[str]) -> FoundItemPublic:
    return FoundItemPublic(
        id=item.id,
        reference=item.reference,
        category=PropertyCategory(item.category),
        description=item.description,
        found_on=item.found_on,
        place_found=item.place_found,
        airport=item.airport,
        storage_place=item.storage_place,
        state=FoundItemState(item.state),
        request_id=item.request_id,
        handed_over_to=item.handed_over_to,
        identity_checked=item.identity_checked,
        disposal_note=item.disposal_note,
        released_at=item.released_at,
        created_at=item.created_at,
        steps=steps.allowed_on_item(item, held),
    )


async def to_public(
    session: AsyncSession, context: OrgContext, item: FoundItem
) -> FoundItemPublic:
    held = await grants.effective_keys(session, membership=context.membership)
    return _shown(item, held)


async def find(
    session: AsyncSession, organisation_id: str, item_id: str, *, lock: bool = False
) -> FoundItem:
    statement = select(FoundItem).where(
        FoundItem.id == item_id, FoundItem.organisation_id == organisation_id
    )
    if lock:
        # Read again under the lock: the row may have been loaded before it.
        statement = statement.with_for_update().execution_options(
            populate_existing=True
        )
    item: FoundItem | None = await session.scalar(statement)
    if item is None:
        raise RequestNotFoundError("Found item")
    return item


async def list_items(
    session: AsyncSession,
    context: OrgContext,
    *,
    state: FoundItemState | None,
    category: PropertyCategory | None,
    found_from: date | None,
    skip: int,
    limit: int,
) -> FoundItemPage:
    where = [FoundItem.organisation_id == context.organisation_id]
    if state is not None:
        where.append(FoundItem.state == state.value)
    if category is not None:
        where.append(FoundItem.category == category.value)
    if found_from is not None:
        where.append(FoundItem.found_on >= found_from)
    count = await session.scalar(
        select(func.count()).select_from(FoundItem).where(*where)
    )
    rows = await session.scalars(
        select(FoundItem)
        .where(*where)
        .order_by(FoundItem.found_on.desc(), FoundItem.id)
        .offset(skip)
        .limit(limit)
    )
    held = await grants.effective_keys(session, membership=context.membership)
    return FoundItemPage(
        data=[_shown(row, held) for row in rows],
        count=count or 0,
        can_add=ADD_KEY in held,
    )


async def create(
    session: AsyncSession, context: OrgContext, body: FoundItemCreate
) -> FoundItem:
    if body.found_on > local_today():
        raise AppValidationError("The item cannot be found in the future")
    if body.airport is not None:
        settings = await service.get_settings(session, context.organisation_id)
        if body.airport not in settings.airports:
            raise AppValidationError("Choose one of the airports in the settings")
    item = FoundItem(
        organisation_id=context.organisation_id,
        category=body.category.value,
        description=body.description,
        found_on=body.found_on,
        place_found=body.place_found,
        airport=body.airport,
        storage_place=body.storage_place,
        recorded_by=context.user.id,
    )
    session.add(item)
    await session.flush()
    return item


def _require_held(item: FoundItem) -> None:
    if item.state not in (FoundItemState.STORED.value, FoundItemState.MATCHED.value):
        raise RequestConflictError("The item is no longer held")


async def update(
    session: AsyncSession, organisation_id: str, item_id: str, body: FoundItemUpdate
) -> FoundItem:
    item = await find(session, organisation_id, item_id, lock=True)
    _require_held(item)
    changes = body.model_dump(exclude_unset=True, exclude={"seen"})
    shown = body.seen.model_dump(exclude_unset=True) if body.seen else {}
    # The new value is there already when the same edit is sent again after a lost answer.
    if any(
        getattr(item, field) not in (shown[field], changes[field])
        for field in changes.keys() & shown
    ):
        raise RequestConflictError("The item changed after it was read")
    for field, value in changes.items():
        setattr(item, field, value)
    await session.flush()
    return item


async def match(
    session: AsyncSession, context: OrgContext, item_id: str, request_id: str
) -> FoundItem:
    # Request first, then item: the order privacy.py takes its locks in.
    request = await service.find(session, context, request_id, lock=True)
    item = await find(session, context.organisation_id, item_id, lock=True)
    if request.kind != RequestKind.LOST_PROPERTY.value:
        raise RequestConflictError("Only a lost property request can be matched")
    if is_closed(request):
        raise RequestConflictError("The request is closed")
    move_found_item(item, FoundItemState.MATCHED)
    item.request_id = request.id
    await session.flush()
    return item


def _require_match(item: FoundItem, shown: str | None) -> None:
    if item.request_id != shown:
        raise RequestConflictError("The match changed. Read the item again")


async def _find_with_request(
    session: AsyncSession, context: OrgContext, item_id: str
) -> tuple[FoundItem, datetime | None]:
    """The locked item, and when the details of the request it is matched to were removed.

    Request first, then item: the order ``match`` and privacy.py take their locks in."""
    matched_id = (await find(session, context.organisation_id, item_id)).request_id
    removed_at = await session.scalar(
        select(SenderRequest.contact_removed_at)
        .where(
            SenderRequest.id == matched_id,
            SenderRequest.organisation_id == context.organisation_id,
        )
        .with_for_update()
    )
    item = await find(session, context.organisation_id, item_id, lock=True)
    _require_match(item, matched_id)
    return item, removed_at


async def unmatch(
    session: AsyncSession,
    context: OrgContext,
    item_id: str,
    body: FoundItemUnmatch | None,
) -> FoundItem:
    item, _ = await _find_with_request(session, context, item_id)
    if body is not None:
        _require_match(item, body.matched_request_id)
    move_found_item(item, FoundItemState.STORED)
    item.request_id = None
    await session.flush()
    return item


async def hand_over(
    session: AsyncSession, context: OrgContext, item_id: str, body: FoundItemHandOver
) -> FoundItem:
    item, removed_at = await _find_with_request(session, context, item_id)
    if "matched_request_id" in body.model_fields_set:
        _require_match(item, body.matched_request_id)
    if body.origin_request_id is not None and body.origin_request_id != item.request_id:
        raise RequestConflictError(
            "This item is not matched to the request you opened it from"
        )
    move_found_item(item, FoundItemState.HANDED_OVER)
    # The sender's details were removed: their name must not come back here.
    item.handed_over_to = body.handed_over_to if removed_at is None else None
    item.identity_checked = True
    item.released_at = utc_now()
    item.released_by = context.user.id
    await session.flush()
    return item


async def dispose(
    session: AsyncSession, context: OrgContext, item_id: str, note: str
) -> FoundItem:
    item = await find(session, context.organisation_id, item_id, lock=True)
    move_found_item(item, FoundItemState.DISPOSED)
    item.disposal_note = note
    item.released_at = utc_now()
    item.released_by = context.user.id
    await session.flush()
    return item
