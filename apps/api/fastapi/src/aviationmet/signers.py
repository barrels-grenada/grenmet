"""The names beside the ids of the people who drafted, checked, issued or cancelled."""

from collections.abc import Sequence
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import shown_names

from .models import AviationWarning, Taf


async def names_of_signers(
    session: AsyncSession,
    rows: Sequence[AviationWarning | Taf],
    columns: Sequence[str],
) -> list[dict[str, str | None]]:
    """For each row, ``<column>_name`` for every id column: first and last name from
    the staff account, or None where nobody signed or the account has no name."""
    signed: list[dict[str, UUID | None]] = [
        {column: getattr(row, column) for column in columns} for row in rows
    ]
    names = await shown_names.names_of(
        session, {who for ids in signed for who in ids.values() if who is not None}
    )
    return [
        {
            f"{column}_name": names.get(who) if who else None
            for column, who in ids.items()
        }
        for ids in signed
    ]
