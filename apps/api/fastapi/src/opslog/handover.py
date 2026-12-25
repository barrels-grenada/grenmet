"""Shift handover (#1875). Service functions flush; routers commit.

The log has no shifts, so the person handing over states the period. An open
item is an entry someone marked for follow-up and nobody has closed. A handover
copies the log's open items, and those closed inside the period, at the moment
it is made; the copy is never rewritten. Open items stay on the entries, so each
later handover lists them again until they are closed, whether or not a shift
handed over in between.
"""

import uuid
from collections.abc import Iterable, Sequence
from datetime import date, datetime, timedelta
from typing import NamedTuple

import sqlalchemy as sa
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from src.auth.models import User
from src.exceptions import AppValidationError
from src.models import BaseModel, UtcDateTime
from src.organisations.models import Membership, MembershipStatus
from src.utils.datetime import utc_now
from src.utils.timezones import GRENADA, utc_to_local

from . import service
from .exceptions import (
    OpsLogConflictError,
    OpsLogForbiddenError,
    OpsLogHandoverNotFoundError,
)
from .models import (
    OpsLog,
    OpsLogCategory,
    OpsLogComment,
    OpsLogEntry,
    OpsLogFollowUpPeriod,
    OpsLogHandover,
)
from .schemas import (
    OpsLogHandoverCreate,
    OpsLogHandoverItem,
    OpsLogHandoverList,
    OpsLogHandoverPublic,
    OpsLogHandoverSummary,
    OpsLogHandoverUpdateLine,
)

MAX_PERIOD = timedelta(days=31)
#: Allowance for a client clock that runs a little ahead.
CLOCK_SKEW = timedelta(minutes=5)
#: What one handover copies, so it and its PDF stay a size a person can read.
MAX_OPEN_ITEMS = 100
MAX_CLOSED_ITEMS = 50
MAX_UPDATES = 5


class StoredUpdate(BaseModel):
    text: str
    author_id: uuid.UUID
    created_at: UtcDateTime


class StoredItem(BaseModel):
    """One copied entry, as kept in ``handover.items``."""

    entry_id: str
    occurred_at: UtcDateTime
    text: str
    author_id: uuid.UUID | None
    category: str | None
    location: str | None
    private: bool
    marked_at: UtcDateTime
    closed_at: UtcDateTime | None
    closed_by_id: uuid.UUID | None
    updates: list[StoredUpdate]
    updates_omitted: int
    #: From the action list (#1873); rows made before it have none.
    owner_id: uuid.UUID | None = None
    team: str | None = None
    due_on: date | None = None
    started_at: UtcDateTime | None = None
    dropped_reason: str | None = None


class Counts(BaseModel):
    """``open`` and ``closed`` include what was left out over the cap."""

    open: int
    closed: int
    open_omitted: int
    closed_omitted: int
    private_open: int
    private_closed: int
    private_open_omitted: int
    private_closed_omitted: int


async def _still_a_member(session: AsyncSession, entry: OpsLogEntry) -> bool:
    """Whether the person named for the action is an active member today. An action
    can be opened again long after they left or deleted their account."""
    return (
        await session.scalar(
            select(Membership.id).where(
                Membership.organisation_id == entry.organisation_id,
                Membership.user_id == entry.follow_up_owner_id,
                Membership.status == MembershipStatus.ACTIVE.value,
            )
        )
        is not None
    )


async def set_follow_up(
    session: AsyncSession,
    *,
    organisation_id: str,
    entry_id: str,
    user: User,
    can_read_private: bool,
    open_item: bool,
    expected_updated_at: datetime | None = None,
) -> service.EntryView:
    """Mark an entry as an open item, or close it. Repeating a call changes
    nothing; a repeated call that would undo what somebody did since is refused when
    it says which version it was based on. The entry's text is untouched, so every edit rule allows it."""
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
        service.require_version(entry, expected_updated_at)
        if entry.follow_up_at is not None and entry.follow_up_closed_at is not None:
            session.add(
                OpsLogFollowUpPeriod(
                    entry_id=entry.id,
                    organisation_id=entry.organisation_id,
                    opened_at=entry.follow_up_at,
                    started_at=entry.follow_up_started_at,
                    closed_at=entry.follow_up_closed_at,
                    dropped_reason=entry.follow_up_dropped_reason,
                )
            )
        entry.follow_up_at = utc_now()
        entry.follow_up_by = user.id
        entry.follow_up_closed_at = None
        entry.follow_up_closed_by = None
        # Who does it and by when still stand, unless that person is no longer a
        # member; how far it got does not.
        entry.follow_up_started_at = None
        entry.follow_up_dropped_reason = None
        if not await _still_a_member(session, entry):
            entry.follow_up_owner_id = None
    elif not open_item:
        if entry.follow_up_at is None:
            raise OpsLogConflictError("This entry is not an open item")
        if is_open:
            service.require_version(entry, expected_updated_at)
            entry.follow_up_closed_at = utc_now()
            entry.follow_up_closed_by = user.id
    await session.flush()
    [view] = await service.entry_views(session, [entry])
    return view


