"""Parts of a daily report that other modules fill (ADR-0067 decision 3, #1873).

The daily operations report shows what incidents, warnings and later work orders
and inspections recorded on one day, and no airport module imports another. A
module registers one section here (from its manifest's ``registrations``); the
report asks every registered section without knowing who owns it.

A source reads only the organisation, airport and period it is given. It returns
lines without names of people: the report keeps a copy of them. ``airport`` is an
ICAO location indicator, or ``None`` for an organisation whose logs name none; a
source that cannot tell the airport of a record returns it and says so.
"""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession

#: How many lines one section may give; ``DayPart.total`` counts all of them.
MAX_LINES = 100


@dataclass(frozen=True)
class DayLine:
    text: str
    at: datetime | None = None  # naive UTC
    group: str | None = None
    details: tuple[str, ...] = ()
    #: The record behind the line, as ``record_links`` names it.
    kind: str | None = None
    id: str | None = None


@dataclass(frozen=True)
class DayPart:
    total: int
    lines: list[DayLine] = field(default_factory=list)


#: ``(session, organisation_id, airport, start, stop)``: naive UTC, ``stop`` excluded.
Source = Callable[
    [AsyncSession, str, str | None, datetime, datetime], Awaitable[DayPart]
]


@dataclass(frozen=True)
class DaySection:
    #: The product whose entitlement switches it on; also the section's key.
    product: str
    title: str
    source: Source
    #: The key a reader of the report also needs, for a section with free text.
    read_key: str | None = None
    #: Shown as "not reported" while the product is off. A section that is not
    #: expected is left out of the report until its product is switched on.
    expected: bool = False


_SECTIONS: dict[str, DaySection] = {}


def register(section: DaySection) -> None:
    known = _SECTIONS.get(section.product)
    if known is not None and known != section:
        raise ValueError(f"The day section already has a source: {section.product}")
    _SECTIONS[section.product] = section


def sections() -> list[DaySection]:
    """Every registered section, expected ones first, then by title."""
    return sorted(_SECTIONS.values(), key=lambda s: (not s.expected, s.title))
