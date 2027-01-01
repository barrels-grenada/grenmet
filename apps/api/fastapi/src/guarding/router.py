"""Security shifts (ADR-0067, ADR-0025 zone ``org``).

Every route acts in the organisation named in ``X-Barrels-Organisation``, needs its
``guarding`` entitlement and one key, and has no superuser bypass. All keys of the work
are grant-only, so owners and administrators do not read it through their role.

A role says what a person may do. ``places`` says at which airports: another one answers
404, and only the security manager sees them all.
"""

import uuid
from collections.abc import Awaitable, Callable
from typing import Annotated, Any

from fastapi import APIRouter, Query, Response, status

from src import idempotency
from src.dependencies import SessionDep
from src.models import BaseModel
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, CONFLICT, NOT_FOUND
from src.organisations.dependencies import OrgContext
from src.pagination import PaginationDep

from . import dependencies as d
from . import duties, people, places, reports, rounds, setup, shifts
from . import schemas as s
from .models import GuardReportKind

router = APIRouter(prefix="/guarding", tags=["guarding"])

READ_ERRORS = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND}
WRITE_ERRORS = {**READ_ERRORS, **CONFLICT}
AirportQuery = Annotated[s.Airport, Query()]


async def _once(
    session: SessionDep,
    response: Response,
    org: OrgContext,
    *,
    key: str | None,
    what: str,
    body: BaseModel,
    make: Callable[[], Awaitable[uuid.UUID]],
) -> uuid.UUID:
    """Make a record once for each person and ``Idempotency-Key``. Only its id is kept
    with the key, never what the person wrote."""
    if key is None:
        return await make()

    async def handler() -> idempotency.HandlerResult:
        return status.HTTP_201_CREATED, {"id": str(await make())}

    result = await idempotency.run_idempotent(
        session,
        scope=f"guarding:{org.user.id}",
        organisation_id=org.organisation_id,
        key=key,
        request_body={
            "user": str(org.user.id),
            "what": what,
            **body.model_dump(mode="json"),
        },
        handler=handler,
    )
    if result.replayed:
        response.headers["Idempotency-Replayed"] = "true"
    return uuid.UUID(str(result.body["id"]))


@router.get(
    "/org/me",
    response_model=s.GuardingMe,
    summary="What I may do in Security shifts",
    description="The keys the caller holds, so a page shows only what they can use. Empty for a member without a Security role.",
    operation_id="guardingGetMe",
    responses=READ_ERRORS,
)
async def get_me(*, session: SessionDep, org: d.Mine) -> Any:
    return s.GuardingMe(
        user_id=org.user.id, can=sorted(await people.rights(session, org))
    )


@router.get(
    "/org/board",
    response_model=s.GuardingBoard,
    summary="How things stand at an airport",
    description="The running shift, who is at each post, the rounds since the shift began and the newest handover. Without `airport`: where the caller stands now, else the first one. 404 for an airport the caller does not work at.",
    operation_id="guardingGetBoard",
    responses=READ_ERRORS,
)
async def get_board(
    *,
    session: SessionDep,
    org: d.BoardReader,
    airport: Annotated[s.Airport | None, Query()] = None,
) -> Any:
    return await shifts.board(session, org, airport)


@router.get(
    "/org/people",
    response_model=s.GuardPeople,
    summary="Who can stand at a post",
    description="Active members who hold a Security role and work at this airport, by name.",
    operation_id="guardingListPeople",
    responses=READ_ERRORS,
)
async def list_people(
    *, session: SessionDep, org: d.PeopleReader, airport: AirportQuery
) -> Any:
    (await places.mine(session, org)).need(airport)
    return s.GuardPeople(
        data=await places.guards(session, org.organisation_id, airport)
    )


# --- duties ---


@router.post(
    "/org/duties",
    response_model=s.GuardDutyPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Take a post",
    description="The caller leaves the post they were at. `relieves` ends the duty of the person who goes, at the same moment. Taking the post you are at changes nothing.",
    operation_id="guardingTakePost",
    responses=WRITE_ERRORS,
)
async def take_post(
    *, session: SessionDep, org: d.DutyWriter, payload: s.GuardDutyTake
) -> Any:
    duty = await duties.present(session, await duties.place(session, org, payload))
    await session.commit()
    return duty


@router.post(
    "/org/duties/assign",
    response_model=s.GuardDutyPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Place another person",
    description="As taking a post, for a person who holds a Security role and works at that airport.",
    operation_id="guardingAssignPost",
    responses=WRITE_ERRORS,
)
async def assign_post(
    *, session: SessionDep, org: d.DutyAssigner, payload: s.GuardDutyAssign
) -> Any:
    duty = await duties.present(session, await duties.place(session, org, payload))
    await session.commit()
    return duty