async def _latest_updates(
    session: AsyncSession, entry_ids: list[str]
) -> tuple[dict[str, list[StoredUpdate]], dict[str, int]]:
    """Each entry's latest comments, oldest first, and how many it has. The cap
    is applied by the database, so older comments are never loaded."""
    ranked = (
        select(
            OpsLogComment.id,
            func.row_number()
            .over(
                partition_by=OpsLogComment.entry_id,
                order_by=(OpsLogComment.created_at.desc(), OpsLogComment.id.desc()),
            )
            .label("rank"),
            func.count().over(partition_by=OpsLogComment.entry_id).label("total"),
        )
        .where(OpsLogComment.entry_id.in_(entry_ids))
        .subquery()
    )
    rows = await session.execute(
        select(OpsLogComment, ranked.c.total)
        .join(ranked, ranked.c.id == OpsLogComment.id)
        .where(ranked.c.rank <= MAX_UPDATES)
        .order_by(OpsLogComment.created_at, OpsLogComment.id)
    )
    updates: dict[str, list[StoredUpdate]] = {}
    totals: dict[str, int] = {}
    for comment, total in rows.tuples():
        totals[comment.entry_id] = total
        updates.setdefault(comment.entry_id, []).append(
            StoredUpdate(
                text=comment.text,
                author_id=comment.author_id,
                created_at=comment.created_at,
            )
        )
    return updates, totals


async def _copy(
    session: AsyncSession, entries: Sequence[OpsLogEntry]
) -> list[StoredItem]:
    updates, totals = await _latest_updates(session, [e.id for e in entries])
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
    return [
        StoredItem(
            entry_id=e.id,
            occurred_at=e.occurred_at,
            text=e.text,
            author_id=e.author_id,
            category=categories.get(e.category_id) if e.category_id else None,
            location=e.location,
            private=e.private,
            marked_at=e.follow_up_at,
            closed_at=e.follow_up_closed_at,
            closed_by_id=e.follow_up_closed_by,
            updates=updates.get(e.id, []),
            updates_omitted=totals.get(e.id, 0) - len(updates.get(e.id, [])),
            owner_id=e.follow_up_owner_id,
            team=e.follow_up_team,
            due_on=e.follow_up_due_on,
            started_at=e.follow_up_started_at,
            dropped_reason=e.follow_up_dropped_reason,
        )
        for e in entries
        if e.follow_up_at is not None
    ]


def _period(payload: OpsLogHandoverCreate, now: datetime) -> tuple[datetime, datetime]:
    # To the minute, so pressing twice asks for the same shift.
    start = service.naive_utc(payload.period_from).replace(second=0, microsecond=0)
    end = service.naive_utc(payload.period_to)
    if end > now + CLOCK_SKEW:
        raise AppValidationError("The shift cannot end in the future")
    # Never past the moment it is made, so the next one can start where this ends.
    end = min(end, now)
    if end <= start:
        raise AppValidationError("The shift must end after it starts")
    if end - start > MAX_PERIOD:
        raise AppValidationError("A handover covers at most 31 days")
    return start, end


def _standing(organisation_id: str, log_id: str) -> tuple[sa.ColumnElement[bool], ...]:
    """The log's handovers that have not been withdrawn."""
    return (
        OpsLogHandover.organisation_id == organisation_id,
        OpsLogHandover.log_id == log_id,
        OpsLogHandover.withdrawn_at.is_(None),
    )


class Picked(NamedTuple):
    """The entries a handover lists, and how many there were to list."""

    open: list[OpsLogEntry]
    closed: list[OpsLogEntry]
    counts: Counts


