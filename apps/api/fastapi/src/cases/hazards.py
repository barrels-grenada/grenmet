"""Hazard register rules (ADR-0069 decision 7, issue #1878). Service functions flush;
routers commit.

A hazard is known and lasting; a case is one event or concern. Every query filters on
the organisation and the programme, so a hazard of another organisation or programme is
404. A retired hazard is locked until it is reopened (both moves need a reason). Risk
is kept as assessments on the grid as it stood: a review adds one (copied forward, or
new values) and never changes or deletes an earlier one.
"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date

import sqlalchemy as sa
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.selectable import LateralFromClause

from src.auth.models import User
from src.exceptions import AppValidationError
from src.pagination import PaginationParams
from src.utils.datetime import utc_now
from src.utils.timezones import local_today

from . import risk, transitions
from . import service as case_service
from .exceptions import CaseConflictError, CaseNotFoundError
from .hazard_models import (
    DEFAULT_HAZARD_CLASSES,
    Hazard,
    HazardAssessment,
    HazardAssessmentKind,
    HazardClass,
    HazardClassSeed,
    HazardCounter,
    HazardStatus,
    new_hazard_class_id,
)
from .hazard_schemas import (
    HazardClassCreate,
    HazardClassUpdate,
    HazardCreate,
    HazardReviewCreate,
    HazardRiskInput,
    HazardUpdate,
)
from .models import CaseRiskBand, Programme

REFERENCE_PREFIX = "HAZ"


def today() -> date:
    """The calendar date in Grenada, as in the daily overdue job: never the UTC date,
    which is already tomorrow from 20:00 local time (#797)."""
    return local_today()


def text(value: str | None, message: str) -> str:
    cleaned = (value or "").strip()
    if not cleaned:
        raise AppValidationError(message)
    return cleaned


def optional(value: str | None) -> str | None:
    return (value or "").strip() or None


def require_not_past(value: date, what: str) -> None:
    if value < today():
        raise AppValidationError(f"{what} cannot be in the past")


def _escaped(term: str) -> str:
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


# --- classes ------------------------------------------------------------------------

_CLASS_NAME_TAKEN = "A class with this name is already on the list"
_CLASS_NOT_CHOOSABLE = "That class is not on this programme's active list"


async def is_seeded(
    session: AsyncSession, *, organisation_id: str, programme: Programme
) -> bool:
    marker = await session.scalar(
        select(HazardClassSeed.organisation_id).where(
            HazardClassSeed.organisation_id == organisation_id,
            HazardClassSeed.programme == programme.value,
        )
    )
    return marker is not None


async def seed_default_classes(
    session: AsyncSession, *, organisation_id: str, programme: Programme
) -> None:
    """Write the starting list once, on a write path (the same pattern as the
    contributing factors): the marker row decides, two first writes race on its key and
    one backs out, and every row goes through the ORM so the audit trail sees it."""
    if await is_seeded(session, organisation_id=organisation_id, programme=programme):
        return
    now = utc_now()
    await session.flush()
    try:
        async with session.begin_nested():
            session.add(
                HazardClassSeed(
                    organisation_id=organisation_id,
                    programme=programme.value,
                    seeded_at=now,
                )
            )
    except IntegrityError:
        return
    taken = set(
        (
            await session.scalars(
                select(func.lower(HazardClass.name)).where(
                    HazardClass.organisation_id == organisation_id,
                    HazardClass.programme == programme.value,
                )
            )
        ).all()
    )
    for name in DEFAULT_HAZARD_CLASSES:
        if name.lower() in taken:
            continue
        session.add(
            HazardClass(
                id=new_hazard_class_id(),
                organisation_id=organisation_id,
                programme=programme.value,
                name=name,
                is_active=True,
                created_by=None,
                created_at=now,
                updated_at=now,
            )
        )
    await session.flush()


async def list_classes(
    session: AsyncSession, *, organisation_id: str, programme: Programme
) -> Sequence[HazardClass]:
    rows = await session.scalars(
        select(HazardClass)
        .where(
            HazardClass.organisation_id == organisation_id,
            HazardClass.programme == programme.value,
        )
        .order_by(HazardClass.name, HazardClass.id)
    )
    return rows.all()


async def _get_class(
    session: AsyncSession, *, organisation_id: str, programme: Programme, class_id: str
) -> HazardClass:
    row = await session.scalar(
        select(HazardClass).where(
            HazardClass.id == class_id,
            HazardClass.organisation_id == organisation_id,
            HazardClass.programme == programme.value,
        )
    )
    if row is None:
        raise CaseNotFoundError("Hazard class")
    return row


async def _class_name_taken(
    session: AsyncSession,
    *,
    organisation_id: str,
    programme: Programme,
    name: str,
    except_id: str | None = None,
) -> bool:
    query = select(HazardClass.id).where(
        HazardClass.organisation_id == organisation_id,
        HazardClass.programme == programme.value,
        func.lower(HazardClass.name) == name.lower(),
    )
    if except_id is not None:
        query = query.where(HazardClass.id != except_id)
    return (await session.scalar(query.limit(1))) is not None


async def _flush_class(session: AsyncSession) -> None:
    """Flush inside a savepoint: a name the case-insensitive unique index refuses (a
    concurrent writer won) becomes a 409."""
    try:
        async with session.begin_nested():
            await session.flush()
    except IntegrityError as error:
        raise CaseConflictError(_CLASS_NAME_TAKEN) from error


async def create_class(
    session: AsyncSession,
    *,
    organisation_id: str,
    programme: Programme,
    actor: User,
    payload: HazardClassCreate,
) -> HazardClass:
    await seed_default_classes(
        session, organisation_id=organisation_id, programme=programme
    )
    name = text(payload.name, "A class needs a name")
    if await _class_name_taken(
        session, organisation_id=organisation_id, programme=programme, name=name
    ):
        raise CaseConflictError(_CLASS_NAME_TAKEN)
    row = HazardClass(
        id=new_hazard_class_id(),
        organisation_id=organisation_id,
        programme=programme.value,
        name=name,
        is_active=True,
        created_by=actor.id,
    )
    session.add(row)
    await _flush_class(session)
    return row


async def update_class(
    session: AsyncSession,
    *,
    organisation_id: str,
    programme: Programme,
    class_id: str,
    payload: HazardClassUpdate,
) -> HazardClass:
    await seed_default_classes(
        session, organisation_id=organisation_id, programme=programme
    )
    row = await _get_class(
        session, organisation_id=organisation_id, programme=programme, class_id=class_id
    )
    sent = payload.model_fields_set
    if "name" in sent:
        name = text(payload.name, "A class needs a name")
        if await _class_name_taken(
            session,
            organisation_id=organisation_id,
            programme=programme,
            name=name,
            except_id=row.id,
        ):
            raise CaseConflictError(_CLASS_NAME_TAKEN)
        row.name = name
    if "is_active" in sent:
        if payload.is_active is None:
            raise AppValidationError("Say whether the class is active")
        row.is_active = payload.is_active
    await _flush_class(session)
    return row


async def _check_class(
    session: AsyncSession,
    *,
    organisation_id: str,
    programme: Programme,
    class_id: str | None,
    current: str | None,
) -> None:
    """A newly chosen class must be on the active list; the one a hazard already has
    stays choosable even if it has since been retired."""
    if class_id is None:
        return
    row = await session.scalar(
        select(HazardClass).where(
            HazardClass.id == class_id,
            HazardClass.organisation_id == organisation_id,
            HazardClass.programme == programme.value,
        )
    )
    if row is None or (not row.is_active and class_id != current):
        raise AppValidationError(_CLASS_NOT_CHOOSABLE)


# --- hazards ------------------------------------------------------------------------


@dataclass(frozen=True)
class HazardRow:
    """One line of the list: the hazard, its class name and its latest band."""

    hazard: Hazard
    class_name: str | None
    latest_band: CaseRiskBand | None
    latest_index: str | None


@dataclass(frozen=True)
class HazardView:
    hazard: Hazard
    class_name: str | None
    assessments: Sequence[HazardAssessment]
    latest_band: CaseRiskBand | None
    latest_index: str | None
    names: dict[uuid.UUID, str | None]


async def _next_reference(
    session: AsyncSession, *, organisation_id: str, programme: Programme, year: int
) -> str:
    number = await session.scalar(
        pg_insert(HazardCounter)
        .values(
            organisation_id=organisation_id,
            programme=programme.value,
            year=year,
            last_number=1,
        )
        .on_conflict_do_update(
            index_elements=["organisation_id", "programme", "year"],
            set_={"last_number": HazardCounter.last_number + 1},
        )
        .returning(HazardCounter.last_number)
    )
    return f"{REFERENCE_PREFIX}-{year}-{int(number or 0):04d}"


async def get_hazard(
    session: AsyncSession,
    *,
    organisation_id: str,
    programme: Programme,
    hazard_id: str,
    lock: bool = False,
) -> Hazard:
    query = select(Hazard).where(
        Hazard.id == hazard_id,
        Hazard.organisation_id == organisation_id,
        Hazard.programme == programme.value,
    )
    if lock:
        query = query.with_for_update()
    hazard = await session.scalar(query)
    if hazard is None:
        raise CaseNotFoundError("Hazard")
    return hazard


def require_open(hazard: Hazard) -> None:
    if hazard.status == HazardStatus.RETIRED.value:
        raise CaseConflictError(
            "This hazard is retired. Reopen it first, then change it."
        )


async def _add_assessment(
    session: AsyncSession,
    hazard: Hazard,
    *,
    grid: risk.Grid,
    likelihood: int,
    severity: str,
    kind: HazardAssessmentKind,
    remark: str | None,
    copied_forward: bool,
    actor_id: uuid.UUID,
) -> HazardAssessment:
    likelihood_label, severity_label, band = grid.rate(likelihood, severity)
    assessment = HazardAssessment(
        hazard_id=hazard.id,
        organisation_id=hazard.organisation_id,
        programme=hazard.programme,
        kind=kind.value,
        likelihood=likelihood,
        likelihood_label=likelihood_label,
        severity=severity,
        severity_label=severity_label,
        band=band.value,
        remark=optional(remark),
        copied_forward=copied_forward,
        assessed_by=actor_id,
    )
    session.add(assessment)
    await session.flush()
    return assessment


async def create_hazard(
    session: AsyncSession,
    *,
    organisation_id: str,
    programme: Programme,
    actor: User,
    payload: HazardCreate,
) -> Hazard:
    await seed_default_classes(
        session, organisation_id=organisation_id, programme=programme
    )
    title = text(payload.title, "A hazard needs a title")
    await _check_class(
        session,
        organisation_id=organisation_id,
        programme=programme,
        class_id=payload.class_id,
        current=None,
    )
    await case_service.require_active_member(
        session, organisation_id=organisation_id, user_id=payload.owner_user_id
    )
    require_not_past(payload.review_date, "The review date")
    grid = await case_service.get_grid(
        session, organisation_id=organisation_id, programme=programme
    )
    if payload.risk is not None:
        # Refuse an off-grid value before a reference number is used.
        grid.rate(payload.risk.likelihood, payload.risk.severity)
    hazard = Hazard(
        organisation_id=organisation_id,
        programme=programme.value,
        reference=await _next_reference(
            session,
            organisation_id=organisation_id,
            programme=programme,
            year=utc_now().year,
        ),
        title=title,
        description=optional(payload.description),
        class_id=payload.class_id,
        place=optional(payload.place),
        activity=optional(payload.activity),
        equipment=optional(payload.equipment),
        suggested_remedy=optional(payload.suggested_remedy),
        owner_user_id=payload.owner_user_id,
        review_date=payload.review_date,
        status=HazardStatus.OPEN.value,
        created_by=actor.id,
    )
    session.add(hazard)
    await session.flush()
    if payload.risk is not None:
        await _add_assessment(
            session,
            hazard,
            grid=grid,
            likelihood=payload.risk.likelihood,
            severity=payload.risk.severity,
            kind=HazardAssessmentKind.INITIAL,
            remark=payload.risk_remark,
            copied_forward=False,
            actor_id=actor.id,
        )
    return hazard


async def update_hazard(
    session: AsyncSession,
    *,
    organisation_id: str,
    programme: Programme,
    hazard_id: str,
    payload: HazardUpdate,
) -> Hazard:
    hazard = await get_hazard(
        session,
        organisation_id=organisation_id,
        programme=programme,
        hazard_id=hazard_id,
        lock=True,
    )
    require_open(hazard)
    sent = payload.model_fields_set
    if "title" in sent:
        hazard.title = text(payload.title, "A hazard needs a title")
    if "description" in sent:
        hazard.description = optional(payload.description)
    if "place" in sent:
        hazard.place = optional(payload.place)
    if "activity" in sent:
        hazard.activity = optional(payload.activity)
    if "equipment" in sent:
        hazard.equipment = optional(payload.equipment)
    if "suggested_remedy" in sent:
        hazard.suggested_remedy = optional(payload.suggested_remedy)
    if "class_id" in sent:
        await seed_default_classes(
            session, organisation_id=organisation_id, programme=programme
        )
        await _check_class(
            session,
            organisation_id=organisation_id,
            programme=programme,
            class_id=payload.class_id,
            current=hazard.class_id,
        )
        hazard.class_id = payload.class_id
    if "owner_user_id" in sent:
        if payload.owner_user_id is None:
            raise AppValidationError(
                "A hazard needs a responsible person. Choose one from the team."
            )
        if payload.owner_user_id != hazard.owner_user_id:
            await case_service.require_active_member(
                session, organisation_id=organisation_id, user_id=payload.owner_user_id
            )
            hazard.owner_user_id = payload.owner_user_id
    if "review_date" in sent:
        if payload.review_date is None:
            raise AppValidationError(
                "A hazard needs a review date. Pick the day it should be looked at again."
            )
        if payload.review_date != hazard.review_date:
            require_not_past(payload.review_date, "The review date")
            hazard.review_date = payload.review_date
    await session.flush()
    return hazard


async def latest_assessment(
    session: AsyncSession, hazard: Hazard
) -> HazardAssessment | None:
    row: HazardAssessment | None = await session.scalar(
        select(HazardAssessment)
        .where(
            HazardAssessment.hazard_id == hazard.id,
            HazardAssessment.organisation_id == hazard.organisation_id,
            HazardAssessment.programme == hazard.programme,
        )
        .order_by(HazardAssessment.created_at.desc(), HazardAssessment.id.desc())
        .limit(1)
    )
    return row


async def review_hazard(
    session: AsyncSession,
    *,
    organisation_id: str,
    programme: Programme,
    hazard_id: str,
    actor: User,
    payload: HazardReviewCreate,
) -> HazardAssessment:
    """Review a hazard: add an assessment (the latest one copied forward and rated on
    the present grid, or new values) and set the next review date."""
    hazard = await get_hazard(
        session,
        organisation_id=organisation_id,
        programme=programme,
        hazard_id=hazard_id,
        lock=True,
    )
    require_open(hazard)
    require_not_past(payload.next_review_date, "The next review date")
    grid = await case_service.get_grid(
        session, organisation_id=organisation_id, programme=programme
    )
    values: HazardRiskInput
    copied = payload.risk is None
    if payload.risk is not None:
        values = payload.risk
    else:
        earlier = await latest_assessment(session, hazard)
        if earlier is None:
            raise AppValidationError(
                "This hazard has no earlier risk rating to copy. Enter the likelihood and severity."
            )
        values = HazardRiskInput(
            likelihood=earlier.likelihood, severity=earlier.severity
        )
        try:
            grid.rate(values.likelihood, values.severity)
        except AppValidationError as error:
            raise AppValidationError(
                "The risk grid no longer has the earlier level. Enter the likelihood and severity again."
            ) from error
    assessment = await _add_assessment(
        session,
        hazard,
        grid=grid,
        likelihood=values.likelihood,
        severity=values.severity,
        kind=HazardAssessmentKind.REVIEW,
        remark=payload.remark,
        copied_forward=copied,
        actor_id=actor.id,
    )
    hazard.review_date = payload.next_review_date
    await session.flush()
    return assessment


async def change_status(
    session: AsyncSession,
    *,
    organisation_id: str,
    programme: Programme,
    hazard_id: str,
    actor: User,
    target: HazardStatus,
    reason: str,
) -> Hazard:
    """Retire or reopen. Both need a reason; the row keeps the latest, the history all."""
    hazard = await get_hazard(
        session,
        organisation_id=organisation_id,
        programme=programme,
        hazard_id=hazard_id,
        lock=True,
    )
    cleaned = text(reason, "Give a reason")
    transitions.move_hazard(hazard, target, actor_id=actor.id, reason=cleaned)
    await session.flush()
    return hazard


def _latest_lateral() -> LateralFromClause:
    return (
        select(
            HazardAssessment.band.label("band"),
            HazardAssessment.likelihood.label("likelihood"),
            HazardAssessment.severity.label("severity"),
        )
        .where(
            HazardAssessment.hazard_id == Hazard.id,
            HazardAssessment.organisation_id == Hazard.organisation_id,
            HazardAssessment.programme == Hazard.programme,
        )
        .order_by(HazardAssessment.created_at.desc(), HazardAssessment.id.desc())
        .limit(1)
        .lateral("latest")
    )


def _index(likelihood: int | None, severity: str | None) -> str | None:
    if likelihood is None or severity is None:
        return None
    return f"{likelihood}{severity}"


async def list_hazards(
    session: AsyncSession,
    *,
    organisation_id: str,
    programme: Programme,
    status: HazardStatus | None,
    band: CaseRiskBand | None,
    class_id: str | None,
    q: str | None,
    pagination: PaginationParams,
) -> tuple[list[HazardRow], int]:
    latest = _latest_lateral()
    query = (
        select(
            Hazard,
            HazardClass.name.label("class_name"),
            latest.c.band,
            latest.c.likelihood,
            latest.c.severity,
        )
        .outerjoin(
            HazardClass,
            sa.and_(
                HazardClass.id == Hazard.class_id,
                HazardClass.organisation_id == Hazard.organisation_id,
                HazardClass.programme == Hazard.programme,
            ),
        )
        .outerjoin(latest, sa.true())
        .where(
            Hazard.organisation_id == organisation_id,
            Hazard.programme == programme.value,
        )
    )
    if status is not None:
        query = query.where(Hazard.status == status.value)
    if band is not None:
        query = query.where(latest.c.band == band.value)
    if class_id is not None:
        query = query.where(Hazard.class_id == class_id)
    if q:
        term = f"%{_escaped(q)}%"
        query = query.where(
            Hazard.title.ilike(term, escape="\\")
            | Hazard.reference.ilike(term, escape="\\")
        )
    count = await session.scalar(select(func.count()).select_from(query.subquery()))
    rows = await session.execute(
        query.order_by(Hazard.status, Hazard.review_date, Hazard.id)
        .offset(pagination.skip)
        .limit(pagination.limit)
    )
    return (
        [
            HazardRow(
                hazard=row.Hazard,
                class_name=row.class_name,
                latest_band=CaseRiskBand(row.band) if row.band else None,
                latest_index=_index(row.likelihood, row.severity),
            )
            for row in rows
        ],
        int(count or 0),
    )


async def class_name_of(session: AsyncSession, hazard: Hazard) -> str | None:
    if hazard.class_id is None:
        return None
    name: str | None = await session.scalar(
        select(HazardClass.name).where(
            HazardClass.id == hazard.class_id,
            HazardClass.organisation_id == hazard.organisation_id,
            HazardClass.programme == hazard.programme,
        )
    )
    return name


async def view_of(session: AsyncSession, hazard: Hazard) -> HazardView:
    assessments = (
        await session.scalars(
            select(HazardAssessment)
            .where(
                HazardAssessment.hazard_id == hazard.id,
                HazardAssessment.organisation_id == hazard.organisation_id,
                HazardAssessment.programme == hazard.programme,
            )
            .order_by(HazardAssessment.created_at, HazardAssessment.id)
        )
    ).all()
    latest = assessments[-1] if assessments else None
    people = {hazard.owner_user_id} | {a.assessed_by for a in assessments}
    return HazardView(
        hazard=hazard,
        class_name=await class_name_of(session, hazard),
        assessments=assessments,
        latest_band=CaseRiskBand(latest.band) if latest else None,
        latest_index=_index(latest.likelihood, latest.severity) if latest else None,
        names=await case_service.names(session, people),
    )
