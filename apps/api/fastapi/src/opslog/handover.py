"""Shift handover (#1875). Service functions flush; routers commit.

The log has no shifts, so the person handing over states the period. An open
item is an entry someone marked for follow-up and nobody has closed. A handover
copies every open item of the log, and those closed inside the period, at the
moment it is made; the copy is never rewritten, and the acknowledgement is
written once. Open items stay on the entries, so each later handover lists them
again until they are closed, whether or not a shift handed over in between.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta

import sqlalchemy as sa
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.exceptions import AppValidationError
from src.utils.datetime import utc_now

from . import service
from .exceptions import OpsLogConflictError, OpsLogHandoverNotFoundError
from .models import OpsLogCategory, OpsLogComment, OpsLogEntry, OpsLogHandover
from .schemas import (
    OpsLogHandoverCreate,
    OpsLogHandoverItem,
    OpsLogHandoverUpdateLine,
)

MAX_PERIOD = timedelta(days=31)
#: Allowance for a client clock that runs a little ahead.
CLOCK_SKEW = timedelta(minutes=5)


@dataclass(frozen=True)
class HandoverView:
    handover: OpsLogHandover
    #: What the reader may see, private items filtered out.
    open_items: list[OpsLogHandoverItem]
    closed_items: list[OpsLogHandoverItem]
    open_items_since: int = 0


def _open_now(organisation_id: str, log_id: str) -> tuple[sa.ColumnElement[bool], ...]:
    return (
        OpsLogEntry.organisation_id == organisation_id,
        OpsLogEntry.log_id == log_id,
        OpsLogEntry.follow_up_at.is_not(None),
        OpsLogEntry.follow_up_closed_at.is_(None),
    )


async def set_follow_up(
    session: AsyncSession,
    *,
    organisation_id: str,
    entry_id: str,
    user: User,
    can_read_private: bool,
    open_item: bool,
) -> service.EntryView:
    """Mark an entry as an open item, or close it. Repeating a call changes
    nothing. The entry's text is untouched, so every edit rule allows it."""
    entry = await service.locked_entry(
        session,
        organisation_id=organisation_id,
        entry_id=entry_id,
        can_read_private=can_read_private,
    )
    await service.active_log(
        session, organisation_id=organisation_id, log_id=entry.log_id
    )
    is_open = entry.follow_up_at is not None and entry.follow_up_closed_at is None
    if open_item and not is_open:
        entry.follow_up_at = utc_now()
        entry.follow_up_by = user.id
        entry.follow_up_closed_at = None
        entry.follow_up_closed_by = None
    elif not open_item:
        if entry.follow_up_at is None:
            raise OpsLogConflictError("This entry is not an open item")
        if is_open:
            entry.follow_up_closed_at = utc_now()
            entry.follow_up_closed_by = user.id
    await session.flush()
    [view] = await service.entry_views(session, [entry])
    return view


async def _snapshot(
    session: AsyncSession, entries: Sequence[OpsLogEntry]
) -> list[OpsLogHandoverItem]:
    entry_ids = [e.id for e in entries]
    comments = (
        await session.scalars(
            select(OpsLogComment)
            .where(OpsLogComment.entry_id.in_(entry_ids))
            .order_by(OpsLogComment.created_at, OpsLogComment.id)
        )
    ).all()
    names = await service.user_names(
        session,
        {e.author_id for e in entries if e.author_id}
        | {e.follow_up_closed_by for e in entries if e.follow_up_closed_by}
        | {c.author_id for c in comments},
    )
    category_ids = {e.category_id for e in entries if e.category_id}
    categories = dict(
        (
            await session.execute(
                select(OpsLogCategory.id, OpsLogCategory.name).where(
                    OpsLogCategory.id.in_(category_ids)
                )
            )
        )
        .tuples()
        .all()
    )
    updates: dict[str, list[OpsLogHandoverUpdateLine]] = {}
    for comment in comments:
        updates.setdefault(comment.entry_id, []).append(
            OpsLogHandoverUpdateLine(
                text=comment.text,
                author_name=names.get(comment.author_id),
                created_at=comment.created_at,
            )
        )
    return [
        OpsLogHandoverItem(
            entry_id=e.id,
            occurred_at=e.occurred_at,
            text=e.text,
            author_name=names.get(e.author_id) if e.author_id else None,
            category=categories.get(e.category_id) if e.category_id else None,
            location=e.location,
            private=e.private,
            marked_at=e.follow_up_at,
            closed_at=e.follow_up_closed_at,
            closed_by_name=names.get(e.follow_up_closed_by)
            if e.follow_up_closed_by
            else None,
            updates=updates.get(e.id, []),
        )
        for e in entries
        if e.follow_up_at is not None
    ]


def _period(payload: OpsLogHandoverCreate) -> tuple[datetime, datetime]:
    start = service.naive_utc(payload.period_from)
    end = service.naive_utc(payload.period_to)
    now = utc_now()
    if end > now + CLOCK_SKEW:
        raise AppValidationError("The shift cannot end in the future")
    # Never past the moment it is made, so the next one can start where this ends.
    end = min(end, now)
    if end <= start:
        raise AppValidationError("The shift must end after it starts")
    if end - start > MAX_PERIOD:
        raise AppValidationError("A handover covers at most 31 days")
    return start, end


