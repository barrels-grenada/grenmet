"""Public CAP warnings in force, for the sector outlook and the forecast PDF (#3249).

``wxproducts`` shows the warnings in force next to its own bulletins. Both are
products and products never import one another (ADR-0077), so they meet here:
``cap`` registers its source from its manifest's ``registrations``, and
``wxproducts`` asks this module without knowing who answers.

Plain data in, plain data out. With no source registered (CAP switched off) the
answer is an empty list.
"""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession


@dataclass(frozen=True)
class ActiveWarning:
    """One published public warning, from its English info block when it has one."""

    identifier: str
    sent: datetime | None
    event: str
    certainty: str
    severity: str
    description: str | None
    instruction: str | None
    onset: datetime | None
    effective: datetime | None
    expires: datetime | None
    #: CAP ``parameter`` values by name; the first of a repeated name wins.
    parameters: dict[str, str] = field(default_factory=dict)
    #: ``areaDesc`` of every area of that info block.
    areas: tuple[str, ...] = ()
    #: The warning has parts that are not over and not in this list. Said once for each
    #: warning.
    more_parts: bool = False


@dataclass(frozen=True)
class ActiveWarnings:
    """The warnings read, and whether these are all of them."""

    warnings: list[ActiveWarning]
    complete: bool = True


ActiveWarningSource = Callable[
    [AsyncSession, datetime, datetime | None, datetime | None],
    Awaitable[ActiveWarnings],
]

_source: ActiveWarningSource | None = None


def register_source(source: ActiveWarningSource) -> None:
    """Install the one source of warnings in force."""
    global _source
    if _source is not None and _source is not source:
        raise ValueError("Advisories already have a warning source")
    _source = source


async def active_warnings(
    session: AsyncSession,
    now: datetime,
    until: datetime | None = None,
    at: datetime | None = None,
) -> ActiveWarnings:
    """The warnings in force at ``now`` or to come.

    With ``until``, those that begin by then, one entry for each warning. Without it,
    for a product issued at ``at``, a warning with several parts has up to three: the
    strongest in force now, the strongest in force at the issue and the strongest of all.
    A warning over by the issue is still given.
    """
    return (
        ActiveWarnings([])
        if _source is None
        else await _source(session, now, until, at)
    )
