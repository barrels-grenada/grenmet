"""The registry of server count sources (ADR-0075 slice 1).

Analytics imports no product module: a product registers a function from its
manifest ``registrations`` (``register()``), and the nightly rollup calls every
registered function for one day. A source returns counts only.
"""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import date

from sqlalchemy.ext.asyncio import AsyncSession


@dataclass(frozen=True)
class CountRow:
    """One counted cell of one organisation and day (no personal data)."""

    organisation_id: str
    app: str
    event: str
    count: int
    dimension_name: str = ""
    dimension_value: str = ""


CountSource = Callable[[AsyncSession, date], Awaitable[list[CountRow]]]

_sources: dict[str, CountSource] = {}


def register_source(name: str, source: CountSource) -> None:
    """Add a source once; the same name again replaces it (a retry is harmless)."""
    _sources[name] = source


def registered() -> dict[str, CountSource]:
    return dict(_sources)
