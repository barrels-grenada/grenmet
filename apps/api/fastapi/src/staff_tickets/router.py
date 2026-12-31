import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Query, status

from src.dependencies import SessionDep
from src.openapi_responses import (
    AUTHENTICATED,
    CONFLICT,
    NOT_FOUND,
    RateLimitedBody,
    ResponseMap,
)

from . import access, service
from .access import Context
from .dependencies import TicketContext
from .models import Ticket, TicketKind, TicketState
from .schemas import (
    TicketAssign,
    TicketCreate,
    TicketDetailPublic,
    TicketFinish,
    TicketListPublic,
    TicketMessageCreate,
    TicketOptionsPublic,
    TicketPassOn,
    TicketReopen,
    TicketTeamPeoplePublic,
    TicketWithdraw,
)

router = APIRouter(prefix="/staff-tickets", tags=["staff-tickets"])

READ: ResponseMap = {**AUTHENTICATED, **NOT_FOUND}
STEP: ResponseMap = {**READ, **CONFLICT}
LIMITED: ResponseMap = {
    429: {"model": RateLimitedBody, "description": "Too many in one hour"}
}

Page = Annotated[int, Query(ge=1, le=10_000)]
Size = Annotated[int, Query(ge=1, le=100)]


async def _saved(
    session: SessionDep, ctx: Context, ticket: Ticket
) -> TicketDetailPublic:
    answer = await service.to_detail(session, ctx, ticket)
    await session.commit()
    return answer


@router.get(
    "/options",
    operation_id="staffTicketsGetOptions",
    response_model=TicketOptionsPublic,
    summary="Kinds of ticket and the caller's lists",
    description="Which kinds can be reported now, and the team lists the caller works on "
    "with what waits in each. Needs an active employment record. 404 while tickets are "
    "switched off.",
    responses=READ,
)
async def get_options(*, session: SessionDep, ctx: TicketContext) -> Any:
    return await service.options(session, ctx)


@router.post(
    "",
    operation_id="staffTicketsReport",
    response_model=TicketDetailPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Report something",
    description="Files a ticket and tells the team of its kind. The same `once` with the "
    "same words answers the first ticket again. 409 when nobody handles the kind yet.",
    responses={**STEP, **LIMITED},
)
async def report(*, session: SessionDep, ctx: TicketContext, body: TicketCreate) -> Any:
    return await _saved(session, ctx, await service.report(session, ctx, body))


@router.get(
    "/me",
    operation_id="staffTicketsListMine",
    response_model=TicketListPublic,
    summary="My tickets",
    description="What the caller reported, newest first. Nobody else's tickets.",
    responses=READ,
)
async def list_mine(
    *,
    session: SessionDep,
    ctx: TicketContext,
    closed: bool = False,
    page: Page = 1,
    size: Size = 20,
) -> Any:
    rows, count = await service.list_mine(
        session, ctx, closed=closed, skip=(page - 1) * size, limit=size
    )
    data = await service.to_list(session, ctx, rows)
    return TicketListPublic(data=data, count=count, page=page, size=size)


@router.get(
    "/team/{kind}",
    operation_id="staffTicketsListTeam",
    response_model=TicketListPublic,
    summary="A team's list",
    description="The tickets of one kind in one state, for the team that handles it. "
    "Open ones start with the oldest, closed ones with the newest.",
    responses=READ,
)
async def list_team(
    *,
    session: SessionDep,
    ctx: TicketContext,
    kind: TicketKind,
    state: TicketState = TicketState.RECEIVED,
    mine: bool = False,
    page: Page = 1,
    size: Size = 20,
) -> Any:
    rows, count = await service.list_team(
        session,
        ctx,
        kind,
        state=state,
        mine=mine,
        skip=(page - 1) * size,
        limit=size,
    )
    data = await service.to_list(session, ctx, rows)
    return TicketListPublic(data=data, count=count, page=page, size=size)


@router.get(
    "/team/{kind}/people",
    operation_id="staffTicketsListTeamPeople",
    response_model=TicketTeamPeoplePublic,
    summary="Who is in a team",
    description="The people a ticket of this kind can be given to, for that team only.",
    responses=READ,
)
async def list_team_people(
    *, session: SessionDep, ctx: TicketContext, kind: TicketKind
) -> Any:
    return TicketTeamPeoplePublic(data=await service.team_people(session, ctx, kind))


