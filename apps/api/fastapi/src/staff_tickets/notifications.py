"""What the bell and the email say about tickets.

Only the reference and the kind: what somebody typed stays behind the sign-in. The team
hears of a new ticket (``kinds.Hears``), the person who has it of an answer, the reporter
when it is done.
"""

import uuid
from collections.abc import Collection
from urllib.parse import urlsplit

from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import apps
from src.auth.config import auth_settings
from src.notifications import events
from src.notifications import service as notification_service
from src.notifications.events import EventDef
from src.staff.on_shift import on_shift_among

from . import access
from .kinds import TEAMS, Hears
from .models import Ticket, TicketEvent

RECEIVED = "staff_tickets.received"
ASSIGNED = "staff_tickets.assigned"
ANSWERED = "staff_tickets.answered"
REOPENED = "staff_tickets.reopened"
FINISHED = "staff_tickets.finished"

ENTITY = "staff_ticket"
_TEAM = events.Audience(permissions=tuple(team.key for team in TEAMS.values()))
_LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1", "::1", "0.0.0.0"})


def register() -> None:
    for event in (
        EventDef(
            key=RECEIVED,
            label="New ticket for your team",
            description="Somebody reported something your team handles.",
            audience="The team of the ticket; for Something else, who is on shift",
            title="New ticket {{ reference }}",
            body="{{ kind }}. Open it to read what was reported.",
            variables=("reference", "kind"),
            receivers=_TEAM,
        ),
        EventDef(
            key=ASSIGNED,
            label="Ticket given to you",
            description="A colleague gave you a ticket to handle.",
            audience="The person the ticket was given to",
            title="Ticket {{ reference }} is yours",
            body="{{ kind }}. A colleague gave it to you.",
            variables=("reference", "kind"),
            receivers=_TEAM,
        ),
        EventDef(
            key=ANSWERED,
            label="Message on a ticket",
            description="Somebody wrote on a ticket you reported or handle.",
            audience="The other side: the reporter, or who handles the ticket",
            title="New message on {{ reference }}",
            body="Open the ticket to read it.",
            variables=("reference", "kind"),
            receivers=events.EMPLOYEES,
        ),
        EventDef(
            key=REOPENED,
            label="Ticket opened again",
            description="Something your team finished is still not right.",
            audience="The team of the ticket; for Something else, who is on shift",
            title="Ticket {{ reference }} is open again",
            body="{{ kind }}. Open it to read what is still wrong.",
            variables=("reference", "kind"),
            receivers=_TEAM,
        ),
        EventDef(
            key=FINISHED,
            label="Your ticket is done",
            description="The team finished what you reported.",
            audience="The person who reported it",
            title="Ticket {{ reference }} is done",
            body="Open it to read what was done, or to say that it is still broken.",
            variables=("reference", "kind"),
            receivers=events.EMPLOYEES,
        ),
    ):
        events.register(event)


def reference(number: int) -> str:
    return f"T-{number:05d}"


def link(ticket: Ticket) -> str | None:
    """The ticket in Operations. None when that app has no address a person can open:
    a process without ``OPS_APP_URL`` has the local default."""
    base = apps.get_app("ops").url
    host = urlsplit(base).hostname or ""
    if not host or (auth_settings.ENVIRONMENT != "local" and host in _LOCAL_HOSTS):
        return None
    return f"{base}/tickets/{ticket.id}"


async def who_hears(
    session: AsyncSession, ticket: Ticket, event: TicketEvent
) -> set[uuid.UUID]:
    """Without who wrote it, before the shift is asked: the only duty manager on shift
    can report something too, and then the others hear."""
    team = await access.team_of(session, ticket.organisation_id, ticket.kind)
    team = team - {event.author_user_id}
    if TEAMS[ticket.kind].hears is Hears.EVERYBODY:
        return team
    return await on_shift_among(session, team) or team


async def _tell(
    session: AsyncSession,
    key: str,
    ticket: Ticket,
    event: TicketEvent,
    people: Collection[uuid.UUID],
) -> None:
    await notification_service.notify(
        session,
        event_key=key,
        organisation_id=ticket.organisation_id,
        recipients=people,
        context={
            "reference": reference(ticket.number),
            "kind": TEAMS[ticket.kind].label,
        },
        link_path=link(ticket),
        entity_type=ENTITY,
        entity_id=str(ticket.id),
        dedupe_key=f"{key}:{event.id}",
        exclude=(event.author_user_id,),
        # Nobody outside the ticket hears of it, whatever roles are set.
        recipients_only=True,
    )


async def received(session: AsyncSession, ticket: Ticket, event: TicketEvent) -> None:
    people = await who_hears(session, ticket, event)
    await _tell(session, RECEIVED, ticket, event, people)


async def assigned(session: AsyncSession, ticket: Ticket, event: TicketEvent) -> None:
    if ticket.assignee_user_id:
        await _tell(session, ASSIGNED, ticket, event, [ticket.assignee_user_id])


async def _reporter(session: AsyncSession, ticket: Ticket) -> set[uuid.UUID]:
    """Nobody, once they no longer work there: they cannot open the ticket."""
    return await access.employed_among(
        session, ticket.organisation_id, {ticket.reporter_user_id}
    )


async def _handlers(
    session: AsyncSession, ticket: Ticket, event: TicketEvent
) -> set[uuid.UUID]:
    """Who has the ticket, while they are in its team; else who hears of a new one. A
    ticket of the shift is told to the shift too: who has it may be at home."""
    team = await access.team_of(session, ticket.organisation_id, ticket.kind)
    if ticket.assignee_user_id not in team:
        return await who_hears(session, ticket, event)
    if TEAMS[ticket.kind].hears is Hears.EVERYBODY:
        return {ticket.assignee_user_id}
    return {ticket.assignee_user_id} | await who_hears(session, ticket, event)


async def answered(session: AsyncSession, ticket: Ticket, event: TicketEvent) -> None:
    people = (
        await _handlers(session, ticket, event)
        if event.author_user_id == ticket.reporter_user_id
        else await _reporter(session, ticket)
    )
    await _tell(session, ANSWERED, ticket, event, people)


async def reopened(session: AsyncSession, ticket: Ticket, event: TicketEvent) -> None:
    people = await who_hears(session, ticket, event)
    await _tell(session, REOPENED, ticket, event, people)


async def finished(session: AsyncSession, ticket: Ticket, event: TicketEvent) -> None:
    await _tell(session, FINISHED, ticket, event, await _reporter(session, ticket))
