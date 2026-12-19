"""Aerodrome weather reports for other modules (#2888; ADR-0077, ADR-0079).

An incident records the METAR or SPECI nearest its time. The Met Service's
observations are listed by ``aviation_reports``, and incidents must not import
another product (ADR-0077), so the two meet here: ``aviation_reports`` registers
a source from its manifest's ``registrations``, and a module that needs a report asks this
module without knowing who provides it.

A lookup rather than an event (ADR-0079 decision 6, amended 7 Dec 2026):
observations reach the store from outside the API, so no code here sees one
arrive, and an incident can be reported long after it happened, so it needs
the report from any past time, not a short window fed by events.

"Nearest" means the report closest to the time, looked for from ``BEFORE`` to
``AFTER`` it (routine METARs come every hour or half hour; a SPECI marks a
change in between, ICAO Annex 3). With no source registered (``aviation_reports``
switched off) or nothing observed, there is no report and the caller asks for
one to be typed in. Aerodrome reports are public, so no organisation boundary
applies.
"""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import datetime, timedelta

BEFORE = timedelta(minutes=90)
AFTER = timedelta(minutes=30)


@dataclass(frozen=True)
class AerodromeReport:
    station: str
    observed_at: datetime  # naive UTC
    text: str


#: ``(station, at)`` to the report nearest ``at`` (naive UTC), or ``None``.
Source = Callable[[str, datetime], Awaitable[AerodromeReport | None]]

_source: Source | None = None


def register(source: Source) -> None:
    """Install the one source of aerodrome reports."""
    global _source
    if _source is not None and _source is not source:
        raise ValueError("Aerodrome reports already have a source")
    _source = source


async def nearest(station: str, at: datetime) -> AerodromeReport | None:
    """The report of ``station`` nearest ``at`` (naive UTC), or ``None``."""
    if _source is None:
        return None
    return await _source(station, at)
