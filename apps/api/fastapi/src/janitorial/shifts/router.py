from datetime import date
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Query, status

from src.auth.browser import BrowserUser
from src.dependencies import SessionDep
from src.janitorial.dependencies import JanitorialSession
from src.janitorial.ids import RowId
from src.janitorial.responses import FORBIDDEN, INVALID, NOT_FOUND, UNAVAILABLE, WRITE

from . import overview, schemas, service

router = APIRouter(tags=["janitorial"])


@router.get(
    "/shifts",
    response_model=schemas.JanitorialShiftBoard,
    summary="Get the shift board for a site",
    description="Returns a site's shift patterns, the zones the user may see, and assignments between two dates (at most 62 days).",
    responses={**FORBIDDEN, **NOT_FOUND, **INVALID, **UNAVAILABLE},
)
async def get_shift_board(
    *,
    user: BrowserUser,
    session: JanitorialSession,
    site: Annotated[str, Query(pattern="^[A-Za-z]{3}$")],
    start: Annotated[date, Query(alias="from")],
    end: Annotated[date, Query(alias="to")],
) -> Any:
    return await service.board(session, user, site, start, end)


@router.get(
    "/buildings/{building_id}/shift-overview",
    response_model=schemas.JanitorialShiftOverview,
    summary="Get how one building's areas stand on one shift",
    description="For the shift beginning on date: each active area as done, under_way, unfinished (started, not marked done when the window closed), due, late (past dueAt, from the area's rhythm), missed (no visit 30 minutes after the end), not_planned (nobody rostered) or unknown (it would be late or missed, but nothing has been heard from the rostered cleaners), with who was rostered and where each last scanned, who visited and the open problem count. Visits are a scan record, not proof of presence. Needs janitorial.view and a grant for the building (else 404).",
    responses={**FORBIDDEN, **NOT_FOUND, **INVALID, **UNAVAILABLE},
)
async def get_shift_overview(
    *,
    user: BrowserUser,
    session: JanitorialSession,
    main: SessionDep,
    building_id: RowId,
    work_date: Annotated[
        date, Query(alias="date", ge=date(2000, 1, 1), le=date(2100, 1, 1))
    ],
    shift_pattern_id: Annotated[RowId, Query(alias="shiftPatternId")],
) -> Any:
    return await overview.shift_overview(
        session, main, user, building_id, work_date, shift_pattern_id
    )


@router.post(
    "/shift-patterns",
    response_model=schemas.JanitorialShiftPattern,
    status_code=status.HTTP_201_CREATED,
    summary="Add a shift pattern",
    description="Adds a named shift (start and end time) at a site where the user holds a building. A shift ending before it starts runs past midnight.",
    responses=WRITE,
)
async def create_shift_pattern(
    *,
    user: BrowserUser,
    session: JanitorialSession,
    payload: schemas.ShiftPatternCreate,
) -> Any:
    return await service.create_pattern(session, user, payload)


@router.patch(
    "/shift-patterns/{pattern_id}",
    response_model=schemas.JanitorialShiftPattern,
    summary="Update a shift pattern",
    description="Renames, retimes or (de)activates a shift at a site where the user holds a building. Send the revision you last read.",
    responses=WRITE,
)
async def update_shift_pattern(
    *,
    user: BrowserUser,
    session: JanitorialSession,
    pattern_id: RowId,
    payload: schemas.ShiftPatternUpdate,
) -> Any:
    return await service.update_pattern(session, user, pattern_id, payload)


@router.post(
    "/zones",
    response_model=schemas.JanitorialZone,
    status_code=status.HTTP_201_CREATED,
    summary="Add a zone",
    description="Groups areas at one site into a zone that staff are assigned to.",
    responses=WRITE,
)
async def create_zone(
    *, user: BrowserUser, session: JanitorialSession, payload: schemas.ZoneCreate
) -> Any:
    return await service.create_zone(session, user, payload)


@router.patch(
    "/zones/{zone_id}",
    response_model=schemas.JanitorialZone,
    summary="Update a zone",
    description="Renames a zone, replaces its areas or (de)activates it. Send the revision you last read.",
    responses=WRITE,
)
async def update_zone(
    *,
    user: BrowserUser,
    session: JanitorialSession,
    zone_id: RowId,
    payload: schemas.ZoneUpdate,
) -> Any:
    return await service.update_zone(session, user, zone_id, payload)


@router.post(
    "/shift-assignments",
    response_model=schemas.JanitorialShiftAssignment,
    status_code=status.HTTP_201_CREATED,
    summary="Assign a staff member to a zone for a shift",
    description="Schedules one staff member on one shift and zone for a date. A person can hold one scheduled assignment per shift and date.",
    responses=WRITE,
)
async def create_shift_assignment(
    *,
    user: BrowserUser,
    session: JanitorialSession,
    payload: schemas.ShiftAssignmentCreate,
) -> Any:
    return await service.create_assignment(session, user, payload)


@router.patch(
    "/shift-assignments/{assignment_id}",
    response_model=schemas.JanitorialShiftAssignment,
    summary="Update or cancel a shift assignment",
    description="Moves an assignment to another shift or zone, or cancels it. Send the revision you last read.",
    responses=WRITE,
)
async def update_shift_assignment(
    *,
    user: BrowserUser,
    session: JanitorialSession,
    assignment_id: UUID,
    payload: schemas.ShiftAssignmentUpdate,
) -> Any:
    return await service.update_assignment(session, user, assignment_id, payload)
