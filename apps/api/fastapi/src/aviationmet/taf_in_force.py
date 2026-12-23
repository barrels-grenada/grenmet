"""Which TAF is in force at an aerodrome: one rule for everything that shows one (#4102).

A TAF is made every six hours for 24, so they overlap, and each can be amended or
cancelled. Messages with one end of validity are one TAF in its versions: an amendment
keeps the end. The check lets through no other length (``taf_schedule``), so that TAF
began 24 hours before its end, whatever start an amendment has. In force is the begun
TAF that ends last, in the version issued last; when that version is a cancellation,
none is in force.

The TAF desk has the same rule (``placesOf`` in gaa-admin's ``lib/aviationmet/taf.ts``).
Both are tested with ``tests/fixtures/taf_in_force.json``.
"""

from collections.abc import Sequence
from datetime import datetime

from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.utils.datetime import utc_now

from .models import Taf, TafMessageType, TafStatus
from .taf_schedule import VALIDITY

#: Of the versions of one TAF the one that stands comes first.
_STANDING_FIRST = (Taf.issued_at.desc(), Taf.id)


async def in_force(
    session: AsyncSession,
    *,
    organisation_id: str,
    aerodrome: str | None = None,
    now: datetime | None = None,
) -> Sequence[Taf]:
    """The TAF in force at each aerodrome of the organisation, or at one of them."""
    now = now or utc_now()
    query = (
        select(Taf)
        .where(
            Taf.organisation_id == organisation_id,
            Taf.status == TafStatus.ISSUED.value,
            Taf.issued_at.is_not(None),
            Taf.valid_to > now,
            Taf.valid_to <= now + VALIDITY,
        )
        .distinct(Taf.aerodrome)
        .order_by(Taf.aerodrome, Taf.valid_to.desc(), *_STANDING_FIRST)
    )
    if aerodrome is not None:
        query = query.where(Taf.aerodrome == aerodrome)
    cnl = TafMessageType.CANCELLATION.value
    return [taf for taf in await session.scalars(query) if taf.message_type != cnl]


async def stands(session: AsyncSession, taf: Taf) -> bool:
    """Whether an issued message still counts, now or when its TAF begins. It no longer
    does once another one for the same aerodrome and end of validity was issued after it,
    or once a TAF that ends later has begun, also when that one was cancelled."""
    newest = await session.scalar(
        select(Taf.id)
        .where(
            Taf.organisation_id == taf.organisation_id,
            Taf.aerodrome == taf.aerodrome,
            or_(
                Taf.valid_to == taf.valid_to,
                and_(Taf.valid_to > taf.valid_to, Taf.valid_to <= utc_now() + VALIDITY),
            ),
            Taf.status == TafStatus.ISSUED.value,
            Taf.issued_at.is_not(None),
        )
        .order_by(Taf.valid_to.desc(), *_STANDING_FIRST)
        .limit(1)
    )
    return newest == taf.id
