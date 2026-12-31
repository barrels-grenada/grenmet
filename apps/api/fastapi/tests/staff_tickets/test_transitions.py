"""The table of states: every move from every state, allowed or refused."""

import uuid
from typing import get_args

import pytest

from src.staff_tickets.exceptions import TicketConflictError
from src.staff_tickets.models import Ticket, TicketKind, TicketState
from src.staff_tickets.transitions import CLOSED, TRANSITIONS, Move, move_ticket
from src.utils.datetime import utc_now


def ticket(state: TicketState) -> Ticket:
    return Ticket(
        id=uuid.uuid4(),
        kind=TicketKind.OTHER,
        state=state,
        version=3,
        state_changed_at=utc_now(),
        closed_at=utc_now() if state in CLOSED else None,
    )


@pytest.mark.parametrize("move", get_args(Move))
@pytest.mark.parametrize("state", list(TicketState))
def test_every_move_from_every_state(move: Move, state: TicketState) -> None:
    allowed, target = TRANSITIONS[move]
    record = ticket(state)
    if state not in allowed:
        with pytest.raises(TicketConflictError):
            move_ticket(record, move)
        assert (record.state, record.version) == (state, 3)
        return
    move_ticket(record, move)
    assert (record.state, record.version) == (target, 4)
    assert (record.closed_at is not None) == (target in CLOSED)