def _view(
    handover: OpsLogHandover, *, can_read_private: bool, open_items_since: int = 0
) -> HandoverView:
    items = [OpsLogHandoverItem.model_validate(raw) for raw in handover.items]
    visible = [i for i in items if can_read_private or not i.private]
    return HandoverView(
        handover=handover,
        open_items=[i for i in visible if i.closed_at is None],
        closed_items=[i for i in visible if i.closed_at is not None],
        open_items_since=open_items_since,
    )


async def create_handover(
    session: AsyncSession,
    *,
    organisation_id: str,
    log_id: str,
    author: User,
    can_read_private: bool,
    payload: OpsLogHandoverCreate,
) -> HandoverView:
    log = await service.active_log(
        session, organisation_id=organisation_id, log_id=log_id
    )
    start, end = _period(payload)
    still_open = (
        await session.scalars(
            select(OpsLogEntry)
            .where(*_open_now(organisation_id, log.id))
            .order_by(OpsLogEntry.occurred_at, OpsLogEntry.id)
        )
    ).all()
    closed = (
        await session.scalars(
            select(OpsLogEntry)
            .where(
                OpsLogEntry.organisation_id == organisation_id,
                OpsLogEntry.log_id == log.id,
                OpsLogEntry.follow_up_closed_at > start,
                OpsLogEntry.follow_up_closed_at <= end,
            )
            .order_by(OpsLogEntry.follow_up_closed_at, OpsLogEntry.id)
        )
    ).all()
    items = await _snapshot(session, [*still_open, *closed])
    handover = OpsLogHandover(
        log_id=log.id,
        organisation_id=organisation_id,
        log_name=log.name,
        period_from=start,
        period_to=end,
        note=(payload.note or "").strip() or None,
        items=[item.model_dump(mode="json") for item in items],
        created_by=author.id,
        created_by_name=author.full_name or None,
    )
    session.add(handover)
    await session.flush()
    return _view(handover, can_read_private=can_read_private)


async def list_handovers(
    session: AsyncSession,
    *,
    organisation_id: str,
    log_id: str,
    can_read_private: bool,
    limit: int,
) -> list[HandoverView]:
    await service.get_log(session, organisation_id=organisation_id, log_id=log_id)
    rows = await session.scalars(
        select(OpsLogHandover)
        .where(
            OpsLogHandover.log_id == log_id,
            OpsLogHandover.organisation_id == organisation_id,
        )
        .order_by(OpsLogHandover.created_at.desc(), OpsLogHandover.id.desc())
        .limit(limit)
    )
    return [_view(row, can_read_private=can_read_private) for row in rows]


async def _get(
    session: AsyncSession,
    *,
    organisation_id: str,
    handover_id: str,
    lock: bool = False,
) -> OpsLogHandover:
    query = select(OpsLogHandover).where(
        OpsLogHandover.id == handover_id,
        OpsLogHandover.organisation_id == organisation_id,
    )
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    handover = await session.scalar(query)
    if handover is None:
        raise OpsLogHandoverNotFoundError()
    return handover


async def _open_since(
    session: AsyncSession, handover: OpsLogHandover, *, can_read_private: bool
) -> int:
    if handover.acknowledged_at is not None:
        return 0
    query = (
        select(func.count())
        .select_from(OpsLogEntry)
        .where(
            *_open_now(handover.organisation_id, handover.log_id),
            OpsLogEntry.id.not_in([item["entry_id"] for item in handover.items]),
        )
    )
    if not can_read_private:
        query = query.where(OpsLogEntry.private.is_(False))
    return await session.scalar(query) or 0


async def get_handover(
    session: AsyncSession,
    *,
    organisation_id: str,
    handover_id: str,
    can_read_private: bool,
) -> HandoverView:
    handover = await _get(
        session, organisation_id=organisation_id, handover_id=handover_id
    )
    return _view(
        handover,
        can_read_private=can_read_private,
        open_items_since=await _open_since(
            session, handover, can_read_private=can_read_private
        ),
    )


async def acknowledge(
    session: AsyncSession,
    *,
    organisation_id: str,
    handover_id: str,
    user: User,
    can_read_private: bool,
) -> HandoverView:
    """The next shift takes over. The row lock makes a second person wait and
    then see that it is already acknowledged."""
    handover = await _get(
        session, organisation_id=organisation_id, handover_id=handover_id, lock=True
    )
    if handover.acknowledged_at is not None:
        raise OpsLogConflictError("This handover is already acknowledged")
    if handover.created_by == user.id:
        raise OpsLogConflictError("Someone else has to acknowledge your handover")
    handover.acknowledged_by = user.id
    handover.acknowledged_by_name = user.full_name or None
    handover.acknowledged_at = utc_now()
    await session.flush()
    return _view(handover, can_read_private=can_read_private)
