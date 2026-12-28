"""Car parks and their records. Functions flush; routers commit (ADR-0090)."""

import logging
import uuid
from datetime import datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy import update as sql_update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.exceptions import NotFoundError
from src.organisations import service as organisations_service
from src.organisations import sites
from src.organisations.exceptions import PublicSiteNotFoundError
from src.utils.datetime import utc_now

from .exceptions import CarparkConflictError
from .models import CarPark, CarparkFullness, FullnessRecord
from .schemas import (
    CarparkFullnessInput,
    CarparkInput,
    CarparkStaffView,
    CarparkUpdate,
    CarparkVisitorView,
)

logger = logging.getLogger(__name__)

PRODUCT = "carpark"
#: How long a record is told to visitors. An older one says nothing about now.
CURRENT_FOR = timedelta(hours=2)
#: Enough for every airport car park, and a bound on both lists.
MAX_CAR_PARKS = 50
#: After this a record no longer says who made it. The record itself stays.
RECORDER_KEPT_FOR = timedelta(days=90)
#: A change of one of these makes it another car park to a visitor.
IDENTITY = ("name", "place", "in_use")
UNIQUE_VIOLATION = "23505"

type Row = tuple[CarPark, FullnessRecord | None]


def is_current(record: FullnessRecord | None, now: datetime) -> bool:
    return record is not None and now - record.recorded_at < CURRENT_FOR


async def _rows(
    session: AsyncSession, organisation_id: str, *, public_only: bool = False
) -> list[Row]:
    last = (
        select(func.max(FullnessRecord.id))
        .where(
            FullnessRecord.organisation_id == CarPark.organisation_id,
            FullnessRecord.car_park_id == CarPark.id,
            FullnessRecord.id > func.coalesce(CarPark.outdated_up_to_id, 0),
        )
        .correlate(CarPark)
        .scalar_subquery()
    )
    statement = (
        select(CarPark, FullnessRecord)
        .outerjoin(FullnessRecord, FullnessRecord.id == last)
        .where(CarPark.organisation_id == organisation_id)
        .order_by(CarPark.in_use.desc(), func.lower(CarPark.name))
    )
    if public_only:
        statement = statement.where(CarPark.in_use, CarPark.is_public)
    return [(park, record) for park, record in await session.execute(statement)]


def staff_view(park: CarPark, record: FullnessRecord | None) -> CarparkStaffView:
    now = utc_now()
    return CarparkStaffView(
        id=park.id,
        name=park.name,
        place=park.place,
        space_count=park.space_count,
        in_use=park.in_use,
        is_public=park.is_public,
        revision=park.revision,
        level=CarparkFullness(record.level) if record else None,
        recorded_at=record.recorded_at if record else None,
        age_seconds=(
            max(0, int((now - record.recorded_at).total_seconds())) if record else None
        ),
        is_current=is_current(record, now),
    )


async def staff_list(
    session: AsyncSession, organisation_id: str
) -> list[CarparkStaffView]:
    return [
        staff_view(park, record)
        for park, record in await _rows(session, organisation_id)
    ]


async def visitor_list(
    session: AsyncSession, site_key: str
) -> list[CarparkVisitorView]:
    """What a public site may show. An organisation without the product answers as an
    unknown site does."""
    site = await sites.require_public_site(session, site_key)
    if not await organisations_service.is_app_enabled(
        session, organisation_id=site.organisation_id, app_key=PRODUCT
    ):
        raise PublicSiteNotFoundError()
    now = utc_now()
    views = []
    for park, last in await _rows(session, site.organisation_id, public_only=True):
        record = last if last and is_current(last, now) else None
        views.append(
            CarparkVisitorView(
                name=park.name,
                place=park.place,
                space_count=park.space_count,
                level=CarparkFullness(record.level) if record else None,
                recorded_at=record.recorded_at if record else None,
            )
        )
    return views


