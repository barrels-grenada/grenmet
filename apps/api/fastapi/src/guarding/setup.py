"""Posts and patrols: what an airport's security manager writes down once.

Names only. How a place is guarded, and where it is weak, is not asked for anywhere.
"""

import uuid

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.utils.datetime import utc_now

from . import places
from . import schemas as s
from .exceptions import GuardingConflictError, GuardingNotFoundError
from .models import Patrol, Post

CHANGED = "Somebody changed this after you opened the page. Read it again first."


async def read(session: AsyncSession, organisation_id: str) -> s.GuardingSetup:
    posts = await session.scalars(
        select(Post)
        .where(Post.organisation_id == organisation_id)
        .order_by(Post.airport, Post.name, Post.id)
    )
    patrols = await session.scalars(
        select(Patrol)
        .where(Patrol.organisation_id == organisation_id)
        .order_by(Patrol.airport, Patrol.name, Patrol.id)
    )
    return s.GuardingSetup(
        staff=await places.staff(session, organisation_id),
        posts=[
            s.GuardPostPublic.model_validate(p, from_attributes=True) for p in posts
        ],
        patrols=[
            s.GuardPatrolPublic.model_validate(p, from_attributes=True) for p in patrols
        ],
    )


async def find[T: (Post, Patrol)](
    session: AsyncSession,
    model: type[T],
    organisation_id: str,
    row_id: uuid.UUID,
    *,
    lock: bool = False,
) -> T:
    query = select(model).where(
        model.organisation_id == organisation_id, model.id == row_id
    )
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    row = await session.scalar(query)
    if row is None:
        raise GuardingNotFoundError(model.__name__)
    return row


async def _save(session: AsyncSession, row: Post | Patrol) -> None:
    """The name is taken once for each airport, by the database."""
    try:
        async with session.begin_nested():
            session.add(row)
            await session.flush()
    except IntegrityError as error:
        raise GuardingConflictError(
            "This name is taken at this airport. A name taken out of use counts too: "
            "put it back instead."
        ) from error


async def add(
    session: AsyncSession,
    organisation_id: str,
    payload: s.GuardPostCreate | s.GuardPatrolCreate,
) -> Post | Patrol:
    model = Patrol if isinstance(payload, s.GuardPatrolCreate) else Post
    row = model(organisation_id=organisation_id, **payload.model_dump())
    await _save(session, row)
    return row


async def change(
    session: AsyncSession,
    organisation_id: str,
    row_id: uuid.UUID,
    payload: s.GuardPostUpdate | s.GuardPatrolUpdate,
) -> Post | Patrol:
    row: Post | Patrol = (
        await find(session, Patrol, organisation_id, row_id, lock=True)
        if isinstance(payload, s.GuardPatrolUpdate)
        else await find(session, Post, organisation_id, row_id, lock=True)
    )
    if row.revision != payload.revision:
        raise GuardingConflictError(CHANGED)
    values = payload.model_dump(exclude={"revision", "archived"})
    async with session.begin_nested():
        for name, value in values.items():
            setattr(row, name, value)
        if payload.archived != (row.archived_at is not None):
            row.archived_at = utc_now() if payload.archived else None
        row.revision += 1
        try:
            await session.flush()
        except IntegrityError as error:
            raise GuardingConflictError(
                "This name is taken at this airport."
            ) from error
    return row
