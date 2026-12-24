"""Social rewards' part of "Download your data": your leaderboard choice and your gifts.

A gift has its direction, kind, place and date. The other person is never named or
numbered.
"""

import uuid
from typing import Any

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.personal_data import Person, Section, read_pages, utc_text
from src.organisations.models import PlatformOrganisation
from src.rewards_gamification.models import Trail, Venue
from src.rewards_social.models import Gift, LeaderboardOptIn


async def _board_names(
    session: AsyncSession, boards: list[Any]
) -> dict[tuple[str, str], str]:
    """The organisation or trail each board belongs to, by (kind, id)."""
    names: dict[tuple[str, str], str] = {}
    organisations = {b.scope_id for b in boards if b.scope_kind == "organisation"}
    if organisations:
        for row in await session.execute(
            select(PlatformOrganisation.id, PlatformOrganisation.name).where(
                PlatformOrganisation.id.in_(organisations)
            )
        ):
            names[("organisation", row.id)] = row.name
    trails: dict[uuid.UUID, str] = {}
    for b in boards:
        if b.scope_kind == "trail":
            try:
                trails[uuid.UUID(b.scope_id)] = b.scope_id
            except ValueError:
                continue
    if trails:
        for trail in await session.execute(
            select(Trail.id, Trail.name).where(Trail.id.in_(trails))
        ):
            names[("trail", trails[trail.id])] = trail.name
    return names


async def about(session: AsyncSession, person: Person) -> list[Section]:
    boards = await read_pages(
        session,
        select(
            LeaderboardOptIn.scope_kind,
            LeaderboardOptIn.scope_id,
            LeaderboardOptIn.display_alias,
            LeaderboardOptIn.show_name,
            LeaderboardOptIn.opted_in_at,
            LeaderboardOptIn.withdrawn_at,
        )
        .where(LeaderboardOptIn.user_id == person.user_id)
        .order_by(LeaderboardOptIn.opted_in_at, LeaderboardOptIn.id),
    )
    names = await _board_names(session, boards)
    gifts = await read_pages(
        session,
        select(
            Gift.from_user_id,
            Gift.kind,
            Gift.created_at,
            Gift.reversed_at,
            Venue.name.label("place"),
        )
        .select_from(Gift)
        .join(Venue, Venue.id == Gift.venue_id)
        .where(
            or_(Gift.from_user_id == person.user_id, Gift.to_user_id == person.user_id)
        )
        .order_by(Gift.created_at, Gift.id),
    )
    return [
        Section(
            "leaderboards",
            "Leaderboards you chose to join",
            [
                {
                    "board": r.scope_kind,
                    "name": names.get((r.scope_kind, r.scope_id)),
                    "alias": r.display_alias,
                    "show_my_name": r.show_name,
                    "joined_at": utc_text(r.opted_in_at),
                    "left_at": utc_text(r.withdrawn_at),
                }
                for r in boards
            ],
        ),
        Section(
            "gifts",
            "Gifts you sent or received",
            [
                {
                    "direction": "sent"
                    if r.from_user_id == person.user_id
                    else "received",
                    "kind": r.kind,
                    "place": r.place,
                    "at": utc_text(r.created_at),
                    "reversed_at": utc_text(r.reversed_at),
                }
                for r in gifts
            ],
            note="The other person is not named.",
        ),
    ]
