"""Staff bus runs (#2894): ``me`` for drivers and riders, ``admin`` for the office.

The commit is here. Events go to the main database after the run is saved; they
are keyed by what happened, so a replayed mark sends a lost one again.
"""

from datetime import date
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Path, Query, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from src import idempotency, integration_events
from src.auth.browser import BrowserUser
from src.auth.models import User
from src.auth.policy import require_permission
from src.dependencies import SessionDep
from src.models import ApiError
from src.openapi_responses import (
    AUTHENTICATED,
    BAD_REQUEST,
    CONFLICT,
    NOT_FOUND,
    RateLimitedBody,
)
from src.rate_limit import account_address, limiter
from src.transport.dependencies import BusUser, RateLimitedBusUser, TransportSession
from src.transport.models import TransportDirection

from . import events, schemas, service, stops

router = APIRouter(tags=["transport"])

UNAVAILABLE: dict[int | str, dict[str, Any]] = {
    status.HTTP_503_SERVICE_UNAVAILABLE: {
        "model": ApiError,
        "description": "Transport database unavailable",
    }
}
READ: dict[int | str, dict[str, Any]] = {**AUTHENTICATED, **UNAVAILABLE}
WRITE: dict[int | str, dict[str, Any]] = {**READ, **NOT_FOUND, **CONFLICT}
RIDER_WRITE: dict[int | str, dict[str, Any]] = {
    **WRITE,
    429: {"model": RateLimitedBody, "description": "Too many changes; try later"},
}

#: A rider's check-ins, undos and saved stops, counted together: each waits for the
#: rider's account with a connection in hand, so one person sends only a few at once.
limit_rider_writes = limiter.limit(
    "5/10 seconds", key_func=account_address, scope="transport.rider-writes"
)


# The office checks sit in dependencies, so a caller without the key is refused
# before the request is validated.
def require_board_reader(user: BrowserUser) -> User:
    require_permission(current_user=user, permission_key="transport.view")
    return user


def set_driver_dispatcher(user: BrowserUser) -> User:
    require_permission(current_user=user, permission_key="transport.dispatch.manage")
    return user


BoardReader = Annotated[User, Depends(require_board_reader)]
DriverDispatcher = Annotated[User, Depends(set_driver_dispatcher)]
StopId = Annotated[int, Path(ge=1, le=2_147_483_647)]


@router.get(
    "/me/access",
    response_model=schemas.MyAccess,
    summary="What I can do on the staff bus",
    description="Which of driving, riding and the office the signed-in person has.",
    responses=READ,
)
async def get_my_access(*, user: BusUser) -> Any:
    return service.get_my_access(user)


@router.get(
    "/me/runs",
    response_model=schemas.DriverRuns,
    summary="List my bus runs today",
    description=(
        "The runs assigned to the signed-in driver today (Grenada), in order, "
        "with yesterday's runs that are still open past midnight."
        " Takes the account sign-in or the Bus app's."
    ),
    responses=READ,
)
async def list_my_runs(
    *, user: BusUser, session: TransportSession, main: SessionDep
) -> Any:
    return await service.list_my_runs(session, main, user)


async def _publish(
    main: AsyncSession, outcome: service.StepOutcome, step: schemas.RunStepInput
) -> None:
    run = outcome.result.run
    assert run.runId is not None
    ids = {"run_id": run.runId, "trip_id": run.tripId, "route_id": run.routeId}
    happened: list[tuple[str, str, int | None]] = []
    if run.startedAt is not None:
        happened.append(("started", f"{run.runId}", None))
    if outcome.stop_id is not None:
        happened.append(
            ("stop.reached", f"{run.runId}:{step.stopSequence}", outcome.stop_id)
        )
    if run.endedAt is not None:
        happened.append(("ended", f"{run.runId}", None))
    for what, key, stop_id in happened:
        await integration_events.publish(
            main,
            publisher="transport",
            event=f"transport.run.{what}",
            data=events.RunEvent(**ids, stop_id=stop_id),
            key=key,
        )
    await main.commit()


