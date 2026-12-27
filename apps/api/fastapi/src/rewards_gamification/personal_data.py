"""Gamification's part of "Download your data": your check-ins and achievements."""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.personal_data import Person, Section, read_pages, utc_text
from src.rewards_gamification.models import (
    AchievementAward,
    AchievementDefinition,
    CheckIn,
    Venue,
)


async def about(session: AsyncSession, person: Person) -> list[Section]:
    check_ins = await read_pages(
        session,
        select(Venue.name, CheckIn.local_date, CheckIn.created_at)
        .select_from(CheckIn)
        .join(Venue, Venue.id == CheckIn.venue_id)
        .where(CheckIn.user_id == person.user_id)
        .order_by(CheckIn.created_at, CheckIn.id),
    )
    awards = await read_pages(
        session,
        select(
            AchievementDefinition.name,
            AchievementDefinition.description,
            AchievementAward.awarded_at,
        )
        .select_from(AchievementAward)
        .join(
            AchievementDefinition,
            AchievementDefinition.id == AchievementAward.definition_id,
        )
        .where(AchievementAward.user_id == person.user_id)
        .order_by(AchievementAward.awarded_at, AchievementAward.id),
    )
    return [
        Section(
            "check_ins",
            "Your check-ins",
            [
                {
                    "place": r.name,
                    "day": utc_text(r.local_date),
                    "at": utc_text(r.created_at),
                }
                for r in check_ins
            ],
        ),
        Section(
            "achievements",
            "Your achievements",
            [
                {
                    "achievement": r.name,
                    "description": r.description,
                    "awarded_at": utc_text(r.awarded_at),
                }
                for r in awards
            ],
        ),
    ]