@router.post(
    "/org/duties/{duty_id}/leave",
    response_model=s.GuardDutyPublic,
    summary="Leave a post",
    description="Your own, or another person's with `guarding.duties.assign`. The note stands on the board for the next person.",
    operation_id="guardingLeavePost",
    responses=WRITE_ERRORS,
)
async def leave_post(
    *,
    session: SessionDep,
    org: d.DutyWriter,
    duty_id: uuid.UUID,
    payload: s.GuardDutyLeave,
) -> Any:
    duty = await duties.present(
        session, await duties.leave(session, org, duty_id, payload.note)
    )
    await session.commit()
    return duty


# --- rounds ---


@router.get(
    "/org/rounds",
    response_model=s.GuardRoundPage,
    summary="List rounds",
    description="Newest first, for one airport. `is_open` keeps those that are under way, or those that ended.",
    operation_id="guardingListRounds",
    responses=READ_ERRORS,
)
async def list_rounds(
    *,
    session: SessionDep,
    org: d.BoardReader,
    paging: PaginationDep,
    airport: AirportQuery,
    is_open: bool | None = None,
) -> Any:
    return await rounds.page(session, org, airport, paging, is_open=is_open)


@router.post(
    "/org/rounds",
    response_model=s.GuardRoundDetail,
    status_code=status.HTTP_201_CREATED,
    summary="Start a round",
    description="Copies the points of the patrol. One round at a time for each person; starting the same one again gives the running round.",
    operation_id="guardingStartRound",
    responses=WRITE_ERRORS,
)
async def start_round(
    *, session: SessionDep, org: d.RoundWriter, payload: s.GuardRoundStart
) -> Any:
    round_id = await rounds.start(session, org, payload.patrol_id)
    row = await rounds.detail(session, org, round_id)
    await session.commit()
    return row


@router.get(
    "/org/rounds/{round_id}",
    response_model=s.GuardRoundDetail,
    summary="Read a round",
    description="With its points. What was wrong at a point is in the security report.",
    operation_id="guardingGetRound",
    responses=READ_ERRORS,
)
async def get_round(
    *, session: SessionDep, org: d.BoardReader, round_id: uuid.UUID
) -> Any:
    return await rounds.detail(session, org, round_id)


@router.post(
    "/org/rounds/{round_id}/points/{point_id}",
    response_model=s.GuardRoundDetail,
    summary="Check a point",
    description="Only on your own running round. `problem` writes a security report in the same step and cannot be taken back; `ok` can still become a problem.",
    operation_id="guardingCheckPoint",
    responses=WRITE_ERRORS,
)
async def check_point(
    *,
    session: SessionDep,
    org: d.RoundWriter,
    round_id: uuid.UUID,
    point_id: uuid.UUID,
    payload: s.GuardPointCheck,
) -> Any:
    await rounds.check(session, org, round_id, point_id, payload)
    row = await rounds.detail(session, org, round_id)
    await session.commit()
    return row


@router.post(
    "/org/rounds/{round_id}/finish",
    response_model=s.GuardRoundDetail,
    summary="Finish a round",
    description="Your own, or another person's at your airport with `guarding.duties.assign`. A round with points not checked needs a reason and counts as stopped, not as complete.",
    operation_id="guardingFinishRound",
    responses=WRITE_ERRORS,
)
async def finish_round(
    *,
    session: SessionDep,
    org: d.RoundWriter,
    round_id: uuid.UUID,
    payload: s.GuardRoundFinish,
) -> Any:
    await rounds.finish(session, org, round_id, payload.reason)
    row = await rounds.detail(session, org, round_id)
    await session.commit()
    return row


# --- shifts ---


@router.get(
    "/org/shifts",
    response_model=s.GuardShiftPage,
    summary="List shifts",
    description="Newest first, for one airport.",
    operation_id="guardingListShifts",
    responses=READ_ERRORS,
)
async def list_shifts(
    *,
    session: SessionDep,
    org: d.BoardReader,
    paging: PaginationDep,
    airport: AirportQuery,
) -> Any:
    return await shifts.page(session, org, airport, paging)


@router.post(
    "/org/shifts/start",
    response_model=s.GuardShiftDetail,
    status_code=status.HTTP_201_CREATED,
    summary="Start a shift",
    description="One shift runs at an airport at a time (409). A handover that nobody accepted does not stop the next shift.",
    operation_id="guardingStartShift",
    responses=WRITE_ERRORS,
)
async def start_shift(
    *, session: SessionDep, org: d.ShiftStarter, payload: s.GuardShiftStart
) -> Any:
    shift_id = await shifts.start(session, org, payload.airport)
    row = await shifts.detail(session, org, shift_id)
    await session.commit()
    return row


