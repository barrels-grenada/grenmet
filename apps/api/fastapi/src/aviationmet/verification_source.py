"""Issued TAFs as the forecast side of TAF verification (#4102).

Registered with ``src.verification_sources`` from this module's manifest, so the
verification module reads TAFs without importing aviationmet. Only original TAFs of
the organisation asked for, as issued: an amendment or a cancellation later on never
takes the original out of the score. No author, checker or issuer leaves here.
"""

from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import verification_sources
from src.verification_sources import IssuedTaf

from .models import Taf, TafMessageType


def _naive(moment: datetime) -> datetime:
    """Naive UTC, like the columns."""
    return moment.astimezone(UTC).replace(tzinfo=None)


async def issued_tafs(
    session: AsyncSession,
    organisation_id: str,
    aerodrome: str,
    start: datetime,
    stop: datetime,
) -> list[IssuedTaf]:
    rows = await session.execute(
        select(Taf.issued_at, Taf.issued_text)
        .where(
            Taf.organisation_id == organisation_id,
            Taf.aerodrome == aerodrome,
            Taf.message_type == TafMessageType.ORIGINAL.value,
            Taf.issued_at.is_not(None),
            Taf.issued_text.is_not(None),
            Taf.valid_from >= _naive(start),
            Taf.valid_from < _naive(stop),
        )
        .order_by(Taf.issued_at, Taf.id)
    )
    return [
        IssuedTaf(issued_at.replace(tzinfo=UTC), text)
        for issued_at, text in rows
        if issued_at is not None and text is not None
    ]


def register() -> None:
    verification_sources.register_tafs(issued_tafs)
