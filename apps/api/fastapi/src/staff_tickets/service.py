"""Reporting a ticket, handling it and reading it. Flushes only; the route commits."""

import logging
import uuid
from collections.abc import AsyncIterator, Collection, Sequence
from contextlib import asynccontextmanager
from datetime import timedelta

from sqlalchemy import ColumnElement, func, select
from sqlalchemy import text as sql
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import shown_names
from src.rate_limit import hit_within
from src.utils.datetime import utc_now

from . import access, notifications
from .access import Context
from .exceptions import (
    NotYourTicketError,
    TicketConflictError,
    TicketNotFoundError,
    TooManyTicketsError,
)
from .kinds import REOPEN_DAYS, TEAMS
from .models import Ticket, TicketAction, TicketEvent, TicketKind, TicketState
from .schemas import (
    TicketCreate,
    TicketDetailPublic,
    TicketEventPublic,
    TicketKindPublic,
    TicketMessageCreate,
    TicketOptionsPublic,
    TicketPerson,
    TicketPublic,
    TicketRights,
    TicketTeamPublic,
)
from .transitions import CLOSED, OPEN, Move, can_move, move_ticket

logger = logging.getLogger(__name__)

#: For one person. A new ticket, a message and a step each ring somebody's phone.
TICKETS_AN_HOUR = "20/hour"
MESSAGES_AN_HOUR = "60/hour"
STEPS_AN_HOUR = "120/hour"

#: How long a write waits for another one: shorter than Operations waits for an answer.
PATIENCE = "5s"
LOCK_NOT_AVAILABLE = "55P03"

CHANGED = "The ticket changed since you opened it. Read it again."


# --- Reading -------------------------------------------------------------------


async def options(session: AsyncSession, ctx: Context) -> TicketOptionsPublic:
    waiting = {
        (kind, state): count
        for kind, state, count in (
            await session.execute(
                select(Ticket.kind, Ticket.state, func.count())
                .where(
                    Ticket.organisation_id == ctx.organisation_id,
                    Ticket.kind.in_(ctx.teams),
                    Ticket.state.in_(OPEN),
                )
                .group_by(Ticket.kind, Ticket.state)
            )
        ).all()
    }
    return TicketOptionsPublic(
        kinds=[
            TicketKindPublic(
                kind=kind,
                open=bool(await access.team_of(session, ctx.organisation_id, kind)),
            )
            for kind in TEAMS
        ],
        teams=[
            TicketTeamPublic(
                kind=kind,
                received=waiting.get((kind, TicketState.RECEIVED), 0),
                in_progress=waiting.get((kind, TicketState.IN_PROGRESS), 0),
            )
            for kind in TEAMS
            if kind in ctx.teams
        ],
    )


async def _page(
    session: AsyncSession,
    where: Sequence[ColumnElement[bool]],
    *,
    oldest_first: bool,
    skip: int,
    limit: int,
) -> tuple[list[Ticket], int]:
    total = await session.scalar(select(func.count()).select_from(Ticket).where(*where))
    order = (
        (Ticket.reported_at.asc(), Ticket.number.asc())
        if oldest_first
        else (Ticket.reported_at.desc(), Ticket.number.desc())
    )
    rows = await session.scalars(
        select(Ticket).where(*where).order_by(*order).offset(skip).limit(limit)
    )
    return list(rows.all()), total or 0


async def list_mine(
    session: AsyncSession, ctx: Context, *, closed: bool, skip: int, limit: int
) -> tuple[list[Ticket], int]:
    return await _page(
        session,
        [
            Ticket.organisation_id == ctx.organisation_id,
            Ticket.reporter_user_id == ctx.user.id,
            Ticket.state.in_(CLOSED if closed else OPEN),
        ],
        oldest_first=False,
        skip=skip,
        limit=limit,
    )


async def list_team(
    session: AsyncSession,
    ctx: Context,
    kind: TicketKind,
    *,
    state: TicketState,
    mine: bool,
    skip: int,
    limit: int,
) -> tuple[list[Ticket], int]:
    access.require_team(ctx, kind)
    where = [
        Ticket.organisation_id == ctx.organisation_id,
        Ticket.kind == kind,
        Ticket.state == state,
    ]
    if mine:
        where.append(Ticket.assignee_user_id == ctx.user.id)
    # What waits longest comes first; what is finished, the newest.
    return await _page(
        session, where, oldest_first=state in OPEN, skip=skip, limit=limit
    )