@router.get(
    "/org/shifts/{shift_id}",
    response_model=s.GuardShiftDetail,
    summary="Read a shift",
    description="The current handover preview while a shift runs, then the saved summary. Reports appear as counts.",
    operation_id="guardingGetShift",
    responses=READ_ERRORS,
)
async def get_shift(
    *, session: SessionDep, org: d.BoardReader, shift_id: uuid.UUID
) -> Any:
    return await shifts.detail(session, org, shift_id)


@router.post(
    "/org/shifts/{shift_id}/handover",
    response_model=s.GuardShiftDetail,
    summary="Hand a shift over",
    description="Keeps who stood where, the rounds and the number of reports at this moment. It is not changed later.",
    operation_id="guardingHandOverShift",
    responses=WRITE_ERRORS,
)
async def hand_over_shift(
    *,
    session: SessionDep,
    org: d.ShiftHander,
    shift_id: uuid.UUID,
    payload: s.GuardShiftHandover,
) -> Any:
    await shifts.hand_over(session, org, shift_id, payload.note)
    row = await shifts.detail(session, org, shift_id)
    await session.commit()
    return row


@router.post(
    "/org/shifts/{shift_id}/accept",
    response_model=s.GuardShiftDetail,
    summary="Accept a handover",
    description="By another person than the one who handed over. Somebody alone on duty gives `alone_reason`, which stays on the record.",
    operation_id="guardingAcceptShift",
    responses=WRITE_ERRORS,
)
async def accept_shift(
    *,
    session: SessionDep,
    org: d.ShiftAccepter,
    shift_id: uuid.UUID,
    payload: s.GuardShiftAccept,
) -> Any:
    await shifts.accept(session, org, shift_id, payload.alone_reason)
    row = await shifts.detail(session, org, shift_id)
    await session.commit()
    return row


# --- reports ---


@router.get(
    "/org/reports",
    response_model=s.GuardReportPage,
    summary="List security reports",
    description="All of the caller's airports with `guarding.reports.read`, and always the caller's own. Newest first, without the text.",
    operation_id="guardingListReports",
    responses=READ_ERRORS,
)
async def list_reports(
    *,
    session: SessionDep,
    org: d.ReportReader,
    paging: PaginationDep,
    airport: Annotated[s.Airport | None, Query()] = None,
    kind: Annotated[GuardReportKind | None, Query()] = None,
    is_open: Annotated[bool | None, Query()] = None,
) -> Any:
    return await reports.page(
        session, org, paging, airport=airport, kind=kind, is_open=is_open
    )


@router.post(
    "/org/reports",
    response_model=s.GuardReportDetail,
    status_code=status.HTTP_201_CREATED,
    summary="Write a security report",
    description="What is written stays as it is; later facts are notes. Send an `Idempotency-Key` so that a repeated send makes one report.",
    operation_id="guardingCreateReport",
    responses=WRITE_ERRORS,
)
async def create_report(
    *,
    session: SessionDep,
    org: d.ReportWriter,
    response: Response,
    key: idempotency.OptionalIdempotencyKey,
    payload: s.GuardReportCreate,
) -> Any:
    await people.hold(session, org)

    async def make() -> uuid.UUID:
        return await reports.write(session, org, payload)

    report_id = await _once(
        session, response, org, key=key, what="report", body=payload, make=make
    )
    row = await reports.detail(session, org, report_id)
    await session.commit()
    return row


@router.get(
    "/org/reports/{report_id}",
    response_model=s.GuardReportDetail,
    summary="Read a security report",
    description="404 for another person's report without `guarding.reports.read`, or of another airport.",
    operation_id="guardingGetReport",
    responses=READ_ERRORS,
)
async def get_report(
    *, session: SessionDep, org: d.ReportReader, report_id: uuid.UUID
) -> Any:
    return await reports.detail(session, org, report_id)


@router.post(
    "/org/reports/{report_id}/notes",
    response_model=s.GuardReportDetail,
    status_code=status.HTTP_201_CREATED,
    summary="Add a note to a report",
    description="Also after it is closed. Send an `Idempotency-Key` so that a repeated send adds one note.",
    operation_id="guardingAddReportNote",
    responses=WRITE_ERRORS,
)
async def add_report_note(
    *,
    session: SessionDep,
    org: d.ReportWriter,
    response: Response,
    key: idempotency.OptionalIdempotencyKey,
    report_id: uuid.UUID,
    payload: s.GuardReportNoteCreate,
) -> Any:
    await people.hold(session, org)

    async def make() -> uuid.UUID:
        return await reports.add_note(session, org, report_id, payload.text)

    await _once(
        session,
        response,
        org,
        key=key,
        what=f"note:{report_id}",
        body=payload,
        make=make,
    )
    row = await reports.detail(session, org, report_id)
    await session.commit()
    return row


