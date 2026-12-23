"""Report places and the settings of reports without sign-in (ADR-0069 decisions 3 and
9, issue #1878). Service functions flush; routers commit.

A place has a name and a random code (128 bits) that goes into the address and the
printed label; the address is made from the code only. A place can be switched off, and
its code replaced so that the old one stops working. Both settings are off until the
organisation turns them on.
"""

from collections.abc import Sequence

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.exceptions import AppValidationError

from . import hazards
from .exceptions import CaseConflictError, CaseNotFoundError
from .hazard_models import ReportPlace, ReportSettings, new_place_code
from .models import Programme
from .report_schemas import ReportPlaceCreate, ReportPlaceUpdate, ReportSettingsUpdate

#: The most places one organisation keeps for a programme.
MAX_PLACES = 200
#: Months a sorted report keeps its name, contact and photo, until set otherwise.
DEFAULT_KEPT_MONTHS = 12


async def get_settings(
    session: AsyncSession, *, organisation_id: str, programme: Programme
) -> ReportSettings | None:
    row: ReportSettings | None = await session.get(
        ReportSettings, (organisation_id, programme.value)
    )
    return row


async def set_settings(
    session: AsyncSession,
    *,
    organisation_id: str,
    programme: Programme,
    actor: User,
    payload: ReportSettingsUpdate,
) -> ReportSettings:
    row = await get_settings(
        session, organisation_id=organisation_id, programme=programme
    )
    if row is None:
        row = ReportSettings(
            organisation_id=organisation_id,
            programme=programme.value,
            allow_public=payload.allow_public,
            allow_anonymous=payload.allow_anonymous,
            contact_kept_months=payload.contact_kept_months or DEFAULT_KEPT_MONTHS,
            updated_by=actor.id,
        )
        session.add(row)
    else:
        row.allow_public = payload.allow_public
        row.allow_anonymous = payload.allow_anonymous
        if payload.contact_kept_months is not None:
            row.contact_kept_months = payload.contact_kept_months
        row.updated_by = actor.id
    await session.flush()
    return row


async def list_places(
    session: AsyncSession, *, organisation_id: str, programme: Programme
) -> Sequence[ReportPlace]:
    rows = await session.scalars(
        select(ReportPlace)
        .where(
            ReportPlace.organisation_id == organisation_id,
            ReportPlace.programme == programme.value,
        )
        .order_by(ReportPlace.name, ReportPlace.id)
        .limit(MAX_PLACES)
    )
    return rows.all()


async def get_place(
    session: AsyncSession,
    *,
    organisation_id: str,
    programme: Programme,
    place_id: str,
    lock: bool = False,
) -> ReportPlace:
    query = select(ReportPlace).where(
        ReportPlace.id == place_id,
        ReportPlace.organisation_id == organisation_id,
        ReportPlace.programme == programme.value,
    )
    if lock:
        query = query.with_for_update()
    place = await session.scalar(query)
    if place is None:
        raise CaseNotFoundError("Report place")
    return place


async def create_place(
    session: AsyncSession,
    *,
    organisation_id: str,
    programme: Programme,
    actor: User,
    payload: ReportPlaceCreate,
) -> ReportPlace:
    name = hazards.text(payload.name, "A place needs a name")
    held = await session.scalar(
        select(func.count())
        .select_from(ReportPlace)
        .where(
            ReportPlace.organisation_id == organisation_id,
            ReportPlace.programme == programme.value,
        )
    )
    if int(held or 0) >= MAX_PLACES:
        raise CaseConflictError(
            f"A programme holds at most {MAX_PLACES} places, switched-off ones included. "
            "Rename one that is not used any more."
        )
    place = ReportPlace(
        organisation_id=organisation_id,
        programme=programme.value,
        name=name,
        created_by=actor.id,
    )
    session.add(place)
    await session.flush()
    return place


async def update_place(
    session: AsyncSession,
    *,
    organisation_id: str,
    programme: Programme,
    place_id: str,
    payload: ReportPlaceUpdate,
) -> ReportPlace:
    place = await get_place(
        session,
        organisation_id=organisation_id,
        programme=programme,
        place_id=place_id,
        lock=True,
    )
    sent = payload.model_fields_set
    if "name" in sent:
        place.name = hazards.text(payload.name, "A place needs a name")
    if "is_active" in sent:
        if payload.is_active is None:
            raise AppValidationError("Say whether the place is in use")
        place.is_active = payload.is_active
    await session.flush()
    return place


async def renew_code(
    session: AsyncSession,
    *,
    organisation_id: str,
    programme: Programme,
    place_id: str,
) -> ReportPlace:
    """Replace the code: the old address and label stop working at once."""
    place = await get_place(
        session,
        organisation_id=organisation_id,
        programme=programme,
        place_id=place_id,
        lock=True,
    )
    place.code = new_place_code()
    await session.flush()
    return place
