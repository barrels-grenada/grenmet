"""Bus run lifecycle as a declared table. No database access.

One run (``Run.status``), one move per driver mark or office decision:

    start             SCHEDULED             -> UNDER_WAY
    mark_stop         SCHEDULED, UNDER_WAY  -> UNDER_WAY  a stop was reached
    record_late_stop  ENDED                 -> ENDED      a stop mark that arrived late
    end               SCHEDULED, UNDER_WAY  -> ENDED
    unmark_stop       UNDER_WAY             -> UNDER_WAY  the last stop mark undone
    unmark_late_stop  ENDED                 -> ENDED      the same on an ended run
    unstart           UNDER_WAY             -> SCHEDULED  the undone mark had started it
    reopen            ENDED                 -> UNDER_WAY  ended by mistake
    reopen_unstarted  ENDED                 -> SCHEDULED  ended before it started
    cancel            SCHEDULED, UNDER_WAY  -> CANCELLED  by the office, with a reason

Marks are made offline and may arrive in any order, so a later mark may skip the
states before it, and a mark the state no longer allows changes nothing.
CANCELLED is final. ENDED is final after ``TRANSPORT_UNDO_MINUTES``: the undo
and reopen moves are refused by the service once that time has passed. A run is
inserted SCHEDULED, which is not a move. Changing the driver is not a move
either; ``ASSIGNABLE`` is where it may happen.

Every write to ``Run.status`` goes through ``move_run``.
"""

from typing import Literal, NamedTuple

from src.transport.models import Run, RunStatus

RunMove = Literal[
    "start",
    "mark_stop",
    "record_late_stop",
    "end",
    "unmark_stop",
    "unmark_late_stop",
    "unstart",
    "reopen",
    "reopen_unstarted",
    "cancel",
]


class Transition(NamedTuple):
    allowed_from: frozenset[RunStatus]
    target: RunStatus


_S = RunStatus.SCHEDULED
_U = RunStatus.UNDER_WAY
_E = RunStatus.ENDED
_C = RunStatus.CANCELLED

TRANSITIONS: dict[RunMove, Transition] = {
    "start": Transition(frozenset({_S}), _U),
    "mark_stop": Transition(frozenset({_S, _U}), _U),
    "record_late_stop": Transition(frozenset({_E}), _E),
    "end": Transition(frozenset({_S, _U}), _E),
    "unmark_stop": Transition(frozenset({_U}), _U),
    "unmark_late_stop": Transition(frozenset({_E}), _E),
    "unstart": Transition(frozenset({_U}), _S),
    "reopen": Transition(frozenset({_E}), _U),
    "reopen_unstarted": Transition(frozenset({_E}), _S),
    "cancel": Transition(frozenset({_S, _U}), _C),
}

#: A run's driver may change until it has ended or is cancelled.
ASSIGNABLE: frozenset[RunStatus] = frozenset({_S, _U})


def can_move(state: RunStatus, move: RunMove) -> bool:
    return state in TRANSITIONS[move].allowed_from


def move_run(run: Run, move: RunMove) -> bool:
    """Apply the move if the table allows it from the current state; a mark that
    comes too late is not an error, so the answer says whether it applied."""
    if not can_move(RunStatus(run.status), move):
        return False
    run.status = TRANSITIONS[move].target
    return True
