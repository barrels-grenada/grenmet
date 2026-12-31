"""Who the duty roster has on shift now, asked without knowing who keeps the roster.

The roster is HR's, and products never import one another (ADR-0077). HR installs its
answer from its manifest's ``registrations`` (``src/hr/roster/duty.py``). With HR switched
off nobody is on shift, so a caller always needs its own answer for an empty set.
"""

import uuid
from collections.abc import Awaitable, Callable, Collection
from datetime import UTC, datetime

from sqlalchemy.ext.asyncio import AsyncSession

#: ``(session, people, now)`` to those of ``people`` who are on shift.
Roster = Callable[
    [AsyncSession, Collection[uuid.UUID], datetime], Awaitable[set[uuid.UUID]]
]

_roster: Roster | None = None


def set_roster(roster: Roster) -> None:
    """Install the module that knows who is on shift (one at a time)."""
    global _roster
    _roster = roster


async def on_shift_among(
    session: AsyncSession,
    people: Collection[uuid.UUID],
    now: datetime | None = None,
) -> set[uuid.UUID]:
    """Those of ``people`` whom a published roster has on shift now."""
    if _roster is None or not people:
        return set()
    return await _roster(session, people, now or datetime.now(UTC))