@router.put(
    "/org/reports/{report_id}/incident",
    response_model=s.GuardReportDetail,
    summary="Link a report to an airport incident",
    description="A new link needs an open incident the caller can read, at the same airport or with no airport recorded. Closing the incident leaves the link in place. Readers of incidents do not see the security report.",
    operation_id="guardingLinkReport",
    responses=WRITE_ERRORS,
)
async def link_report(
    *,
    session: SessionDep,
    org: d.ReportLinker,
    report_id: uuid.UUID,
    payload: s.GuardReportIncident,
) -> Any:
    await reports.link(session, org, report_id, payload.incident_id)
    row = await reports.detail(session, org, report_id)
    await session.commit()
    return row


@router.post(
    "/org/reports/{report_id}/close",
    response_model=s.GuardReportDetail,
    summary="Close a report",
    description="With how it ended. The person who wrote it gives `alone_reason`, which stays on the record.",
    operation_id="guardingCloseReport",
    responses=WRITE_ERRORS,
)
async def close_report(
    *,
    session: SessionDep,
    org: d.ReportCloser,
    report_id: uuid.UUID,
    payload: s.GuardReportClose,
) -> Any:
    await reports.close(session, org, report_id, payload)
    row = await reports.detail(session, org, report_id)
    await session.commit()
    return row


# --- posts and patrols ---


@router.get(
    "/org/setup",
    response_model=s.GuardingSetup,
    summary="List posts, patrols and who works where",
    description="Of every airport, also posts and patrols out of use.",
    operation_id="guardingGetSetup",
    responses=READ_ERRORS,
)
async def get_setup(*, session: SessionDep, org: d.SetupReader) -> Any:
    return await setup.read(session, org.organisation_id)


@router.post(
    "/org/posts",
    response_model=s.GuardPostPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Add a post",
    description="The name is taken once at each airport (409).",
    operation_id="guardingCreatePost",
    responses=WRITE_ERRORS,
)
async def create_post(
    *, session: SessionDep, org: d.SetupManager, payload: s.GuardPostCreate
) -> Any:
    row = await setup.add(session, org.organisation_id, payload)
    await session.commit()
    return row


@router.patch(
    "/org/posts/{post_id}",
    response_model=s.GuardPostPublic,
    summary="Change a post",
    description="Send what the page showed as `revision`. `archived` takes it out of use; what happened there stays.",
    operation_id="guardingUpdatePost",
    responses=WRITE_ERRORS,
)
async def update_post(
    *,
    session: SessionDep,
    org: d.SetupManager,
    post_id: uuid.UUID,
    payload: s.GuardPostUpdate,
) -> Any:
    row = await setup.change(session, org.organisation_id, post_id, payload)
    await session.commit()
    return row


@router.post(
    "/org/patrols",
    response_model=s.GuardPatrolPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Add a patrol",
    description="The name is taken once at each airport (409).",
    operation_id="guardingCreatePatrol",
    responses=WRITE_ERRORS,
)
async def create_patrol(
    *, session: SessionDep, org: d.SetupManager, payload: s.GuardPatrolCreate
) -> Any:
    row = await setup.add(session, org.organisation_id, payload)
    await session.commit()
    return row


@router.patch(
    "/org/patrols/{patrol_id}",
    response_model=s.GuardPatrolPublic,
    summary="Change a patrol",
    description="Send what the page showed as `revision`. `archived` takes it out of use; what happened there stays. Rounds that run keep the points they started with.",
    operation_id="guardingUpdatePatrol",
    responses=WRITE_ERRORS,
)
async def update_patrol(
    *,
    session: SessionDep,
    org: d.SetupManager,
    patrol_id: uuid.UUID,
    payload: s.GuardPatrolUpdate,
) -> Any:
    row = await setup.change(session, org.organisation_id, patrol_id, payload)
    await session.commit()
    return row


@router.put(
    "/org/setup/staff/{user_id}",
    response_model=s.GuardStaffAirports,
    summary="Say where a person works",
    description="The whole list of airports for one person who holds a Security role. They see nothing of any other airport, and leave a post at an airport that is taken away.",
    operation_id="guardingSetAirports",
    responses=WRITE_ERRORS,
)
async def set_airports(
    *,
    session: SessionDep,
    org: d.SetupManager,
    user_id: uuid.UUID,
    payload: s.GuardAirportsUpdate,
) -> Any:
    row = await places.choose(session, org, user_id, payload)
    await session.commit()
    return row
