"""Which TAF is in force at an aerodrome: one rule for everything that shows one (#4102).

A TAF is made every six hours for 24, so they overlap, and each can be amended or
cancelled. Messages with one end of validity are one TAF in its versions: an amendment
keeps the end. The check lets through no other length (``taf_schedule``), so that TAF
began 24 hours before its end, whatever start an amendment has. In force is the begun
TAF that ends last, in the version issued last; when that version is a cancellation,
none is in force.

``_standing`` is the only query that decides it. The TAF desk shows the ``place`` it is
given and works out nothing. Tested with ``tests/fixtures/taf_in_force.json``.
"""

from collections.abc import Iterable, Sequence
from datetime import datetime
from enum import Enum

from sqlalchemy import DateTime, bindparam, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.utils.datetime import utc_now

from .models import Taf, TafMessageType, TafStatus
from .taf_schedule import VALIDITY

_CNL = TafMessageType.CANCELLATION.value


class TafPlace(str, Enum):
    """Where a TAF stands among the others of its aerodrome."""

    IN_FORCE = "in_force"
    NEXT = "next"
    REPLACED = "replaced"
    CANCELLED = "cancelled"


async def _standing(
    session: AsyncSession,
    *,
    organisation_id: str,
    now: datetime,
    aerodrome: str | None = None,
) -> Sequence[Taf]:
    """The messages that count: for each aerodrome one of the TAFs that have begun, and
    one version of each that is still to come. A cancellation can be one of them."""
    begun_ends_by = bindparam("begun_ends_by", now + VALIDITY, DateTime)
    seat = func.greatest(Taf.valid_to, begun_ends_by)
    query = (
        select(Taf)
        .where(
            Taf.organisation_id == organisation_id,
            Taf.status == TafStatus.ISSUED.value,
            Taf.issued_at.is_not(None),
            Taf.valid_to > now,
        )
        .distinct(Taf.aerodrome, seat)
        .order_by(
            Taf.aerodrome, seat, Taf.valid_to.desc(), Taf.issued_at.desc(), Taf.id
        )
    )
    if aerodrome is not None:
        query = query.where(Taf.aerodrome == aerodrome)
    return (await session.scalars(query)).all()


async def in_force(
    session: AsyncSession,
    *,
    organisation_id: str,
    aerodrome: str | None = None,
    now: datetime | None = None,
) -> Sequence[Taf]:
    """The TAF in force at each aerodrome of the organisation, or at one of them."""
    now = now or utc_now()
    standing = await _standing(
        session, organisation_id=organisation_id, aerodrome=aerodrome, now=now
    )
    return [
        taf
        for taf in standing
        if taf.valid_to <= now + VALIDITY and taf.message_type != _CNL
    ]


async def stands(session: AsyncSession, taf: Taf) -> bool:
    """Whether an issued message still counts, now or when its TAF begins. It no longer
    does once another one for the same aerodrome and end of validity was issued after it,
    or once a TAF that ends later has begun, also when that one was cancelled."""
    standing = await _standing(
        session,
        organisation_id=taf.organisation_id,
        aerodrome=taf.aerodrome,
        now=utc_now(),
    )
    return any(other.id == taf.id for other in standing)


async def current_ids(session: AsyncSession, *, organisation_id: str) -> Sequence[str]:
    """The TAFs that can be amended: in force, next, or cancelled and not replaced."""
    standing = await _standing(session, organisation_id=organisation_id, now=utc_now())
    return [_speaks_for(taf) for taf in standing]


async def places(
    session: AsyncSession,
    *,
    organisation_id: str,
    tafs: Iterable[Taf],
    now: datetime | None = None,
) -> dict[str, TafPlace]:
    """The place of each of these messages that has one; one query for all of them."""
    now = now or utc_now()
    standing = await _standing(session, organisation_id=organisation_id, now=now)
    cancelled = {_speaks_for(taf) for taf in standing if taf.message_type == _CNL}
    count = {taf.id for taf in standing}
    found: dict[str, TafPlace] = {}
    for taf in tafs:
        if taf.id in cancelled:
            found[taf.id] = TafPlace.CANCELLED
        elif taf.status != TafStatus.ISSUED.value or taf.valid_to <= now:
            continue
        elif taf.id not in count:
            found[taf.id] = TafPlace.REPLACED
        elif taf.message_type != _CNL:
            begun = taf.valid_to <= now + VALIDITY
            found[taf.id] = TafPlace.IN_FORCE if begun else TafPlace.NEXT
    return found


def _speaks_for(taf: Taf) -> str:
    """A cancellation speaks for the TAF it cancelled."""
    return (taf.message_type == _CNL and taf.supersedes_id) or taf.id
