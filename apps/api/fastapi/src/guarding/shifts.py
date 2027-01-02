"""Shifts, their handover, and the board that shows how things stand now."""

import uuid
from collections import defaultdict
from collections.abc import Sequence
from datetime import datetime, timedelta
from typing import NamedTuple

from sqlalchemy import ColumnElement, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations.dependencies import OrgContext
from src.pagination import PaginationParams
from src.utils.datetime import utc_now

from . import people, places
from . import schemas as s
from .exceptions import GuardingConflictError, GuardingNotFoundError
from .models import Duty, Patrol, Post, Report, Round, Shift

#: Rounds are counted over this time when no shift was started.
NO_SHIFT = timedelta(hours=12)
#: How long the note of somebody who left a post stands on the board.
NOTE_STANDS = timedelta(hours=24)


async def present(
    session: AsyncSession, rows: Sequence[Shift]
) -> list[s.GuardShiftPublic]:
    named = await people.names(
        session,
        [
            user_id
            for row in rows
            for user_id in (row.started_by, row.handed_over_by, row.accepted_by)
        ],
    )
    return [
        s.GuardShiftPublic(
            id=row.id,
            airport=row.airport,
            started_by=named.of(row.started_by),
            started_at=row.started_at,
            handed_over_by=named.maybe(row.handed_over_by),
            handed_over_at=row.handed_over_at,
            note=row.note,
            accepted_by=named.maybe(row.accepted_by),
            accepted_at=row.accepted_at,
            accepted_alone=row.accepted_alone,
        )
        for row in rows
    ]


async def _find(
    session: AsyncSession, org: OrgContext, shift_id: uuid.UUID, *, lock: bool
) -> Shift:
    query = select(Shift).where(
        Shift.organisation_id == org.organisation_id,
        Shift.id == shift_id,
        (await places.mine(session, org)).only(Shift.airport),
    )
    if lock:
        query = query.with_for_update().execution_options(populate_existing=True)
    row = await session.scalar(query)
    if row is None:
        raise GuardingNotFoundError("Shift")
    return row


async def detail(
    session: AsyncSession, org: OrgContext, shift_id: uuid.UUID
) -> s.GuardShiftDetail:
    row = await _find(session, org, shift_id, lock=False)
    [public] = await present(session, [row])
    stored = (
        s.StoredSummary.model_validate(row.summary)
        if row.summary is not None
        else await _summary(session, row, utc_now())
    )
    may_read = "guarding.reports.read" in await people.rights(session, org)
    named = await people.names(
        session, [i for post in stored.posts for i in post.officer_ids]
    )
    summary = s.GuardShiftSummary(
        posts=[
            s.GuardSummaryPost(
                post_id=post.post_id,
                name=post.name,
                officers=[named.of(i) for i in post.officer_ids],
                note=post.note,
            )
            for post in stored.posts
        ],
        patrols=[s.GuardSummaryPatrol(**p.model_dump()) for p in stored.patrols],
        reports_written=stored.reports_written if may_read else None,
        reports_open=stored.reports_open if may_read else None,
    )
    return s.GuardShiftDetail(**public.model_dump(), summary=summary)


async def page(
    session: AsyncSession, org: OrgContext, airport: str, paging: PaginationParams
) -> s.GuardShiftPage:
    (await places.mine(session, org)).need(airport)
    where = (Shift.organisation_id == org.organisation_id, Shift.airport == airport)
    count = await session.scalar(select(func.count(Shift.id)).where(*where))
    rows = await session.scalars(
        select(Shift)
        .where(*where)
        .order_by(Shift.started_at.desc(), Shift.id)
        .offset(paging.skip)
        .limit(paging.size)
    )
    return s.GuardShiftPage(
        data=await present(session, rows.all()),
        count=count or 0,
        page=paging.page,
        size=paging.size,
    )


async def start(session: AsyncSession, org: OrgContext, airport: str) -> uuid.UUID:
    await people.hold(session, org)
    (await places.mine(session, org)).need(airport)
    row = Shift(
        organisation_id=org.organisation_id, airport=airport, started_by=org.user.id
    )
    try:
        async with session.begin_nested():
            session.add(row)
            await session.flush()
    except IntegrityError as error:
        raise GuardingConflictError(
            "A shift is running at this airport. It has to be handed over first."
        ) from error
    return row.id


# --- how things stand ---------------------------------------------------------------


class _PatrolCount(NamedTuple):
    complete: int = 0
    stopped: int = 0
    walking: int = 0
    last: datetime | None = None


class _Standing(NamedTuple):
    posts: Sequence[Post]
    patrols: Sequence[Patrol]
    duties: dict[uuid.UUID, list[Duty]]
    notes: dict[uuid.UUID, Duty]
    rounds: dict[uuid.UUID, _PatrolCount]


