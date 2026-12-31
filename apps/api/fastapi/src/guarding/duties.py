"""Who stands where. One person is at one post at a time; a post can have several."""

import uuid
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.exceptions import AppValidationError, AuthorizationError
from src.organisations.dependencies import OrgContext
from src.utils.datetime import utc_now

from . import people, places, setup
from . import schemas as s
from .exceptions import GuardingConflictError, GuardingNotFoundError
from .models import Duty, Post


async def present(session: AsyncSession, duty: Duty) -> s.GuardDutyPublic:
    named = await people.names(session, [duty.officer_id])
    return s.GuardDutyPublic(
        id=duty.id,
        post_id=duty.post_id,
        officer=named.of(duty.officer_id),
        started_at=duty.started_at,
        ended_at=duty.ended_at,
        note=duty.note,
    )


async def _locked(
    session: AsyncSession, organisation_id: str, duty_id: uuid.UUID
) -> Duty:
    duty = await session.scalar(
        select(Duty)
        .where(Duty.organisation_id == organisation_id, Duty.id == duty_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if duty is None:
        raise GuardingNotFoundError("Duty")
    return duty


def _end(duty: Duty, by: uuid.UUID, now: datetime, note: str | None = None) -> None:
    duty.ended_at = now
    duty.ended_by = by
    duty.note = note


async def place(
    session: AsyncSession, org: OrgContext, payload: s.GuardDutyTake | s.GuardDutyAssign
) -> Duty:
    """Put a person at a post. The post they were at, and the person they relieve, end
    at the same moment, so no minute is counted twice or lost."""
    officer = org.user.id
    if isinstance(payload, s.GuardDutyAssign):
        officer = payload.officer_id
    await people.hold(session, org, officer)
    # The lock keeps two people from relieving the same person at once.
    post = await setup.find(
        session, Post, org.organisation_id, payload.post_id, lock=True
    )
    (await places.mine(session, org)).need(post.airport, "Post")
    if isinstance(payload, s.GuardDutyAssign):
        guards = await places.guards(session, org.organisation_id, post.airport)
        if officer not in {guard.user_id for guard in guards}:
            raise AppValidationError(
                "This person cannot stand at this post: they need a Security role and this airport."
            )
    if post.archived_at is not None:
        raise GuardingConflictError("This post is out of use. Choose another one.")
    now = utc_now()
    # Both duties in one order, so two people who change posts do not wait for each other.
    touched = (
        await session.scalars(
            select(Duty)
            .where(
                Duty.organisation_id == org.organisation_id,
                (Duty.id == payload.relieves)
                | ((Duty.officer_id == officer) & Duty.ended_at.is_(None)),
            )
            .order_by(Duty.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).all()
    current = next(
        (d for d in touched if d.officer_id == officer and d.ended_at is None), None
    )
    here = current is not None and current.post_id == post.id
    if payload.relieves is not None:
        relieved = next((d for d in touched if d.id == payload.relieves), None)
        if relieved is None:
            raise GuardingNotFoundError("Duty")
        if relieved.post_id != post.id or relieved.officer_id == officer:
            raise AppValidationError("Only somebody else at this post can be relieved.")
        if relieved.ended_at is None:
            _end(relieved, org.user.id, now, payload.note)
        elif here and relieved.note != payload.note:
            raise GuardingConflictError(
                "This relief was recorded with another note. Look at the board again."
            )
        elif not here:
            raise GuardingConflictError(
                "That person has left the post meanwhile. Look at the board again."
            )
    if current is not None and here:
        return current  # pressed twice
    if current is not None:
        _end(current, org.user.id, now)
        await session.flush()
    duty = Duty(
        organisation_id=org.organisation_id,
        post_id=post.id,
        officer_id=officer,
        placed_by=org.user.id,
        started_at=now,
    )
    try:
        async with session.begin_nested():
            session.add(duty)
            await session.flush()
    except IntegrityError as error:
        raise GuardingConflictError(
            "This person was placed at another post a moment ago. Look at the board again."
        ) from error
    return duty


async def leave(
    session: AsyncSession, org: OrgContext, duty_id: uuid.UUID, note: str | None
) -> Duty:
    await people.hold(session, org)
    duty = await _locked(session, org.organisation_id, duty_id)
    if duty.officer_id != org.user.id:
        post = await setup.find(session, Post, org.organisation_id, duty.post_id)
        (await places.mine(session, org)).need(post.airport, "Duty")
        if "guarding.duties.assign" not in await people.rights(session, org):
            raise AuthorizationError(
                "Only a supervisor takes another person off a post."
            )
    if duty.ended_at is None:
        _end(duty, org.user.id, utc_now(), note)
        await session.flush()
    elif note != duty.note:
        raise GuardingConflictError(
            "This post was left already, so your note was not saved. Write it in a report, or tell the next person."
        )
    return duty
