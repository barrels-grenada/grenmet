"""Briefing record and SIGMET coordination log (#4103). Routers commit; these flush.

Both are insert-only records kept at least two years (``RETENTION``)."""

from collections.abc import Sequence
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import ColumnElement, Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.exceptions import AppValidationError
from src.pagination import PaginationParams
from src.utils.datetime import utc_now

from .exceptions import RecordNotFoundError
from .models import Briefing, SigmetCoordination
from .schemas_briefing import BriefingCreate, CoordinationCreate
from .service import naive_utc

#: PANS-MET: briefing records are kept two years at least; 731 days covers a leap year.
RETENTION = timedelta(days=731)
#: Clock difference tolerated between the desk and the server.
FUTURE_TOLERANCE = timedelta(minutes=5)
MAX_BACKDATE = timedelta(days=7)


def _past(moment: datetime, name: str) -> datetime:
    naive = naive_utc(moment)
    if naive > utc_now() + FUTURE_TOLERANCE:
        raise AppValidationError(f"{name} cannot be in the future")
    if naive < utc_now() - MAX_BACKDATE:
        raise AppValidationError(f"{name} cannot be more than 7 days in the past")
    return naive


async def _page[T](
    session: AsyncSession,
    query: Select[tuple[T]],
    order: Sequence[ColumnElement[Any]],
    pagination: PaginationParams,
) -> tuple[Sequence[T], int]:
    count = await session.scalar(select(func.count()).select_from(query.subquery()))
    rows = await session.scalars(
        query.order_by(*order).offset(pagination.skip).limit(pagination.limit)
    )
    return rows.all(), int(count or 0)


async def create_briefing(
    session: AsyncSession,
    *,
    organisation_id: str,
    author: User,
    payload: BriefingCreate,
) -> Briefing:
    at = _past(payload.briefed_at, "The briefing time")
    row = Briefing(
        organisation_id=organisation_id,
        recipient_type=payload.recipient_type.value,
        recipient_name=payload.recipient_name.strip(),
        aerodrome=payload.aerodrome,
        channel=payload.channel.value,
        briefed_at=at,
        summary=payload.summary.strip(),
        briefed_by=author.id,
        retain_until=at + RETENTION,
    )
    session.add(row)
    await session.flush()
    return row


async def list_briefings(
    session: AsyncSession,
    *,
    organisation_id: str,
    aerodrome: str | None,
    since: datetime | None,
    until: datetime | None,
    pagination: PaginationParams,
) -> tuple[Sequence[Briefing], int]:
    query = select(Briefing).where(Briefing.organisation_id == organisation_id)
    if aerodrome:
        query = query.where(Briefing.aerodrome == aerodrome.upper())
    if since is not None:
        query = query.where(Briefing.briefed_at >= naive_utc(since))
    if until is not None:
        query = query.where(Briefing.briefed_at < naive_utc(until))
    return await _page(
        session, query, (Briefing.briefed_at.desc(), Briefing.id.desc()), pagination
    )


async def get_briefing(
    session: AsyncSession, *, organisation_id: str, briefing_id: str
) -> Briefing:
    row = await session.scalar(
        select(Briefing).where(
            Briefing.id == briefing_id, Briefing.organisation_id == organisation_id
        )
    )
    if row is None:
        raise RecordNotFoundError("Briefing")
    return row


async def create_coordination(
    session: AsyncSession,
    *,
    organisation_id: str,
    author: User,
    payload: CoordinationCreate,
) -> SigmetCoordination:
    at = _past(payload.coordinated_at, "The coordination time")
    row = SigmetCoordination(
        organisation_id=organisation_id,
        fir=payload.fir,
        sigmet_ref=payload.sigmet_ref.strip(),
        counterpart=payload.counterpart.strip(),
        direction=payload.direction.value,
        channel=payload.channel.value,
        coordinated_at=at,
        note=payload.note.strip(),
        logged_by=author.id,
        retain_until=at + RETENTION,
    )
    session.add(row)
    await session.flush()
    return row


async def list_coordination(
    session: AsyncSession,
    *,
    organisation_id: str,
    sigmet_ref: str | None,
    fir: str | None,
    pagination: PaginationParams,
) -> tuple[Sequence[SigmetCoordination], int]:
    query = select(SigmetCoordination).where(
        SigmetCoordination.organisation_id == organisation_id
    )
    if sigmet_ref:
        query = query.where(SigmetCoordination.sigmet_ref == sigmet_ref)
    if fir:
        query = query.where(SigmetCoordination.fir == fir.upper())
    return await _page(
        session,
        query,
        (SigmetCoordination.coordinated_at.desc(), SigmetCoordination.id.desc()),
        pagination,
    )


async def get_coordination(
    session: AsyncSession, *, organisation_id: str, coordination_id: str
) -> SigmetCoordination:
    row = await session.scalar(
        select(SigmetCoordination).where(
            SigmetCoordination.id == coordination_id,
            SigmetCoordination.organisation_id == organisation_id,
        )
    )
    if row is None:
        raise RecordNotFoundError("SIGMET coordination entry")
    return row