async def team_people(
    session: AsyncSession, ctx: Context, kind: TicketKind
) -> list[TicketPerson]:
    access.require_team(ctx, kind)
    names = await shown_names.names_of(
        session, await access.team_of(session, ctx.organisation_id, kind)
    )
    return sorted(
        (TicketPerson(id=user_id, name=name) for user_id, name in names.items()),
        key=lambda person: (person.name is None, person.name or "", str(person.id)),
    )


@asynccontextmanager
async def _patiently(session: AsyncSession, message: str) -> AsyncIterator[None]:
    """A lock taken inside is waited for only ``PATIENCE`` long; then ``message``."""
    await session.execute(
        sql("SELECT set_config('lock_timeout', :value, true)"), {"value": PATIENCE}
    )
    try:
        yield
    except DBAPIError as error:
        if getattr(error.orig, "sqlstate", None) != LOCK_NOT_AVAILABLE:
            raise
        await session.rollback()
        raise TicketConflictError(message) from None
    await session.execute(sql("SET LOCAL lock_timeout TO DEFAULT"))


async def load(
    session: AsyncSession, ctx: Context, ticket_id: uuid.UUID, *, to_change: bool
) -> Ticket:
    """The ticket under its lock. A reader takes a shared one, so that it cannot go to
    another team between this check and reading its history."""
    query = (
        select(Ticket)
        .where(Ticket.id == ticket_id)
        .with_for_update(read=not to_change)
        .execution_options(populate_existing=True)
    )
    if to_change:
        async with _patiently(
            session, "The ticket is being changed. Try again in a moment."
        ):
            ticket = await session.scalar(query)
    else:
        ticket = await session.scalar(query)
    if ticket is None or not access.may_open(ctx, ticket):
        raise TicketNotFoundError
    if to_change:
        await access.require_unchanged(session, ctx)
    return ticket


async def events_of(session: AsyncSession, ticket: Ticket) -> list[TicketEvent]:
    rows = await session.scalars(
        select(TicketEvent)
        .where(TicketEvent.ticket_id == ticket.id)
        .order_by(TicketEvent.position)
    )
    return list(rows.all())


# --- Steps ---------------------------------------------------------------------


async def _record(
    session: AsyncSession,
    ctx: Context,
    ticket: Ticket,
    action: TicketAction,
    *,
    text: str | None = None,
    person: uuid.UUID | None = None,
    kind: TicketKind | None = None,
    once: uuid.UUID | None = None,
) -> TicketEvent:
    event = TicketEvent(
        ticket_id=ticket.id,
        action=action,
        author_user_id=ctx.user.id,
        person_user_id=person,
        kind=kind,
        text=text,
        once_key=once,
    )
    session.add(event)
    await session.flush()
    logger.info(
        "Staff ticket %s",
        action.value,
        extra={"actor_id": str(ctx.user.id), "organisation_id": ticket.organisation_id},
    )
    return event


async def _sent_before(
    session: AsyncSession, ctx: Context, body: TicketCreate
) -> Ticket | None:
    ticket = await session.scalar(
        select(Ticket).where(
            Ticket.reporter_user_id == ctx.user.id, Ticket.once_key == body.once
        )
    )
    if ticket is not None and (ticket.what, ticket.place) != (body.what, body.place):
        # Not the kind: the team may have passed the first one on.
        raise TicketConflictError("This form was already sent with other words")
    return ticket


async def _require_open(
    session: AsyncSession, organisation_id: str, kind: TicketKind
) -> None:
    """Nobody has the team's role yet: a ticket would lie unread, so it is refused."""
    if not await access.team_of(session, organisation_id, kind):
        logger.warning(
            "Nobody handles this kind of staff ticket",
            extra={"organisation_id": organisation_id, "area": "staff_tickets"},
        )
        raise TicketConflictError("Nobody handles this kind of ticket yet")


async def report(session: AsyncSession, ctx: Context, body: TicketCreate) -> Ticket:
    # The same form twice at the same moment: the second waits here, finds the first
    # one saved, and is neither a new ticket nor one too many.
    lock = func.hashtextextended(f"staff-ticket-report:{ctx.user.id}", 0)
    async with _patiently(
        session, "This form is still being saved. Try again in a moment."
    ):
        await session.execute(select(func.pg_advisory_xact_lock(lock)))
    if earlier := await _sent_before(session, ctx, body):
        return earlier
    await _require_open(session, ctx.organisation_id, body.kind)
    if not await hit_within(TICKETS_AN_HOUR, "staff-ticket-reports", str(ctx.user.id)):
        raise TooManyTicketsError
    ticket = Ticket(
        organisation_id=ctx.organisation_id,
        kind=body.kind,
        state=TicketState.RECEIVED,
        what=body.what,
        place=body.place,
        reporter_user_id=ctx.user.id,
        once_key=body.once,
    )
    session.add(ticket)
    await session.flush()
    event = await _record(session, ctx, ticket, TicketAction.REPORTED)
    await notifications.received(session, ticket, event)
    return ticket


