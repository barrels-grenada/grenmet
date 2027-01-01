"""Patrol rounds: start, check each point, finish. The server's clock counts."""

import uuid
from collections.abc import Sequence

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.exceptions import AppValidationError, AuthorizationError
from src.organisations.dependencies import OrgContext
from src.pagination import PaginationParams
from src.utils.datetime import utc_now

from . import people, places, reports, setup
from . import schemas as s
from .exceptions import GuardingConflictError, GuardingNotFoundError
from .models import GuardPointResult, GuardReportKind, Patrol, Report, Round, RoundPoint


async def _present(
    session: AsyncSession, rows: Sequence[Round]
) -> list[s.GuardRoundPublic]:
    checked = RoundPoint.result.is_not(None)
    counts = {
        row.round_id: row
        for row in await session.execute(
            select(
                RoundPoint.round_id,
                func.count().label("total"),
                func.count().filter(checked).label("checked"),
                func.count()
                .filter(RoundPoint.result == GuardPointResult.PROBLEM.value)
                .label("problems"),
            )
            .where(RoundPoint.round_id.in_([row.id for row in rows]))
            .group_by(RoundPoint.round_id)
        )
    }
    named = await people.names(
        session, [i for row in rows for i in (row.officer_id, row.finished_by)]
    )
    return [
        s.GuardRoundPublic(
            id=row.id,
            airport=row.airport,
            patrol_id=row.patrol_id,
            patrol_name=row.patrol_name,
            officer=named.of(row.officer_id),
            started_at=row.started_at,
            finished_at=row.finished_at,
            finished_by=named.maybe(row.finished_by),
            stopped_reason=row.stopped_reason,
            points_total=counts[row.id].total,
            points_checked=counts[row.id].checked,
            problems=counts[row.id].problems,
        )
        for row in rows
    ]


async def _points(session: AsyncSession, round_id: uuid.UUID) -> list[RoundPoint]:
    return list(
        await session.scalars(
            select(RoundPoint)
            .where(RoundPoint.round_id == round_id)
            .order_by(RoundPoint.position)
        )
    )


async def detail(
    session: AsyncSession, org: OrgContext, round_id: uuid.UUID
) -> s.GuardRoundDetail:
    """A round of the caller's airports, or one they walked."""
    may = await places.mine(session, org)
    row = await session.scalar(
        select(Round).where(
            Round.organisation_id == org.organisation_id,
            Round.id == round_id,
            may.only(Round.airport) | (Round.officer_id == org.user.id),
        )
    )
    if row is None:
        raise GuardingNotFoundError("Round")
    [public] = await _present(session, [row])
    return s.GuardRoundDetail(
        **public.model_dump(),
        points=[
            s.GuardRoundPointPublic.model_validate(point, from_attributes=True)
            for point in await _points(session, row.id)
        ],
    )


async def page(
    session: AsyncSession,
    org: OrgContext,
    airport: str,
    paging: PaginationParams,
    *,
    is_open: bool | None = None,
) -> s.GuardRoundPage:
    (await places.mine(session, org)).need(airport)
    mine = [Round.organisation_id == org.organisation_id, Round.airport == airport]
    if is_open is not None:
        mine.append(
            Round.finished_at.is_(None) if is_open else Round.finished_at.is_not(None)
        )
    count = await session.scalar(select(func.count(Round.id)).where(*mine))
    rows = await session.scalars(
        select(Round)
        .where(*mine)
        .order_by(Round.started_at.desc(), Round.id)
        .offset(paging.skip)
        .limit(paging.size)
    )
    return s.GuardRoundPage(
        data=await _present(session, rows.all()),
        count=count or 0,
        page=paging.page,
        size=paging.size,
    )


async def _running(session: AsyncSession, org: OrgContext) -> Round | None:
    found: Round | None = await session.scalar(
        select(Round).where(
            Round.organisation_id == org.organisation_id,
            Round.officer_id == org.user.id,
            Round.finished_at.is_(None),
        )
    )
    return found


