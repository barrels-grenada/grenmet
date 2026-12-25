"""Parts of a daily report that other modules fill (ADR-0067 decision 3, #1873).

The daily operations report shows what incidents, warnings and later work orders
and inspections recorded on one day, and no airport module imports another. A
module registers one section here (from its manifest's ``registrations``); the
report asks every registered section without knowing who owns it.

A source reads only the organisation, airport and period it is given. It returns
lines without names of people: the report keeps a copy of them. ``airport`` is an
ICAO location indicator, or ``None`` for an organisation whose logs name none; a
source that cannot tell the airport of a record returns it and says so.

A module that posts automatic entries to the operations log also registers one
``EntrySource`` for its record kind. Those entries carry the module's own words, so
in the report they keep the module's read key and the airport of the record,
whatever log they landed in. An entry of a kind nobody registered is left out.
"""

from collections.abc import Awaitable, Callable, Mapping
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


#: ``(session, organisation_id)`` to every airport the module's records name. ``None``
#: in it stands for records that name none.
NamedAirports = Callable[[AsyncSession, str], Awaitable[set[str | None]]]

#: ``(session, organisation_id, airport, start, stop)``: naive UTC, ``stop`` excluded.
Source = Callable[
    [AsyncSession, str, str | None, datetime, datetime], Awaitable[DayPart]
]


@dataclass(frozen=True)
class DaySection:
    #: The product whose entitlement switches it on; also the section's key.
    product: str
    title: str
    #: The key a reader of the report also needs. Always written out: ``None`` says
    #: that whoever may read the report may read this part.
    read_key: str | None
    source: Source
    #: Shown as "not reported" while the product is off. A section that is not
    #: expected is left out of the report until its product is switched on.
    expected: bool = False
    #: The airports that need a report for this section, also when no log or project is
    #: set to them. ``None``: the section never adds an airport.
    named_airports: NamedAirports | None = None
    #: The section tells what happened, so ``stop`` is the moment the report is made
    #: when that comes before the end of the day. Otherwise it is the end of the day,
    #: and a warning already issued for the evening is in an early report.
    until_now: bool = False


#: ``(session, organisation_id, ids)`` to the airport of each record by id; ``None``
#: or no answer means that the record names none.
Airports = Callable[[AsyncSession, str, list[str]], Awaitable[Mapping[str, str | None]]]


@dataclass(frozen=True)
class EntrySource:
    """How the report treats automatic log entries about one kind of record."""

    #: The record kind on the entry, for example ``incidents.incident``.
    kind: str
    title: str
    #: As on ``DaySection``: written out, ``None`` for "no key".
    read_key: str | None
    #: ``None`` for a record that is about every airport, such as a national warning.
    airports: Airports | None


_SECTIONS: dict[str, DaySection] = {}
_ENTRY_SOURCES: dict[str, EntrySource] = {}


def register(section: DaySection) -> None:
    known = _SECTIONS.get(section.product)
    if known is not None and known != section:
        raise ValueError(f"The day section already has a source: {section.product}")
    _SECTIONS[section.product] = section


def register_entries(source: EntrySource) -> None:
    known = _ENTRY_SOURCES.get(source.kind)
    if known is not None and known != source:
        raise ValueError(f"The record kind already has an entry source: {source.kind}")
    _ENTRY_SOURCES[source.kind] = source


def entry_source(kind: str | None) -> EntrySource | None:
    return _ENTRY_SOURCES.get(kind) if kind else None


def titles_of(read_key: str) -> list[str]:
    """What in the report a key opens, in words."""
    found = [s.title for s in _SECTIONS.values() if s.read_key == read_key]
    found += [s.title for s in _ENTRY_SOURCES.values() if s.read_key == read_key]
    return sorted(set(found))


def sections() -> list[DaySection]:
    """Every registered section, expected ones first, then by title."""
    return sorted(_SECTIONS.values(), key=lambda s: (not s.expected, s.title))