async def _load_for_step(
    session: AsyncSession, ctx: Context, ticket_id: uuid.UUID, version: int
) -> Ticket:
    ticket = await load(session, ctx, ticket_id, to_change=True)
    if ticket.version != version:
        raise TicketConflictError(CHANGED)
    return ticket


async def _move(ctx: Context, ticket: Ticket, move: Move) -> None:
    """Only a step that goes through counts for the hourly limit."""
    if can_move(ticket, move) and not await hit_within(
        STEPS_AN_HOUR, "staff-ticket-steps", str(ctx.user.id)
    ):
        raise TooManyTicketsError
    move_ticket(ticket, move)


async def assign(
    session: AsyncSession,
    ctx: Context,
    ticket_id: uuid.UUID,
    *,
    version: int,
    person_id: uuid.UUID,
) -> Ticket:
    ticket = await _load_for_step(session, ctx, ticket_id, version)
    access.require_team(ctx, ticket.kind)
    if person_id != ctx.user.id and person_id not in await access.team_of(
        session, ticket.organisation_id, ticket.kind
    ):
        raise TicketConflictError("That person is not in the team of this ticket")
    if ticket.assignee_user_id == person_id and ticket.state in OPEN:
        return ticket
    await _move(ctx, ticket, "assign")
    ticket.assignee_user_id = person_id
    event = await _record(session, ctx, ticket, TicketAction.ASSIGNED, person=person_id)
    await notifications.assigned(session, ticket, event)
    return ticket


async def pass_on(
    session: AsyncSession,
    ctx: Context,
    ticket_id: uuid.UUID,
    *,
    version: int,
    kind: TicketKind,
    text: str | None,
) -> Ticket:
    ticket = await _load_for_step(session, ctx, ticket_id, version)
    access.require_team(ctx, ticket.kind)
    if ticket.kind == kind:
        raise TicketConflictError("The ticket is already with that team")
    await _require_open(session, ticket.organisation_id, kind)
    await _move(ctx, ticket, "pass_on")
    ticket.kind = kind
    ticket.assignee_user_id = None
    event = await _record(
        session, ctx, ticket, TicketAction.PASSED_ON, kind=kind, text=text
    )
    await notifications.received(session, ticket, event)
    return ticket


async def finish(
    session: AsyncSession,
    ctx: Context,
    ticket_id: uuid.UUID,
    *,
    version: int,
    text: str,
) -> Ticket:
    ticket = await _load_for_step(session, ctx, ticket_id, version)
    access.require_team(ctx, ticket.kind)
    await _move(ctx, ticket, "finish")
    if ticket.assignee_user_id is None:
        ticket.assignee_user_id = ctx.user.id
    event = await _record(session, ctx, ticket, TicketAction.FINISHED, text=text)
    await notifications.finished(session, ticket, event)
    return ticket


def _too_old_to_reopen(ticket: Ticket) -> bool:
    return ticket.closed_at is not None and (
        ticket.closed_at < utc_now() - timedelta(days=REOPEN_DAYS)
    )


async def reopen(
    session: AsyncSession,
    ctx: Context,
    ticket_id: uuid.UUID,
    *,
    version: int,
    text: str,
) -> Ticket:
    """The reporter says it is still broken, or the team closed it by mistake."""
    ticket = await _load_for_step(session, ctx, ticket_id, version)
    if can_move(ticket, "reopen") and _too_old_to_reopen(ticket):
        raise TicketConflictError(
            f"Closed more than {REOPEN_DAYS} days ago. Report it as a new ticket."
        )
    if can_move(ticket, "reopen"):
        await _require_open(session, ticket.organisation_id, ticket.kind)
    await _move(ctx, ticket, "reopen")
    ticket.assignee_user_id = None
    event = await _record(session, ctx, ticket, TicketAction.REOPENED, text=text)
    await notifications.reopened(session, ticket, event)
    return ticket


