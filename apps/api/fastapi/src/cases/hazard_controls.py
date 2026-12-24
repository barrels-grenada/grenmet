"""Controls of a hazard and their checks (ADR-0069 decision 7). Service functions flush;
routers commit.

A control has a responsible person (an active member), a next check date, and is in use
or ended (with a reason). A check records who looked, when, whether the control is still
effective, a remark and the next check date. Checks are never changed. A control found
not effective stays marked so until the next check. A retired hazard locks its controls,
and an ended control is locked.
"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, datetime

import sqlalchemy as sa
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.selectable import LateralFromClause

from src.auth.models import User
from src.exceptions import AppValidationError

from . import hazards, transitions
from . import service as case_service
from .exceptions import CaseConflictError, CaseNotFoundError
from .hazard_models import (
    ControlStatus,
    Hazard,
    HazardControl,
    HazardControlCheck,
)
from .hazard_schemas import (
    HazardControlCheckCreate,
    HazardControlCreate,
    HazardControlUpdate,
)
from .models import Programme


@dataclass(frozen=True)
class ControlRow:
    control: HazardControl
    last_check_effective: bool | None
    last_checked_at: datetime | None


async def get_control(
    session: AsyncSession, hazard: Hazard, control_id: str, *, lock: bool = False
) -> HazardControl:
    """A control of this hazard; another hazard's control, or another organisation's, is 404."""
    query = select(HazardControl).where(
        HazardControl.id == control_id,
        HazardControl.hazard_id == hazard.id,
        HazardControl.organisation_id == hazard.organisation_id,
        HazardControl.programme == hazard.programme,
    )
    if lock:
        query = query.with_for_update()
    control = await session.scalar(query)
    if control is None:
        raise CaseNotFoundError("Control")
    return control


def _require_in_use(control: HazardControl) -> None:
    if control.status == ControlStatus.ENDED.value:
        raise CaseConflictError(
            "This control has ended and cannot be changed. Add a new control to the hazard instead."
        )


async def _writable_hazard(
    session: AsyncSession,
    *,
    organisation_id: str,
    programme: Programme,
    hazard_id: str,
) -> Hazard:
    hazard = await hazards.get_hazard(
        session,
        organisation_id=organisation_id,
        programme=programme,
        hazard_id=hazard_id,
        lock=True,
    )
    hazards.require_open(hazard)
    return hazard


def _action_taken(
    taken_on: date | None, taken_by: str | None
) -> tuple[date | None, str | None]:
    """The "action taken" pair: the day (never in the future) and who did it, both or
    neither. The name is free text, trimmed."""
    name = hazards.optional(taken_by)
    if (taken_on is None) != (name is None):
        raise AppValidationError(
            "Give both the day and who took the action, or neither"
        )
    if taken_on is not None and taken_on > hazards.today():
        raise AppValidationError("The day the action was taken cannot be in the future")
    return taken_on, name


async def add_control(
    session: AsyncSession,
    *,
    organisation_id: str,
    programme: Programme,
    hazard_id: str,
    actor: User,
    payload: HazardControlCreate,
) -> HazardControl:
    hazard = await _writable_hazard(
        session,
        organisation_id=organisation_id,
        programme=programme,
        hazard_id=hazard_id,
    )
    description = hazards.text(payload.description, "A control needs a description")
    await case_service.require_active_member(
        session, organisation_id=organisation_id, user_id=payload.owner_user_id
    )
    hazards.require_not_past(payload.next_check_date, "The next check date")
    taken_on, taken_by = _action_taken(payload.taken_on, payload.taken_by)
    control = HazardControl(
        hazard_id=hazard.id,
        organisation_id=organisation_id,
        programme=programme.value,
        description=description,
        owner_user_id=payload.owner_user_id,
        next_check_date=payload.next_check_date,
        taken_on=taken_on,
        taken_by=taken_by,
        status=ControlStatus.IN_USE.value,
        created_by=actor.id,
    )
    session.add(control)
    await session.flush()
    return control


async def update_control(
    session: AsyncSession,
    *,
    organisation_id: str,
    programme: Programme,
    hazard_id: str,
    control_id: str,
    payload: HazardControlUpdate,
) -> HazardControl:
    hazard = await _writable_hazard(
        session,
        organisation_id=organisation_id,
        programme=programme,
        hazard_id=hazard_id,
    )
    control = await get_control(session, hazard, control_id, lock=True)
    _require_in_use(control)
    sent = payload.model_fields_set
    if "description" in sent:
        control.description = hazards.text(
            payload.description, "A control needs a description"
        )
    if "owner_user_id" in sent:
        if payload.owner_user_id is None:
            raise AppValidationError(
                "A control needs a responsible person. Choose one from the team."
            )
        if payload.owner_user_id != control.owner_user_id:
            await case_service.require_active_member(
                session, organisation_id=organisation_id, user_id=payload.owner_user_id
            )
            control.owner_user_id = payload.owner_user_id
    if "next_check_date" in sent:
        if payload.next_check_date is None:
            raise AppValidationError(
                "A control needs a next check date. Pick the day it should be checked."
            )
        if payload.next_check_date != control.next_check_date:
            hazards.require_not_past(payload.next_check_date, "The next check date")
            control.next_check_date = payload.next_check_date
    if "taken_on" in sent or "taken_by" in sent:
        control.taken_on, control.taken_by = _action_taken(
            payload.taken_on if "taken_on" in sent else control.taken_on,
            payload.taken_by if "taken_by" in sent else control.taken_by,
        )
    await session.flush()
    return control


async def end_control(
    session: AsyncSession,
    *,
    organisation_id: str,
    programme: Programme,
    hazard_id: str,
    control_id: str,
    actor: User,
    reason: str,
) -> HazardControl:
    hazard = await _writable_hazard(
        session,
        organisation_id=organisation_id,
        programme=programme,
        hazard_id=hazard_id,
    )
    control = await get_control(session, hazard, control_id, lock=True)
    cleaned = hazards.text(reason, "Give a reason")
    transitions.move_control(
        control, ControlStatus.ENDED, actor_id=actor.id, reason=cleaned
    )
    await session.flush()
    return control


async def check_control(
    session: AsyncSession,
    *,
    organisation_id: str,
    programme: Programme,
    hazard_id: str,
    control_id: str,
    actor: User,
    payload: HazardControlCheckCreate,
) -> tuple[HazardControl, HazardControlCheck]:
    hazard = await _writable_hazard(
        session,
        organisation_id=organisation_id,
        programme=programme,
        hazard_id=hazard_id,
    )
    control = await get_control(session, hazard, control_id, lock=True)
    _require_in_use(control)
    hazards.require_not_past(payload.next_check_date, "The next check date")
    check = HazardControlCheck(
        control_id=control.id,
        organisation_id=organisation_id,
        programme=programme.value,
        checked_by=actor.id,
        effective=payload.effective,
        remark=hazards.optional(payload.remark),
        next_check_date=payload.next_check_date,
    )
    session.add(check)
    control.next_check_date = payload.next_check_date
    await session.flush()
    return control, check


def _latest_check() -> LateralFromClause:
    return (
        select(
            HazardControlCheck.effective.label("effective"),
            HazardControlCheck.checked_at.label("checked_at"),
        )
        .where(
            HazardControlCheck.control_id == HazardControl.id,
            HazardControlCheck.organisation_id == HazardControl.organisation_id,
            HazardControlCheck.programme == HazardControl.programme,
        )
        .order_by(HazardControlCheck.checked_at.desc(), HazardControlCheck.id.desc())
        .limit(1)
        .lateral("latest_check")
    )


async def controls_of(session: AsyncSession, hazard: Hazard) -> Sequence[ControlRow]:
    """The hazard's controls, in use first, each with its latest check in one query."""
    latest = _latest_check()
    rows = await session.execute(
        select(HazardControl, latest.c.effective, latest.c.checked_at)
        .outerjoin(latest, sa.true())
        .where(
            HazardControl.hazard_id == hazard.id,
            HazardControl.organisation_id == hazard.organisation_id,
            HazardControl.programme == hazard.programme,
        )
        .order_by(
            HazardControl.status.desc(), HazardControl.created_at, HazardControl.id
        )
    )
    return [
        ControlRow(
            control=row.HazardControl,
            last_check_effective=row.effective,
            last_checked_at=row.checked_at,
        )
        for row in rows
    ]


async def row_of(session: AsyncSession, control: HazardControl) -> ControlRow:
    latest = _latest_check()
    row = (
        await session.execute(
            select(latest.c.effective, latest.c.checked_at)
            .select_from(HazardControl)
            .outerjoin(latest, sa.true())
            .where(HazardControl.id == control.id)
        )
    ).one()
    return ControlRow(
        control=control,
        last_check_effective=row.effective,
        last_checked_at=row.checked_at,
    )


async def names_of(
    session: AsyncSession, rows: Sequence[ControlRow]
) -> dict[uuid.UUID, str | None]:
    return await case_service.names(session, {r.control.owner_user_id for r in rows})
