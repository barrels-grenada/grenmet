from datetime import date
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Query, Response, status

from src.auth.browser import BrowserUser
from src.dependencies import SessionDep
from src.janitorial import events
from src.janitorial.dependencies import CleanerUser, JanitorialSession
from src.janitorial.ids import RowId
from src.janitorial.responses import (
    CONFLICT,
    FORBIDDEN,
    INVALID,
    NOT_FOUND,
    UNAVAILABLE,
)

from . import problems_router, schemas, service

router = APIRouter(tags=["janitorial"])
router.include_router(problems_router.router)


@router.get(
    "/me/shift-assignments",
    response_model=list[schemas.CleanerShift],
    summary="List my shifts",
    description="Returns the signed-in cleaner's own scheduled shifts with the zone and areas to clean, from today for a week by default (at most 31 days). Cancelled shifts are left out.",
    responses={**FORBIDDEN, **INVALID, **UNAVAILABLE},
)
async def list_my_shifts(
    *,
    user: CleanerUser,
    session: JanitorialSession,
    start: Annotated[date | None, Query(alias="from")] = None,
    end: Annotated[date | None, Query(alias="to")] = None,
) -> Any:
    return await service.my_shifts(session, user, start, end)


@router.post(
    "/me/shift-assignments/{assignment_id}/clock-in",
    response_model=schemas.CleanerClockIn,
    status_code=status.HTTP_201_CREATED,
    summary="Clock in on my shift",
    description="Clocks the signed-in cleaner in on their own scheduled shift, for contractor cleaners who have no HR employment. The server sets the time; the phone's clock is stored as evidence only. Allowed from 15 minutes before the start to 30 after the end (Grenada time), else 403. Repeating the call, or retrying with the same idempotencyKey, returns the same record with duplicate=true (200 instead of 201). Another cleaner's shift is a 404.",
    responses={
        status.HTTP_200_OK: {
            "model": schemas.CleanerClockIn,
            "description": "Duplicate: an earlier clock-in is returned with duplicate=true",
        },
        **FORBIDDEN,
        **NOT_FOUND,
        **CONFLICT,
        **INVALID,
        **UNAVAILABLE,
    },
)
async def clock_in(
    *,
    user: CleanerUser,
    session: JanitorialSession,
    assignment_id: UUID,
    payload: schemas.ClockInRequest,
    response: Response,
) -> Any:
    result = await service.clock_in(session, user, assignment_id, payload)
    if result.duplicate:
        response.status_code = status.HTTP_200_OK
    return result


@router.post(
    "/me/visits",
    response_model=schemas.CleanerVisit,
    status_code=status.HTTP_201_CREATED,
    summary="Start an area visit",
    description="Records a scan of the signed QR label of an area by the signed-in cleaner; a scan record, not proof of presence. The server sets the time. Refused when the code is not genuine (422), the area is not in a zone on a shift that is on now (15 minutes before the start to 30 after the end, Grenada time) (403), or an open visit exists there (409). Retrying with the same idempotencyKey and label returns the first visit even after the window closes; the key with another label is 409. A scan that waited for signal sends scannedAt (with its offset): the shift is chosen by that time, the visit keeps the server's; older than 12 hours is 422.",
    responses={**FORBIDDEN, **CONFLICT, **INVALID, **UNAVAILABLE},
)
async def start_visit(
    *,
    user: CleanerUser,
    session: JanitorialSession,
    main: SessionDep,
    payload: schemas.VisitStart,
) -> Any:
    visit = await service.start_visit(session, user, payload)
    await events.publish_visit(session, main, visit.id)
    return visit


@router.get(
    "/me/visits",
    response_model=list[schemas.CleanerVisit],
    summary="List my recent visits",
    description="Returns the signed-in cleaner's own visits since local midnight yesterday (so an overnight shift keeps its finished areas) and every unfinished one, newest first.",
    responses={**FORBIDDEN, **UNAVAILABLE},
)
async def list_my_visits(*, user: CleanerUser, session: JanitorialSession) -> Any:
    return await service.my_visits(session, user)


@router.post(
    "/me/visits/{visit_id}/complete",
    response_model=schemas.CleanerVisit,
    summary="Mark an area visit done",
    description="Marks the cleaner's own visit done at the server time. Repeating the call returns the same record. Another cleaner's visit is a 404.",
    responses={**FORBIDDEN, **NOT_FOUND, **UNAVAILABLE},
)
async def complete_visit(
    *, user: CleanerUser, session: JanitorialSession, visit_id: UUID
) -> Any:
    return await service.complete_visit(session, user, visit_id)


@router.get(
    "/areas/{area_id}/qr",
    response_model=schemas.AreaQr,
    summary="Get the signed QR label for an area",
    description="Returns the signed value and path to print on an area's QR label. Needs janitorial.shifts.manage and the area's building in scope.",
    responses={**FORBIDDEN, **NOT_FOUND, **UNAVAILABLE},
)
async def get_area_qr(
    *, user: BrowserUser, session: JanitorialSession, area_id: RowId
) -> Any:
    return await service.area_qr(session, user, area_id)