@router.post(
    "/me/run-steps",
    response_model=schemas.RunStepResult,
    summary="Start a run, mark a stop, end a run or take a mark back",
    description=(
        "For the assigned driver. The server's time is the record. A mark made "
        "offline is applied once per Idempotency-Key; marks may arrive in any "
        "order, and one the run has passed answers 200 with applied false. undo "
        "takes back the last stop mark and reopen opens an ended run, both only "
        "for a short time (409 after it). With correctsKey they take back that "
        "mark only: when another has taken its place, applied is false."
        " Takes the account sign-in or the Bus app's."
    ),
    responses={**WRITE, **BAD_REQUEST},
)
async def add_run_step(
    *,
    user: BusUser,
    session: TransportSession,
    main: SessionDep,
    response: Response,
    idempotency_key: idempotency.RequiredIdempotencyKey,
    payload: schemas.RunStepInput,
) -> Any:
    outcome = await service.add_run_step(session, main, user, idempotency_key, payload)
    await session.commit()
    await _publish(main, outcome, payload)
    if outcome.replayed:
        response.headers["Idempotency-Replayed"] = "true"
    return outcome.result


@router.get(
    "/me/stops",
    response_model=schemas.RiderStopList,
    summary="List the bus stops",
    description="Stops of the timetable published for today, with directions.",
    responses=READ,
)
async def list_stops(*, user: BusUser, session: TransportSession) -> Any:
    return await stops.list_stops(session, user)


@router.get(
    "/me/stops/{stop_id}/timetable",
    response_model=schemas.StopTimetable,
    summary="All times at a stop",
    description="Planned times of the published timetable, by day type.",
    responses={**READ, **NOT_FOUND},
)
async def get_stop_timetable(
    *,
    user: BusUser,
    session: TransportSession,
    stop_id: StopId,
    direction: TransportDirection | None = None,
) -> Any:
    return await stops.get_stop_timetable(session, user, stop_id, direction)


@router.get(
    "/me/saved-stop",
    response_model=schemas.SavedStop,
    summary="My saved stop",
    description="The signed-in rider's stop and direction; nulls when none is saved.",
    responses=READ,
)
async def get_saved_stop(*, user: BusUser, session: TransportSession) -> Any:
    return await stops.get_saved_stop(session, user)


@router.put(
    "/me/saved-stop",
    response_model=schemas.SavedStop,
    summary="Save or forget my stop",
    description=(
        "Both values save the stop; both null forget it. Counts with the check-ins "
        "towards 5 in 10 seconds per person."
    ),
    responses=RIDER_WRITE,
)
@limit_rider_writes
async def set_saved_stop(
    *,
    request: Request,
    user: RateLimitedBusUser,
    session: TransportSession,
    main: SessionDep,
    payload: schemas.SavedStopInput,
) -> Any:
    _ = request  # the rate limiter reads it
    view = await stops.set_saved_stop(session, main, user, payload)
    await session.commit()
    return view


@router.get(
    "/me/stops/{stop_id}/next-bus",
    response_model=schemas.NextBusBoard,
    summary="Next bus at a stop",
    description=(
        "Up to three buses still to call today, with planned times. basis says "
        "whether the driver has marked a stop; no arrival time is estimated. With "
        "fewer than three left, also the first bus of tomorrow."
        " Takes the account sign-in or the Bus app's."
    ),
    responses={**READ, **NOT_FOUND},
)
async def list_next_buses(
    *,
    user: BusUser,
    session: TransportSession,
    main: SessionDep,
    stop_id: StopId,
    direction: TransportDirection | None = None,
) -> Any:
    return await service.list_next_buses(session, main, user, stop_id, direction)


@router.post(
    "/me/check-ins",
    response_model=schemas.CheckInView,
    summary="Check in on boarding",
    description=(
        "Records that the signed-in rider boarded. It reserves no seat. Sending "
        "it again returns the first check-in."
        " Takes the account sign-in or the Bus app's. At most 5 check-ins, "
        "undos and saved stops in 10 seconds per person."
    ),
    responses=RIDER_WRITE,
)
@limit_rider_writes
async def add_check_in(
    *,
    request: Request,
    user: RateLimitedBusUser,
    session: TransportSession,
    main: SessionDep,
    payload: schemas.CheckInInput,
) -> Any:
    _ = request  # the rate limiter reads it
    view = await service.add_check_in(session, main, user, payload)
    await session.commit()
    return view