async def _pick(
    session: AsyncSession,
    *,
    organisation_id: str,
    log_id: str,
    start: datetime,
    end: datetime,
) -> Picked:
    """The longest outstanding open items and the latest closings, with totals.

    One statement, so an item closed meanwhile cannot be listed twice, and the
    database applies the caps, so entries over them are never loaded.
    """
    is_closed = OpsLogEntry.follow_up_closed_at.is_not(None)
    ranked = (
        select(
            OpsLogEntry.id,
            is_closed.label("closed"),
            func.row_number()
            .over(
                partition_by=is_closed,
                order_by=(
                    # Open items oldest first, closed ones latest first.
                    sa.case((sa.not_(is_closed), OpsLogEntry.occurred_at)),
                    OpsLogEntry.follow_up_closed_at.desc(),
                    sa.case((sa.not_(is_closed), OpsLogEntry.id)),
                    OpsLogEntry.id.desc(),
                ),
            )
            .label("rank"),
            func.count().over(partition_by=is_closed).label("total"),
            func.count()
            .filter(OpsLogEntry.private)
            .over(partition_by=is_closed)
            .label("private_total"),
        )
        .where(
            OpsLogEntry.organisation_id == organisation_id,
            OpsLogEntry.log_id == log_id,
            OpsLogEntry.follow_up_at.is_not(None),
            sa.or_(
                OpsLogEntry.follow_up_closed_at.is_(None),
                sa.and_(
                    OpsLogEntry.follow_up_closed_at > start,
                    OpsLogEntry.follow_up_closed_at <= end,
                ),
            ),
        )
        .subquery()
    )
    rows = (
        await session.execute(
            select(OpsLogEntry, ranked.c.total, ranked.c.private_total)
            .join(ranked, ranked.c.id == OpsLogEntry.id)
            .where(
                ranked.c.rank
                <= sa.case((ranked.c.closed, MAX_CLOSED_ITEMS), else_=MAX_OPEN_ITEMS)
            )
            .order_by(ranked.c.closed, ranked.c.rank)
        )
    ).tuples()
    listed: dict[bool, list[OpsLogEntry]] = {False: [], True: []}
    totals = {False: (0, 0), True: (0, 0)}
    for entry, total, private_total in rows:
        closed = entry.follow_up_closed_at is not None
        listed[closed].append(entry)
        totals[closed] = (total, private_total)
    # Closings are shown in the order they happened.
    listed[True].reverse()
    (open_total, open_private), (closed_total, closed_private) = (
        totals[False],
        totals[True],
    )
    counts = Counts(
        open=open_total,
        closed=closed_total,
        open_omitted=open_total - len(listed[False]),
        closed_omitted=closed_total - len(listed[True]),
        private_open=open_private,
        private_closed=closed_private,
        private_open_omitted=open_private - sum(e.private for e in listed[False]),
        private_closed_omitted=closed_private - sum(e.private for e in listed[True]),
    )
    return Picked(listed[False], listed[True], counts)


async def create_handover(
    session: AsyncSession,
    *,
    organisation_id: str,
    log_id: str,
    author: User,
    can_read_private: bool,
    payload: OpsLogHandoverCreate,
) -> OpsLogHandoverPublic:
    log = await service.active_log(
        session, organisation_id=organisation_id, log_id=log_id
    )
    # One handover at a time for this log; entries can still be written.
    await session.execute(
        select(OpsLog.id).where(OpsLog.id == log.id).with_for_update(key_share=True)
    )
    now = utc_now()
    start, end = _period(payload, now)
    standing = _standing(organisation_id, log.id)
    if await session.scalar(
        select(OpsLogHandover.id).where(*standing, OpsLogHandover.period_from == start)
    ):
        raise OpsLogConflictError(
            "This shift already has a handover. Open it, or withdraw it first."
        )
    previous_end = await session.scalar(
        select(func.max(OpsLogHandover.period_to)).where(
            *standing, OpsLogHandover.period_from < start
        )
    )
    picked = await _pick(
        session,
        organisation_id=organisation_id,
        log_id=log.id,
        start=start,
        end=end,
    )
    items = await _copy(session, [*picked.open, *picked.closed])
    handover = OpsLogHandover(
        log_id=log.id,
        organisation_id=organisation_id,
        log_name=log.name,
        period_from=start,
        period_to=end,
        previous_period_to=previous_end,
        note=(payload.note or "").strip() or None,
        items=[item.model_dump(mode="json") for item in items],
        counts=picked.counts.model_dump(),
        created_by=author.id,
        created_at=now,
    )
    session.add(handover)
    await session.flush()
    return await _public(
        session, handover, reader_id=author.id, can_read_private=can_read_private
    )


