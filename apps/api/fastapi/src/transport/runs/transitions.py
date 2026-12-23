"""Bus run lifecycle as a declared table. No database access.

One run (``Run.status``), one move per driver mark:

    start             SCHEDULED             -> UNDER_WAY
    mark_stop         SCHEDULED, UNDER_WAY  -> UNDER_WAY  a stop was reached
    record_late_stop  ENDED                 -> ENDED      a stop mark that arrived late
    end               SCHEDULED, UNDER_WAY  -> ENDED

Marks are made offline and may arrive in any order, so a later mark may skip the
states before it, and a mark the state no longer allows changes nothing. ENDED
is final: no move leads out of it. A run is inserted SCHEDULED, which is not a
move. Changing the driver is not a move either; ``ASSIGNABLE`` is where it may
happen.

Every write to ``Run.status`` goes through ``move_run``.
"""

from typing import Literal, NamedTuple

from src.transport.models import Run, RunStatus

RunMove = Literal["start", "mark_stop", "record_late_stop", "end"]


class Transition(NamedTuple):
    allowed_from: frozenset[RunStatus]
    target: RunStatus


_S = RunStatus.SCHEDULED
_U = RunStatus.UNDER_WAY
_E = RunStatus.ENDED

TRANSITIONS: dict[RunMove, Transition] = {
    "start": Transition(frozenset({_S}), _U),
    "mark_stop": Transition(frozenset({_S, _U}), _U),
    "record_late_stop": Transition(frozenset({_E}), _E),
    "end": Transition(frozenset({_S, _U}), _E),
}

#: A run's driver may change until it has ended.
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