@router.post(
    "/me/check-in-undos",
    response_model=schemas.CheckInUndoView,
    summary="Take back a check-in",
    description=(
        "The rider's own check-in, for a short time after making it. Counts with "
        "the check-ins towards 5 in 10 seconds per person."
    ),
    responses=RIDER_WRITE,
)
@limit_rider_writes
async def set_check_in_off(
    *,
    request: Request,
    user: RateLimitedBusUser,
    session: TransportSession,
    main: SessionDep,
    payload: schemas.CheckInUndoInput,
) -> Any:
    _ = request  # the rate limiter reads it
    view = await service.set_check_in_off(session, main, user, payload)
    await session.commit()
    return view


@router.get(
    "/admin/runs",
    response_model=schemas.RunBoard,
    summary="Bus runs of a day",
    description=(
        "Every run of the day with its standing: scheduled, late, under way, "
        "ended or missed. Without day, today with open runs from yesterday."
    ),
    responses=READ,
)
async def list_run_board(
    *,
    _user: BoardReader,
    session: TransportSession,
    main: SessionDep,
    day: Annotated[
        date | None, Query(ge=date(2000, 1, 1), le=date(2199, 12, 31))
    ] = None,
) -> Any:
    return await service.list_run_board(session, main, day)


@router.put(
    "/admin/run-drivers",
    response_model=schemas.OfficeRunView,
    summary="Assign a driver to a run",
    description=(
        "Gives one run of the published timetable to a driver, replacing any "
        "other. The replaced driver loses the run at once."
    ),
    responses=WRITE,
)
async def assign_run_driver(
    *,
    user: DriverDispatcher,
    session: TransportSession,
    main: SessionDep,
    payload: schemas.RunDriverInput,
) -> Any:
    view = await service.assign_run_driver(session, main, user, payload)
    await session.commit()
    return view


@router.put(
    "/admin/run-cancellations",
    response_model=schemas.OfficeRunView,
    summary="Cancel a run",
    description="With a reason that riders and the driver see. It cannot be undone.",
    responses=WRITE,
)
async def set_cancellation(
    *,
    user: DriverDispatcher,
    session: TransportSession,
    main: SessionDep,
    payload: schemas.RunCancellationInput,
) -> Any:
    view = await service.set_cancellation(session, main, user, payload)
    await session.commit()
    return view


@router.get(
    "/admin/drivers",
    response_model=schemas.DriverList,
    summary="Drivers to choose from",
    description="Active people with the transport-driver role.",
    responses=READ,
)
async def list_drivers(*, _user: BoardReader, main: SessionDep) -> Any:
    return await service.list_drivers(main)


@router.put(
    "/admin/run-driver-series",
    response_model=schemas.RunDriverSeries,
    summary="Assign a driver to a run on several days",
    description=(
        "The same trip from fromDate to toDate, optionally on some weekdays, "
        "within today and the next 14 days. Days that cannot be given are listed."
    ),
    responses=WRITE,
)
async def set_driver_series(
    *,
    user: DriverDispatcher,
    session: TransportSession,
    main: SessionDep,
    payload: schemas.RunDriverSeriesInput,
) -> Any:
    result = await service.set_driver_series(session, main, user, payload)
    await session.commit()
    return result


@router.put(
    "/admin/run-handlers",
    response_model=schemas.OfficeRunView,
    summary="Say who is dealing with a run",
    description="The signed-in person takes the run on, or takes their name off.",
    responses=WRITE,
)
async def set_handler(
    *,
    user: DriverDispatcher,
    session: TransportSession,
    main: SessionDep,
    payload: schemas.RunHandlerInput,
) -> Any:
    view = await service.set_handler(session, main, user, payload)
    await session.commit()
    return view
