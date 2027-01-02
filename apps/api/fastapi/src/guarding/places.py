"""Which airports a person may work with.

A role says what somebody may do; this list says where. The security manager keeps it.
Somebody with a role and no airport sees no board. Who may read the whole setup sees
every airport. What a person wrote or walked themselves stays theirs to read.
"""

import uuid
from collections import defaultdict
from dataclasses import dataclass

from sqlalchemy import ColumnElement, select, true
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from src.organisations import grants
from src.organisations.dependencies import OrgContext
from src.utils.datetime import utc_now

from . import people
from . import schemas as s
from .exceptions import GuardingConflictError, GuardingNotFoundError
from .models import Duty, Post, Round, Workplace

#: Holds for every airport of the organisation: the security manager's key.
EVERYWHERE = "guarding.setup.read"


@dataclass(frozen=True)
class Places:
    everywhere: bool
    airports: frozenset[str]

    def has(self, airport: str) -> bool:
        return self.everywhere or airport in self.airports

    def only(self, column: InstrumentedAttribute[str]) -> ColumnElement[bool]:
        return true() if self.everywhere else column.in_(self.airports)

    def need(self, airport: str, what: str = "Airport") -> None:
        """Another airport answers like a record that is not there."""
        if not self.has(airport):
            raise GuardingNotFoundError(what)


async def _listed(
    session: AsyncSession, organisation_id: str
) -> dict[uuid.UUID, set[str]]:
    found: dict[uuid.UUID, set[str]] = defaultdict(set)
    for user_id, airport in await session.execute(
        select(Workplace.user_id, Workplace.airport).where(
            Workplace.organisation_id == organisation_id
        )
    ):
        found[user_id].add(airport)
    return found


async def mine(session: AsyncSession, org: OrgContext) -> Places:
    airports = await session.scalars(
        select(Workplace.airport).where(
            Workplace.organisation_id == org.organisation_id,
            Workplace.user_id == org.user.id,
        )
    )
    return Places(
        everywhere=EVERYWHERE in await people.rights(session, org),
        airports=frozenset(airports),
    )


async def _holders(
    session: AsyncSession, organisation_id: str, key: str
) -> set[uuid.UUID]:
    return set(
        await grants.holders(
            session, organisation_id=organisation_id, permission_keys=(key,)
        )
    )


async def guards(
    session: AsyncSession, organisation_id: str, airport: str
) -> list[s.GuardPerson]:
    """Active members who may stand at a post of this airport, by name."""
    managers = await _holders(session, organisation_id, EVERYWHERE)
    listed = await _listed(session, organisation_id)
    holders = await _holders(session, organisation_id, "guarding.duties.write")
    here = {i for i in holders if i in managers or airport in listed.get(i, ())}
    return await people.sorted_by_name(session, await people.active(session, here))


async def staff(
    session: AsyncSession, organisation_id: str
) -> list[s.GuardStaffAirports]:
    """Everybody with a Security role, and where they work."""
    managers = await _holders(session, organisation_id, EVERYWHERE)
    listed = await _listed(session, organisation_id)
    return [
        s.GuardStaffAirports(
            **person.model_dump(),
            airports=sorted(listed.get(person.user_id, ())),
            everywhere=person.user_id in managers,
        )
        for person in await people.sorted_by_name(
            session, await _holders(session, organisation_id, "guarding.board.read")
        )
    ]


async def _end_work(
    session: AsyncSession, org: OrgContext, user_id: uuid.UUID, gone: set[str]
) -> None:
    now = utc_now()
    for duty in await session.scalars(
        select(Duty)
        .join(Post, Post.id == Duty.post_id)
        .where(
            Duty.organisation_id == org.organisation_id,
            Duty.officer_id == user_id,
            Duty.ended_at.is_(None),
            Post.airport.in_(gone),
        )
        .with_for_update(of=Duty)
        .execution_options(populate_existing=True)
    ):
        duty.ended_at = now
        duty.ended_by = org.user.id
    for walk, unchecked in await session.execute(
        select(Round, Round.has_unchecked_points())
        .where(
            Round.organisation_id == org.organisation_id,
            Round.officer_id == user_id,
            Round.finished_at.is_(None),
            Round.airport.in_(gone),
        )
        .with_for_update()
        .execution_options(populate_existing=True)
    ):
        walk.finished_at = now
        walk.finished_by = org.user.id
        walk.stopped_reason = (
            "This person no longer works at this airport." if unchecked else None
        )
    await session.flush()


async def choose(
    session: AsyncSession,
    org: OrgContext,
    user_id: uuid.UUID,
    payload: s.GuardAirportsUpdate,
) -> s.GuardStaffAirports:
    """Set where a person works. A post or round at an airport that is
    taken away ends."""
    # One change of a person at a time, and none after their account is deleted.
    await people.hold(session, org, user_id)
    if user_id not in await _holders(
        session, org.organisation_id, "guarding.board.read"
    ):
        raise GuardingNotFoundError("Person")
    rows = {
        row.airport: row
        for row in await session.scalars(
            select(Workplace)
            .where(
                Workplace.organisation_id == org.organisation_id,
                Workplace.user_id == user_id,
            )
            .execution_options(populate_existing=True)
        )
    }
    wanted = set(payload.airports)
    if wanted != set(rows):
        if set(payload.shown) != set(rows):
            raise GuardingConflictError(
                "Somebody changed this after you opened the page. Read it again first."
            )
        gone = set(rows) - wanted
        for airport in gone:
            await session.delete(rows[airport])
        session.add_all(
            Workplace(
                organisation_id=org.organisation_id,
                user_id=user_id,
                airport=airport,
                chosen_by=org.user.id,
            )
            for airport in sorted(wanted - set(rows))
        )
        await session.flush()
        if gone:
            await _end_work(session, org, user_id, gone)
    [person] = await people.sorted_by_name(session, [user_id])
    return s.GuardStaffAirports(
        **person.model_dump(),
        airports=sorted(wanted),
        everywhere=user_id in await _holders(session, org.organisation_id, EVERYWHERE),
    )