async def start(
    session: AsyncSession, org: OrgContext, patrol_id: uuid.UUID
) -> uuid.UUID:
    await people.hold(session, org)
    patrol = await setup.find(
        session, Patrol, org.organisation_id, patrol_id, lock=True
    )
    (await places.mine(session, org)).need(patrol.airport, "Patrol")
    running = await _running(session, org)
    if running is not None and running.patrol_id == patrol.id:
        return running.id  # pressed twice
    if running is not None:
        raise GuardingConflictError(
            f"You are still on the round {running.patrol_name}. Finish it first."
        )
    if patrol.archived_at is not None:
        raise GuardingConflictError("This patrol is out of use. Choose another one.")
    row = Round(
        organisation_id=org.organisation_id,
        airport=patrol.airport,
        patrol_id=patrol.id,
        patrol_name=patrol.name,
        officer_id=org.user.id,
        started_at=utc_now(),
    )
    try:
        async with session.begin_nested():
            session.add(row)
            await session.flush()
    except IntegrityError as error:
        raise GuardingConflictError(
            "You started a round a moment ago. Look at the board again."
        ) from error
    session.add_all(
        RoundPoint(
            organisation_id=org.organisation_id,
            round_id=row.id,
            position=position,
            name=name,
        )
        for position, name in enumerate(patrol.points, start=1)
    )
    await session.flush()
    return row.id


async def _locked(session: AsyncSession, org: OrgContext, round_id: uuid.UUID) -> Round:
    await people.hold(session, org)
    row = await session.scalar(
        select(Round)
        .where(Round.organisation_id == org.organisation_id, Round.id == round_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if row is None:
        raise GuardingNotFoundError("Round")
    return row


async def check(
    session: AsyncSession,
    org: OrgContext,
    round_id: uuid.UUID,
    point_id: uuid.UUID,
    payload: s.GuardPointCheck,
) -> None:
    row = await _locked(session, org, round_id)
    if row.officer_id != org.user.id:  # only the person who walks a round checks points
        raise GuardingNotFoundError("Round")
    point = await session.scalar(
        select(RoundPoint).where(
            RoundPoint.round_id == row.id, RoundPoint.id == point_id
        )
    )
    if point is None:
        raise GuardingNotFoundError("Point")
    if point.result == payload.result.value:
        if payload.text is not None and payload.text != await session.scalar(
            select(Report.text).where(Report.round_point_id == point.id)
        ):
            raise GuardingConflictError(
                "A report about this point is written already. Add a note to it."
            )
        return  # pressed twice
    if row.finished_at is not None:
        raise GuardingConflictError("This round is finished. Write a report instead.")
    if point.result == GuardPointResult.PROBLEM.value:
        raise GuardingConflictError(
            "A report about this point is written already. Add a note to it."
        )
    now = utc_now()
    point.result = payload.result.value
    point.checked_at = now
    if payload.text is not None:
        await reports.write(
            session,
            org,
            s.GuardReportCreate(
                airport=row.airport,
                kind=GuardReportKind.PATROL,
                happened_at=now,
                place=point.name,
                text=payload.text,
            ),
            round_point_id=point.id,
        )
    await session.flush()


async def finish(
    session: AsyncSession, org: OrgContext, round_id: uuid.UUID, reason: str | None
) -> None:
    """The person who walks it ends it. A supervisor of the airport can too: a guard who
    fell ill or lost the role cannot do it any more."""
    row = await _locked(session, org, round_id)
    if row.officer_id != org.user.id:
        (await places.mine(session, org)).need(row.airport, "Round")
        if "guarding.duties.assign" not in await people.rights(session, org):
            raise AuthorizationError("Only a supervisor ends another person's round.")
    if row.finished_at is not None:
        if row.stopped_reason not in (None, reason):
            raise GuardingConflictError("This round is finished already.")
        return
    missed = sum(p.result is None for p in await _points(session, row.id))
    if missed and reason is None:
        raise AppValidationError(
            f"{missed} points are not checked. Check them, or say why you stop."
        )
    row.finished_at = utc_now()
    row.finished_by = org.user.id
    row.stopped_reason = reason if missed else None
    await session.flush()