@router.get(
    "/{ticket_id}",
    operation_id="staffTicketsGet",
    response_model=TicketDetailPublic,
    summary="A ticket with its history",
    description="For the person who reported it and the team that has it. 404 for "
    "everybody else.",
    responses=READ,
)
async def get_ticket(
    *, session: SessionDep, ctx: TicketContext, ticket_id: uuid.UUID
) -> Any:
    ticket = await service.load(session, ctx, ticket_id, to_change=False)
    return await service.to_detail(session, ctx, ticket)


@router.post(
    "/{ticket_id}/assign",
    operation_id="staffTicketsAssign",
    response_model=TicketDetailPublic,
    summary="Take a ticket or give it to a colleague",
    description="Team only. 409 when the ticket changed since `version`.",
    responses=STEP,
)
async def assign(
    *,
    session: SessionDep,
    ctx: TicketContext,
    ticket_id: uuid.UUID,
    body: TicketAssign,
) -> Any:
    ticket = await service.assign(
        session, ctx, ticket_id, version=body.version, person_id=body.person_id
    )
    return await _saved(session, ctx, ticket)


@router.post(
    "/{ticket_id}/pass-on",
    operation_id="staffTicketsPassOn",
    response_model=TicketDetailPublic | None,
    summary="Pass a ticket on to another team",
    description="Team only. Answers null when the caller can no longer open the ticket, "
    "because it is with a team they are not in.",
    responses=STEP,
)
async def pass_on(
    *,
    session: SessionDep,
    ctx: TicketContext,
    ticket_id: uuid.UUID,
    body: TicketPassOn,
) -> Any:
    ticket = await service.pass_on(
        session, ctx, ticket_id, version=body.version, kind=body.kind, text=body.text
    )
    if not access.may_open(ctx, ticket):
        await session.commit()
        return None
    return await _saved(session, ctx, ticket)


@router.post(
    "/{ticket_id}/finish",
    operation_id="staffTicketsFinish",
    response_model=TicketDetailPublic,
    summary="Say what was done",
    description="Team only. Closes the ticket and tells the person who reported it.",
    responses=STEP,
)
async def finish(
    *,
    session: SessionDep,
    ctx: TicketContext,
    ticket_id: uuid.UUID,
    body: TicketFinish,
) -> Any:
    ticket = await service.finish(
        session, ctx, ticket_id, version=body.version, text=body.text
    )
    return await _saved(session, ctx, ticket)


@router.post(
    "/{ticket_id}/reopen",
    operation_id="staffTicketsReopen",
    response_model=TicketDetailPublic,
    summary="It is still broken",
    description="Opens a finished ticket again, for the person who reported it or the "
    "team, within 30 days.",
    responses=STEP,
)
async def reopen(
    *,
    session: SessionDep,
    ctx: TicketContext,
    ticket_id: uuid.UUID,
    body: TicketReopen,
) -> Any:
    ticket = await service.reopen(
        session, ctx, ticket_id, version=body.version, text=body.text
    )
    return await _saved(session, ctx, ticket)


@router.post(
    "/{ticket_id}/withdraw",
    operation_id="staffTicketsWithdraw",
    response_model=TicketDetailPublic,
    summary="No longer needed",
    description="Closes the caller's own ticket.",
    responses=STEP,
)
async def withdraw(
    *,
    session: SessionDep,
    ctx: TicketContext,
    ticket_id: uuid.UUID,
    body: TicketWithdraw,
) -> Any:
    ticket = await service.withdraw(session, ctx, ticket_id, version=body.version)
    return await _saved(session, ctx, ticket)


@router.post(
    "/{ticket_id}/messages",
    operation_id="staffTicketsWrite",
    response_model=TicketDetailPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Write on a ticket",
    description="Read by the person who reported it and the team. The same `once` with "
    "the same words is one message.",
    responses={**STEP, **LIMITED},
)
async def write(
    *,
    session: SessionDep,
    ctx: TicketContext,
    ticket_id: uuid.UUID,
    body: TicketMessageCreate,
) -> Any:
    return await _saved(
        session, ctx, await service.write(session, ctx, ticket_id, body)
    )