def _summary(
    row: OpsLogHandover,
    names: dict[uuid.UUID, str | None],
    *,
    reader_id: uuid.UUID,
    can_read_private: bool,
) -> OpsLogHandoverSummary:
    counts = Counts.model_validate(row.counts)
    private = counts.private_open + counts.private_closed
    hidden = 0 if can_read_private else 1
    missed = row.acknowledger_saw_private is False and can_read_private
    return OpsLogHandoverSummary(
        id=row.id,
        log_id=row.log_id,
        log_name=row.log_name,
        period_from=row.period_from,
        period_to=row.period_to,
        note=row.note,
        created_by_name=names.get(row.created_by),
        created_by_me=row.created_by == reader_id,
        created_at=row.created_at,
        acknowledged_by_name=names.get(row.acknowledged_by)
        if row.acknowledged_by
        else None,
        acknowledged_at=row.acknowledged_at,
        withdrawn_at=row.withdrawn_at,
        previous_period_to=row.previous_period_to,
        open_count=counts.open - hidden * counts.private_open,
        closed_count=counts.closed - hidden * counts.private_closed,
        private_item_count=private if can_read_private else 0,
        acknowledger_missed_private=private if missed else 0,
    )


def _people(rows: Iterable[OpsLogHandover]) -> set[uuid.UUID]:
    return {
        user_id
        for row in rows
        for user_id in (row.created_by, row.acknowledged_by)
        if user_id
    }


async def _edited_since(
    session: AsyncSession, handover: OpsLogHandover, entry_ids: list[str]
) -> set[str]:
    return set(
        await session.scalars(
            select(OpsLogEntry.id).where(
                OpsLogEntry.id.in_(entry_ids),
                OpsLogEntry.edited_at > handover.created_at,
            )
        )
    )


async def _open_since(
    session: AsyncSession,
    handover: OpsLogHandover,
    stored: list[StoredItem],
    *,
    can_read_private: bool,
) -> int:
    """Items opened or reopened after it was made that it does not list as open."""
    if handover.acknowledged_at is not None or handover.withdrawn_at is not None:
        return 0
    query = (
        select(func.count())
        .select_from(OpsLogEntry)
        .where(
            OpsLogEntry.organisation_id == handover.organisation_id,
            OpsLogEntry.log_id == handover.log_id,
            OpsLogEntry.follow_up_at > handover.created_at,
            OpsLogEntry.follow_up_closed_at.is_(None),
            OpsLogEntry.id.not_in([i.entry_id for i in stored if i.closed_at is None]),
        )
    )
    if not can_read_private:
        query = query.where(OpsLogEntry.private.is_(False))
    return await session.scalar(query) or 0


async def _public(
    session: AsyncSession,
    handover: OpsLogHandover,
    *,
    reader_id: uuid.UUID,
    can_read_private: bool,
) -> OpsLogHandoverPublic:
    """What this reader is given: names looked up, private items filtered out."""
    stored = [StoredItem.model_validate(raw) for raw in handover.items]
    visible = [i for i in stored if can_read_private or not i.private]
    names = await service.user_names(
        session,
        _people([handover])
        | {i.author_id for i in visible if i.author_id}
        | {i.closed_by_id for i in visible if i.closed_by_id}
        | {i.owner_id for i in visible if i.owner_id}
        | {u.author_id for i in visible for u in i.updates},
    )
    edited = await _edited_since(session, handover, [i.entry_id for i in visible])
    made_on = utc_to_local(handover.created_at, GRENADA).date()
    items = [
        OpsLogHandoverItem(
            entry_id=i.entry_id,
            occurred_at=i.occurred_at,
            text=i.text,
            author_name=names.get(i.author_id) if i.author_id else None,
            automatic=i.author_id is None,
            category=i.category,
            location=i.location,
            private=i.private,
            marked_at=i.marked_at,
            closed_at=i.closed_at,
            closed_by_name=names.get(i.closed_by_id) if i.closed_by_id else None,
            updates=[
                OpsLogHandoverUpdateLine(
                    text=u.text,
                    author_name=names.get(u.author_id),
                    created_at=u.created_at,
                )
                for u in i.updates
            ],
            updates_omitted=i.updates_omitted,
            edited_since=i.entry_id in edited,
            owner_name=names.get(i.owner_id) if i.owner_id else None,
            team=i.team,
            due_on=i.due_on,
            late=i.closed_at is None and i.due_on is not None and i.due_on < made_on,
            started=i.started_at is not None,
            dropped_reason=i.dropped_reason,
        )
        for i in visible
    ]
    counts = Counts.model_validate(handover.counts)
    hidden = 0 if can_read_private else 1
    summary = _summary(
        handover, names, reader_id=reader_id, can_read_private=can_read_private
    )
    return OpsLogHandoverPublic(
        **summary.model_dump(),
        open_items=[i for i in items if i.closed_at is None],
        closed_items=[i for i in items if i.closed_at is not None],
        open_omitted=counts.open_omitted - hidden * counts.private_open_omitted,
        closed_omitted=counts.closed_omitted - hidden * counts.private_closed_omitted,
        open_items_since=await _open_since(
            session, handover, stored, can_read_private=can_read_private
        ),
    )