async def _standing(
    session: AsyncSession,
    organisation_id: str,
    airport: str,
    *,
    since: datetime,
    now: datetime,
) -> _Standing:
    # All of it as it was at ``now``: who leaves or finishes a moment later, while this
    # is read, still stood there. Otherwise a handover would show the post empty.
    on_duty = (Duty.started_at <= now) & (
        Duty.ended_at.is_(None) | (Duty.ended_at > now)
    )
    here = (Post.organisation_id == organisation_id, Post.airport == airport)
    notes = {
        duty.post_id: duty
        for duty in await session.scalars(
            select(Duty)
            .join(Post, Post.id == Duty.post_id)
            .distinct(Duty.post_id)
            .where(*here, _recent_note(now))
            .order_by(Duty.post_id, Duty.ended_at.desc(), Duty.id)
        )
    }
    posts = (
        await session.scalars(
            select(Post)
            .where(
                *here,
                Post.archived_at.is_(None)
                | select(Duty.id).where(Duty.post_id == Post.id, on_duty).exists()
                | Post.id.in_(notes),
            )
            .order_by(Post.name, Post.id)
        )
    ).all()
    post_ids = [post.id for post in posts]
    duties: dict[uuid.UUID, list[Duty]] = defaultdict(list)
    for duty in await session.scalars(
        select(Duty)
        .where(Duty.post_id.in_(post_ids), on_duty)
        .order_by(Duty.started_at, Duty.id)
    ):
        duties[duty.post_id].append(duty)
    done = Round.finished_at.is_not(None) & (Round.finished_at <= now)
    whole = Round.stopped_reason.is_(None)
    counted = await session.execute(
        select(
            Round.patrol_id,
            func.count().filter(done, whole),
            func.count().filter(done, ~whole),
            func.count().filter(~done),
            func.max(Round.finished_at).filter(done, whole),
        )
        .where(
            Round.organisation_id == organisation_id,
            Round.airport == airport,
            Round.started_at <= now,
            # A round over the change of shift counts for the shift it ended in.
            (Round.finished_at >= since) | ~done,
        )
        .group_by(Round.patrol_id)
    )
    rounds = {row[0]: _PatrolCount(*row[1:]) for row in counted}
    # A retired patrol with work still belongs in the shift summary.
    patrols = (
        await session.scalars(
            select(Patrol)
            .where(
                Patrol.organisation_id == organisation_id,
                Patrol.airport == airport,
                Patrol.archived_at.is_(None) | Patrol.id.in_(rounds),
            )
            .order_by(Patrol.name, Patrol.id)
        )
    ).all()
    return _Standing(posts, patrols, duties, notes, rounds)


def _recent_note(now: datetime) -> ColumnElement[bool]:
    return Duty.ended_at.between(now - NOTE_STANDS, now) & Duty.note.is_not(None)


def _open_at(now: datetime) -> ColumnElement[bool]:
    return Report.closed_at.is_(None) | (Report.closed_at > now)


async def _open_reports(
    session: AsyncSession, organisation_id: str, airport: str, now: datetime
) -> int:
    return (
        await session.scalar(
            select(func.count(Report.id)).where(
                Report.organisation_id == organisation_id,
                Report.airport == airport,
                Report.created_at <= now,
                _open_at(now),
            )
        )
        or 0
    )


async def _summary(session: AsyncSession, row: Shift, now: datetime) -> s.StoredSummary:
    """Preview and handover use the same work and the same 24-hour notes."""
    standing = await _standing(
        session,
        row.organisation_id,
        row.airport,
        since=row.started_at,
        now=now,
    )
    written, open_count = (
        await session.execute(
            select(
                func.count().filter(Report.created_at >= row.started_at),
                func.count().filter(_open_at(now)),
            ).where(
                Report.organisation_id == row.organisation_id,
                Report.airport == row.airport,
                Report.created_at <= now,
            )
        )
    ).one()
    return s.StoredSummary(
        posts=[
            s.StoredPost(
                post_id=post.id,
                name=post.name,
                officer_ids=[duty.officer_id for duty in standing.duties[post.id]],
                note=standing.notes[post.id].note
                if post.id in standing.notes
                else None,
            )
            for post in standing.posts
        ],
        patrols=[
            s.StoredPatrol(
                patrol_id=patrol.id,
                name=patrol.name,
                per_shift=patrol.per_shift,
                complete=count.complete,
                stopped=count.stopped,
                walking=count.walking,
            )
            for patrol in standing.patrols
            for count in [standing.rounds.get(patrol.id, _PatrolCount())]
        ],
        reports_written=written,
        reports_open=open_count,
    )


async def hand_over(
    session: AsyncSession, org: OrgContext, shift_id: uuid.UUID, note: str | None
) -> None:
    await people.hold(session, org)
    row = await _find(session, org, shift_id, lock=True)
    if row.handed_over_at is not None:
        if row.handed_over_by == org.user.id and row.note == note:
            return  # pressed twice
        raise GuardingConflictError("This shift is handed over already.")
    now = utc_now()
    summary = await _summary(session, row, now)
    row.handed_over_by = org.user.id
    row.handed_over_at = now
    row.note = note
    row.summary = summary.model_dump(mode="json")
    await session.flush()


