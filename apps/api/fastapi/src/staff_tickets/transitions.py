"""The states of a ticket, as one table. Every write of ``Ticket.state`` goes through it.

assign     received, in_progress -> in_progress    the team gives it to somebody
pass_on    received, in_progress -> received       it goes to the other team, new
finish     received, in_progress -> done           the team says what was done
withdraw   received, in_progress -> withdrawn      the reporter no longer needs it
reopen     done -> received                        it is still broken
"""

from typing import Literal

from src.utils.datetime import utc_now

from .exceptions import TicketConflictError
from .models import Ticket, TicketState

Move = Literal["assign", "pass_on", "finish", "withdraw", "reopen"]

OPEN = frozenset({TicketState.RECEIVED, TicketState.IN_PROGRESS})
CLOSED = frozenset({TicketState.DONE, TicketState.WITHDRAWN})

TRANSITIONS: dict[Move, tuple[frozenset[TicketState], TicketState]] = {
    "assign": (OPEN, TicketState.IN_PROGRESS),
    "pass_on": (OPEN, TicketState.RECEIVED),
    "finish": (OPEN, TicketState.DONE),
    "withdraw": (OPEN, TicketState.WITHDRAWN),
    "reopen": (frozenset({TicketState.DONE}), TicketState.RECEIVED),
}


def can_move(ticket: Ticket, move: Move) -> bool:
    return ticket.state in TRANSITIONS[move][0]


def move_ticket(ticket: Ticket, move: Move) -> None:
    if not can_move(ticket, move):
        raise TicketConflictError(
            f"A ticket that is {ticket.state.value} cannot {move.replace('_', ' ')}"
        )
    target = TRANSITIONS[move][1]
    now = utc_now()
    if ticket.state != target:
        ticket.state_changed_at = now
    ticket.state = target
    ticket.closed_at = now if target in CLOSED else None
    ticket.version += 1