async def withdraw(
    session: AsyncSession, ctx: Context, ticket_id: uuid.UUID, *, version: int
) -> Ticket:
    ticket = await _load_for_step(session, ctx, ticket_id, version)
    if not access.is_reporter(ctx, ticket):
        raise NotYourTicketError("Only the person who reported it can withdraw it")
    await _move(ctx, ticket, "withdraw")
    await _record(session, ctx, ticket, TicketAction.WITHDRAWN)
    return ticket


async def write(
    session: AsyncSession, ctx: Context, ticket_id: uuid.UUID, body: TicketMessageCreate
) -> Ticket:
    # The lock also puts two sendings of one message in a row.
    ticket = await load(session, ctx, ticket_id, to_change=True)
    earlier = await session.scalar(
        select(TicketEvent).where(
            TicketEvent.ticket_id == ticket.id,
            TicketEvent.author_user_id == ctx.user.id,
            TicketEvent.once_key == body.once,
        )
    )
    if earlier is not None:
        if earlier.text != body.text:
            raise TicketConflictError("This form was already sent with other words")
        return ticket
    if ticket.kind != body.kind:
        raise TicketConflictError("The ticket went to another team")
    if ticket.state in CLOSED:
        raise TicketConflictError("The ticket is closed")
    if not await hit_within(
        MESSAGES_AN_HOUR, "staff-ticket-messages", str(ctx.user.id)
    ):
        raise TooManyTicketsError
    event = await _record(
        session, ctx, ticket, TicketAction.MESSAGE, text=body.text, once=body.once
    )
    await notifications.answered(session, ticket, event)
    return ticket


# --- Answers -------------------------------------------------------------------


async def _rights(session: AsyncSession, ctx: Context, ticket: Ticket) -> TicketRights:
    team = access.handles(ctx, ticket)
    reopen = can_move(ticket, "reopen") and not _too_old_to_reopen(ticket)
    return TicketRights(
        assign=team and can_move(ticket, "assign"),
        pass_on=team and can_move(ticket, "pass_on"),
        finish=team and can_move(ticket, "finish"),
        withdraw=access.is_reporter(ctx, ticket) and can_move(ticket, "withdraw"),
        reopen=reopen
        and bool(await access.team_of(session, ticket.organisation_id, ticket.kind)),
        write=ticket.state in OPEN,
    )


async def _names(
    session: AsyncSession, ids: Collection[uuid.UUID | None]
) -> dict[uuid.UUID, str | None]:
    return await shown_names.names_of(session, {i for i in ids if i is not None})


def _person(
    names: dict[uuid.UUID, str | None], user_id: uuid.UUID | None
) -> TicketPerson | None:
    return TicketPerson(id=user_id, name=names.get(user_id)) if user_id else None


def _public(
    ctx: Context, ticket: Ticket, names: dict[uuid.UUID, str | None]
) -> TicketPublic:
    return TicketPublic(
        id=ticket.id,
        reference=notifications.reference(ticket.number),
        kind=ticket.kind,
        state=ticket.state,
        what=ticket.what,
        place=ticket.place,
        reporter=TicketPerson(
            id=ticket.reporter_user_id, name=names.get(ticket.reporter_user_id)
        ),
        assignee=_person(names, ticket.assignee_user_id),
        is_mine=access.is_reporter(ctx, ticket),
        version=ticket.version,
        reported_at=ticket.reported_at,
        state_changed_at=ticket.state_changed_at,
    )


async def to_list(
    session: AsyncSession, ctx: Context, tickets: Sequence[Ticket]
) -> list[TicketPublic]:
    names = await _names(
        session,
        {t.reporter_user_id for t in tickets} | {t.assignee_user_id for t in tickets},
    )
    return [_public(ctx, ticket, names) for ticket in tickets]


async def to_detail(
    session: AsyncSession, ctx: Context, ticket: Ticket
) -> TicketDetailPublic:
    events = await events_of(session, ticket)
    names = await _names(
        session,
        {ticket.reporter_user_id, ticket.assignee_user_id}
        | {e.author_user_id for e in events}
        | {e.person_user_id for e in events},
    )
    return TicketDetailPublic(
        **_public(ctx, ticket, names).model_dump(),
        events=[
            TicketEventPublic(
                id=event.id,
                action=event.action,
                author=TicketPerson(
                    id=event.author_user_id, name=names.get(event.author_user_id)
                ),
                person=_person(names, event.person_user_id),
                kind=event.kind,
                text=event.text,
                at=event.at,
            )
            for event in events
        ],
        can=await _rights(session, ctx, ticket),
    )
