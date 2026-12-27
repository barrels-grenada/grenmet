"""Links between hazards and cases, and the overdue list (ADR-0069 decision 7).

A hazard can have several cases and a case several hazards, only of the same
organisation and programme (a composite key says so too). Linking needs an open hazard.
Overdue lists the reviews and the control checks whose date has passed, oldest first,
using the same "today" as the daily overdue job (the date in Grenada).
"""

from typing import Any

import sqlalchemy as sa
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.pagination import PaginationParams

from . import hazards
from .exceptions import CaseConflictError
from .hazard_models import (
    ControlStatus,
    Hazard,
    HazardCaseLink,
    HazardControl,
    HazardStatus,
)
from .hazard_schemas import OverdueKind
from .models import Case, Programme
from .service import get_case

_ALREADY_LINKED = "This hazard and case are already linked"


async def link_case(
    session: AsyncSession,
    *,
    organisation_id: str,
    programme: Programme,
    hazard_id: str,
    case_id: str,
    actor: User,
) -> Hazard:
    hazard = await hazards.get_hazard(
        session,
        organisation_id=organisation_id,
        programme=programme,
        hazard_id=hazard_id,
        lock=True,
    )
    hazards.require_open(hazard)
    case = await get_case(
        session, organisation_id=organisation_id, programme=programme, case_id=case_id
    )
    found = await session.scalar(
        select(HazardCaseLink.hazard_id).where(
            HazardCaseLink.hazard_id == hazard.id, HazardCaseLink.case_id == case.id
        )
    )
    if found is not None:
        raise CaseConflictError(_ALREADY_LINKED)
    session.add(
        HazardCaseLink(
            hazard_id=hazard.id,
            case_id=case.id,
            organisation_id=organisation_id,
            programme=programme.value,
            created_by=actor.id,
        )
    )
    try:
        async with session.begin_nested():
            await session.flush()
    except IntegrityError as error:
        raise CaseConflictError(_ALREADY_LINKED) from error
    return hazard


async def cases_of_hazard(session: AsyncSession, hazard: Hazard) -> list[Case]:
    rows = await session.scalars(
        select(Case)
        .join(
            HazardCaseLink,
            sa.and_(
                HazardCaseLink.case_id == Case.id,
                HazardCaseLink.organisation_id == Case.organisation_id,
                HazardCaseLink.programme == Case.programme,
            ),
        )
        .where(
            HazardCaseLink.hazard_id == hazard.id,
            HazardCaseLink.organisation_id == hazard.organisation_id,
            HazardCaseLink.programme == hazard.programme,
        )
        .order_by(Case.created_at, Case.id)
    )
    return list(rows.all())


async def hazards_of_case(session: AsyncSession, case: Case) -> list[Hazard]:
    rows = await session.scalars(
        select(Hazard)
        .join(
            HazardCaseLink,
            sa.and_(
                HazardCaseLink.hazard_id == Hazard.id,
                HazardCaseLink.organisation_id == Hazard.organisation_id,
                HazardCaseLink.programme == Hazard.programme,
            ),
        )
        .where(
            HazardCaseLink.case_id == case.id,
            HazardCaseLink.organisation_id == case.organisation_id,
            HazardCaseLink.programme == case.programme,
        )
        .order_by(Hazard.reference, Hazard.id)
    )
    return list(rows.all())


class OverdueRow:
    """One overdue review or check, as the database returns it."""

    def __init__(self, row: sa.Row[tuple[Any, ...]]) -> None:
        self.kind = OverdueKind(row.kind)
        self.due_date = row.due_date
        self.days_overdue = (hazards.today() - row.due_date).days
        self.hazard_id: str = row.hazard_id
        self.hazard_reference: str = row.hazard_reference
        self.hazard_title: str = row.hazard_title
        self.control_id: str | None = row.control_id
        self.control_description: str | None = row.control_description
        self.owner_user_id = row.owner_user_id


async def overdue(
    session: AsyncSession,
    *,
    organisation_id: str,
    programme: Programme,
    pagination: PaginationParams,
) -> tuple[list[OverdueRow], int]:
    """Reviews of open hazards and checks of controls in use, whose date has passed."""
    today = hazards.today()
    scope = (
        Hazard.organisation_id == organisation_id,
        Hazard.programme == programme.value,
        Hazard.status == HazardStatus.OPEN.value,
    )
    reviews: sa.Select[tuple[Any, ...]] = select(
        sa.literal_column("'review'").label("kind"),
        Hazard.review_date.label("due_date"),
        Hazard.id.label("hazard_id"),
        Hazard.reference.label("hazard_reference"),
        Hazard.title.label("hazard_title"),
        sa.cast(sa.null(), sa.String(100)).label("control_id"),
        sa.cast(sa.null(), sa.String(2000)).label("control_description"),
        Hazard.owner_user_id.label("owner_user_id"),
    ).where(*scope, Hazard.review_date < today)
    checks: sa.Select[tuple[Any, ...]] = (
        select(
            sa.literal_column("'check'").label("kind"),
            HazardControl.next_check_date.label("due_date"),
            Hazard.id.label("hazard_id"),
            Hazard.reference.label("hazard_reference"),
            Hazard.title.label("hazard_title"),
            HazardControl.id.label("control_id"),
            HazardControl.description.label("control_description"),
            HazardControl.owner_user_id.label("owner_user_id"),
        )
        .join(
            HazardControl,
            sa.and_(
                HazardControl.hazard_id == Hazard.id,
                HazardControl.organisation_id == Hazard.organisation_id,
                HazardControl.programme == Hazard.programme,
            ),
        )
        .where(
            *scope,
            HazardControl.status == ControlStatus.IN_USE.value,
            HazardControl.next_check_date < today,
        )
    )
    union = reviews.union_all(checks).subquery("overdue")
    count = await session.scalar(select(func.count()).select_from(union))
    rows = await session.execute(
        select(union)
        .order_by(union.c.due_date, union.c.kind, union.c.hazard_id, union.c.control_id)
        .offset(pagination.skip)
        .limit(pagination.limit)
    )
    return [OverdueRow(row) for row in rows], int(count or 0)