async def _locked(
    session: AsyncSession, organisation_id: str, car_park_id: uuid.UUID
) -> CarPark:
    park = await session.scalar(
        select(CarPark)
        .where(CarPark.id == car_park_id, CarPark.organisation_id == organisation_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if park is None:
        raise NotFoundError("Car park not found")
    return park


async def _flush_named(session: AsyncSession) -> None:
    try:
        await session.flush()
    except IntegrityError as exc:
        if getattr(exc.orig, "sqlstate", None) != UNIQUE_VIOLATION:
            raise
        raise CarparkConflictError(
            "Another car park has this name. Choose a different name"
        ) from exc


async def create(
    session: AsyncSession, organisation_id: str, payload: CarparkInput
) -> CarparkStaffView:
    # Held until the commit, so two people cannot both take the last place.
    await session.execute(
        select(
            func.pg_advisory_xact_lock(
                func.hashtextextended(f"carpark:{organisation_id}", 0)
            )
        )
    )
    held = await session.scalar(
        select(func.count())
        .select_from(CarPark)
        .where(CarPark.organisation_id == organisation_id)
    )
    if (held or 0) >= MAX_CAR_PARKS:
        raise CarparkConflictError(
            f"An organisation can have {MAX_CAR_PARKS} car parks. Change one that is "
            "not in use"
        )
    park = CarPark(organisation_id=organisation_id, **payload.model_dump())
    session.add(park)
    await _flush_named(session)
    return staff_view(park, None)


async def update(
    session: AsyncSession,
    organisation_id: str,
    car_park_id: uuid.UUID,
    payload: CarparkUpdate,
) -> CarparkStaffView:
    park = await _locked(session, organisation_id, car_park_id)
    if park.revision != payload.revision:
        raise CarparkConflictError(
            "Somebody else changed this car park. Close this and open it again"
        )
    last = await _last(session, park)
    if last and any(getattr(park, one) != getattr(payload, one) for one in IDENTITY):
        # The old level must not stand under the new name, or come back on reopening.
        park.outdated_up_to_id = last.id
        last = None
    for field, value in payload.model_dump(exclude={"revision"}).items():
        setattr(park, field, value)
    park.revision += 1
    await _flush_named(session)
    return staff_view(park, last)


async def _last(session: AsyncSession, park: CarPark) -> FullnessRecord | None:
    result = await session.scalars(
        select(FullnessRecord)
        .where(
            FullnessRecord.organisation_id == park.organisation_id,
            FullnessRecord.car_park_id == park.id,
            FullnessRecord.id > (park.outdated_up_to_id or 0),
        )
        .order_by(FullnessRecord.id.desc())
        .limit(1)
    )
    return result.first()


async def record_fullness(
    session: AsyncSession,
    organisation_id: str,
    car_park_id: uuid.UUID,
    payload: CarparkFullnessInput,
    user_id: uuid.UUID,
) -> CarparkStaffView:
    # The lock also puts two records of one car park in the order they are answered.
    park = await _locked(session, organisation_id, car_park_id)
    if park.revision != payload.revision:
        # Renamed since it was read, the level would be published for another car park.
        raise CarparkConflictError(
            "This car park was changed just now. Check its name before you tap again"
        )
    if not park.in_use:
        raise CarparkConflictError("This car park is not in use")
    record = FullnessRecord(
        organisation_id=organisation_id,
        car_park_id=park.id,
        level=payload.level.value,
        recorded_by_user_id=user_id,
    )
    session.add(record)
    await session.flush()
    logger.info(
        "Car park fullness recorded",
        extra={"organisation_id": organisation_id, "subject_id": str(park.id)},
    )
    return staff_view(park, record)


async def forget_recorders(session: AsyncSession, now: datetime) -> int:
    """Take the person out of old records. The caller commits."""
    result = await session.scalars(
        sql_update(FullnessRecord)
        .where(
            FullnessRecord.recorded_by_user_id.is_not(None),
            FullnessRecord.recorded_at < now - RECORDER_KEPT_FOR,
        )
        .values(recorded_by_user_id=None)
        .returning(FullnessRecord.id)
    )
    return len(result.all())
