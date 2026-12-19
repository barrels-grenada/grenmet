"""Tracked tropical system lifecycle as declared tables. No database access.

Tracked system (``TropicalSystem.status``, ``active`` or ``closed``):

    link        active only      an outlook may link a system only while it is active
    merge into  not closed as a duplicate            a merge may not continue into a
                                                     system closed as a duplicate

The close and reopen edits are not a table: ``service._closure`` takes the
target status from the request, and the reason rules stay with it. The refusal
messages stay with the callers, as they were before the table existed. Every stored
status is read through ``stored_system_state``, so an unknown value is a 409.

The weather product lifecycle (draft, publish, withdraw) stays in
``src/wxproducts/transitions.py``.
"""

from typing import Literal

from .exceptions import TropicalSystemConflict

ACTIVE: Literal["active"] = "active"
CLOSED: Literal["closed"] = "closed"
SystemStatus = Literal["active", "closed"]

#: Where an edit may take a stored status: close an active system, reopen a closed
#: one. ``service._closure`` takes the target from the request and keeps the reason
#: rules; a status left as it is is not a move.
SYSTEM_MOVES: dict[SystemStatus, frozenset[SystemStatus]] = {
    ACTIVE: frozenset({CLOSED}),
    CLOSED: frozenset({ACTIVE}),
}

_SYSTEM_STATUSES: dict[str, SystemStatus] = {ACTIVE: ACTIVE, CLOSED: CLOSED}

#: A tracked system an outlook may link: only an active one.
LINK_FROM: frozenset[SystemStatus] = frozenset({ACTIVE})


def stored_system_state(stored: str) -> SystemStatus:
    """The status a stored tracked system names. An unknown value is a 409 conflict,
    not a 500 and not a silent "active": the row needs a person to look at it."""
    try:
        return _SYSTEM_STATUSES[stored]
    except KeyError:
        raise TropicalSystemConflict(
            "The stored tracked system status is not recognised. Reload it, or ask for a review."
        ) from None


def can_link(state: SystemStatus) -> bool:
    return state in LINK_FROM


def can_merge_into(state: SystemStatus, closed_reason: str | None) -> bool:
    """A merge may not continue into a system closed as a duplicate."""
    return not (state == CLOSED and closed_reason == "duplicate")
