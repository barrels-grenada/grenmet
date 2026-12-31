"""Who may read the log entries about passes in the daily report (#1873, #1888)."""

from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations import day_sections

#: As ``RECORD_KIND`` in ``service.py``, which cannot be imported this early:
#: registrations run before the database module is ready.
KIND = "passes.access_pass"


async def _no_airport(
    _session: AsyncSession, _organisation_id: str, _ids: list[str]
) -> dict[str, str | None]:
    """A pass belongs to the organisation and names no airport; the report says so."""
    return {}


def register() -> None:
    day_sections.register_entries(
        day_sections.EntrySource(
            kind=KIND,
            title="Access passes",
            read_key="passes.applications.read",
            airports=_no_airport,
        )
    )