async def list_handovers(
    session: AsyncSession,
    *,
    organisation_id: str,
    log_id: str,
    reader_id: uuid.UUID,
    can_read_private: bool,
    skip: int,
    limit: int,
) -> OpsLogHandoverList:
    await service.get_log(session, organisation_id=organisation_id, log_id=log_id)
    rows = (
        await session.scalars(
            select(OpsLogHandover)
            .options(defer(OpsLogHandover.items))
            .where(
                OpsLogHandover.log_id == log_id,
                OpsLogHandover.organisation_id == organisation_id,
            )
            .order_by(OpsLogHandover.created_at.desc(), OpsLogHandover.id.desc())
            .offset(skip)
            .limit(limit + 1)
        )
    ).all()
    page = rows[:limit]
    names = await service.user_names(session, _people(page))
    latest_end = await session.scalar(
        select(func.max(OpsLogHandover.period_to)).where(
            *_standing(organisation_id, log_id)
        )
    )
    return OpsLogHandoverList(
        data=[
            _summary(row, names, reader_id=reader_id, can_read_private=can_read_private)
            for row in page
        ],
        limit=limit,
        skip=skip,
        has_more=len(rows) > limit,
        next_period_from=latest_end,
    )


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


async def get_handover(
    session: AsyncSession,
    *,
    organisation_id: str,
    handover_id: str,
    reader_id: uuid.UUID,
    can_read_private: bool,
) -> OpsLogHandoverPublic:
    handover = await _get(
        session, organisation_id=organisation_id, handover_id=handover_id
    )
    return await _public(
        session, handover, reader_id=reader_id, can_read_private=can_read_private
    )


def _require_waiting(handover: OpsLogHandover) -> None:
    if handover.acknowledged_at is not None:
        raise OpsLogConflictError("This handover is already acknowledged")
    if handover.withdrawn_at is not None:
        raise OpsLogConflictError("This handover was withdrawn")


async def acknowledge(
    session: AsyncSession,
    *,
    organisation_id: str,
    handover_id: str,
    user: User,
    can_read_private: bool,
) -> OpsLogHandoverPublic:
    """The next shift takes over. The row lock makes a second person wait and
    then see that it is already acknowledged."""
    handover = await _get(
        session, organisation_id=organisation_id, handover_id=handover_id, lock=True
    )
    _require_waiting(handover)
    if handover.created_by == user.id:
        raise OpsLogConflictError("Someone else has to acknowledge your handover")
    handover.acknowledged_by = user.id
    handover.acknowledged_at = utc_now()
    handover.acknowledger_saw_private = can_read_private
    await session.flush()
    return await _public(
        session, handover, reader_id=user.id, can_read_private=can_read_private
    )


async def take_back(
    session: AsyncSession,
    *,
    organisation_id: str,
    handover_id: str,
    user: User,
    can_read_private: bool,
) -> OpsLogHandoverPublic:
    """The maker withdraws a mistaken handover nobody has acknowledged. The row
    stays, and the change is on the audit record."""
    handover = await _get(
        session, organisation_id=organisation_id, handover_id=handover_id, lock=True
    )
    if handover.created_by != user.id:
        raise OpsLogForbiddenError("Only the person who made it can withdraw it")
    _require_waiting(handover)
    handover.withdrawn_by = user.id
    handover.withdrawn_at = utc_now()
    await session.flush()
    return await _public(
        session, handover, reader_id=user.id, can_read_private=can_read_private
    )