async def accept(
    session: AsyncSession, org: OrgContext, shift_id: uuid.UUID, alone: str | None
) -> None:
    await people.hold(session, org)
    row = await _find(session, org, shift_id, lock=True)
    if row.handed_over_at is None:
        raise GuardingConflictError("This shift is not handed over yet.")
    own = row.handed_over_by == org.user.id
    if row.accepted_at is not None:
        if row.accepted_by == org.user.id:
            if row.accepted_alone != (alone if own else None):
                raise GuardingConflictError(
                    "This handover was accepted with another reason."
                )
            return  # pressed twice
        raise GuardingConflictError("Somebody else accepted this handover already.")
    if own and alone is None:
        raise GuardingConflictError(
            "You handed this shift over, so somebody else accepts it. If nobody else is on duty, say so in the form."
        )
    row.accepted_by = org.user.id
    row.accepted_at = utc_now()
    row.accepted_alone = alone if own else None
    await session.flush()


async def board(
    session: AsyncSession, org: OrgContext, airport: str | None
) -> s.GuardingBoard:
    organisation_id = org.organisation_id
    now = utc_now()
    may = await places.mine(session, org)
    if airport is not None:
        may.need(airport)
    airports = sorted(
        code
        for code in await session.scalars(
            select(Post.airport)
            .where(Post.organisation_id == organisation_id, Post.archived_at.is_(None))
            .union(
                select(Patrol.airport).where(
                    Patrol.organisation_id == organisation_id,
                    Patrol.archived_at.is_(None),
                ),
                # A running shift or pending handover keeps the airport in sight.
                select(Shift.airport).where(
                    Shift.organisation_id == organisation_id,
                    Shift.accepted_at.is_(None),
                ),
                select(Post.airport)
                .join(Duty, Duty.post_id == Post.id)
                .where(
                    Duty.organisation_id == organisation_id,
                    Duty.ended_at.is_(None) | _recent_note(now),
                ),
                select(Round.airport).where(
                    Round.organisation_id == organisation_id,
                    Round.finished_at.is_(None),
                ),
            )
        )
        if may.has(code)
    )
    if airport is None:
        # Where the person stands now, else the first airport.
        airport = await session.scalar(
            select(Post.airport)
            .join(Duty, Duty.post_id == Post.id)
            .where(
                Duty.organisation_id == organisation_id,
                Duty.officer_id == org.user.id,
                Duty.ended_at.is_(None),
                may.only(Post.airport),
            )
        ) or next(iter(airports), None)
    my_round = await session.scalar(
        select(Round.id).where(
            Round.organisation_id == organisation_id,
            Round.officer_id == org.user.id,
            Round.finished_at.is_(None),
        )
    )
    if airport is None:
        return s.GuardingBoard(
            airports=[],
            airport=None,
            no_airport=not (may.everywhere or may.airports),
            shift=None,
            handover=None,
            counted_from=now - NO_SHIFT,
            posts=[],
            patrols=[],
            my_round_id=my_round,
            reports_open=None,
        )
    here = (Shift.organisation_id == organisation_id, Shift.airport == airport)
    running = await session.scalar(
        select(Shift).where(*here, Shift.handed_over_at.is_(None))
    )
    last = await session.scalar(
        select(Shift)
        .where(*here, Shift.handed_over_at.is_not(None))
        .order_by(Shift.handed_over_at.desc(), Shift.id)
        .limit(1)
    )
    since = running.started_at if running else now - NO_SHIFT
    standing = await _standing(session, organisation_id, airport, since=since, now=now)
    named = await people.names(
        session, [d.officer_id for duties in standing.duties.values() for d in duties]
    )
    shifts = {
        shift.id: shift
        for shift in await present(session, [row for row in (running, last) if row])
    }
    may_read = "guarding.reports.read" in await people.rights(session, org)
    return s.GuardingBoard(
        airports=airports,
        airport=airport,
        no_airport=False,
        shift=shifts[running.id] if running else None,
        handover=shifts[last.id] if last else None,
        counted_from=since,
        posts=[
            s.GuardBoardPost(
                id=post.id,
                name=post.name,
                archived=post.archived_at is not None,
                officers=[
                    s.GuardBoardOfficer(
                        **named.of(duty.officer_id).model_dump(),
                        duty_id=duty.id,
                        since=duty.started_at,
                        is_me=duty.officer_id == org.user.id,
                    )
                    for duty in standing.duties[post.id]
                ],
                note=s.GuardBoardNote(text=left.note, written_at=left.ended_at)
                if (left := standing.notes.get(post.id))
                and left.note is not None
                and left.ended_at is not None
                else None,
            )
            for post in standing.posts
        ],
        patrols=[
            s.GuardBoardPatrol(
                id=patrol.id,
                name=patrol.name,
                points=len(patrol.points),
                per_shift=patrol.per_shift,
                complete=count.complete,
                stopped=count.stopped,
                walking=count.walking,
                last_finished_at=count.last,
            )
            for patrol in standing.patrols
            if patrol.archived_at is None
            for count in [standing.rounds.get(patrol.id, _PatrolCount())]
        ],
        my_round_id=my_round,
        reports_open=await _open_reports(session, organisation_id, airport, now)
        if may_read
        else None,
    )
