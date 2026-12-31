"""Operations log's part of "Download your data": the follows the person chose.

A category follow and a daily-summary subscription are the person's own settings, so
they are in the file with the organisation, the log, the category and the day they began.
The entries, actions and handovers are the organisation's records and are not."""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.personal_data import Person, Section, read_pages, utc_text
from src.organisations.models import PlatformOrganisation

from .models import (
    OpsLog,
    OpsLogCategory,
    OpsLogCategoryFollower,
    OpsLogSummarySubscriber,
)


async def about(session: AsyncSession, person: Person) -> list[Section]:
    categories = await read_pages(
        session,
        select(
            PlatformOrganisation.name.label("organisation"),
            OpsLog.name.label("log"),
            OpsLogCategory.name.label("category"),
            OpsLogCategoryFollower.created_at,
        )
        .select_from(OpsLogCategoryFollower)
        .join(OpsLogCategory, OpsLogCategory.id == OpsLogCategoryFollower.category_id)
        .join(OpsLog, OpsLog.id == OpsLogCategory.log_id)
        .join(
            PlatformOrganisation,
            PlatformOrganisation.id == OpsLogCategoryFollower.organisation_id,
        )
        .where(OpsLogCategoryFollower.user_id == person.user_id)
        .order_by(
            OpsLogCategoryFollower.created_at,
            OpsLogCategoryFollower.category_id,
        ),
    )
    summaries = await read_pages(
        session,
        select(
            PlatformOrganisation.name.label("organisation"),
            OpsLog.name.label("log"),
            OpsLogSummarySubscriber.created_at,
        )
        .select_from(OpsLogSummarySubscriber)
        .join(OpsLog, OpsLog.id == OpsLogSummarySubscriber.log_id)
        .join(
            PlatformOrganisation,
            PlatformOrganisation.id == OpsLogSummarySubscriber.organisation_id,
        )
        .where(OpsLogSummarySubscriber.user_id == person.user_id)
        .order_by(OpsLogSummarySubscriber.created_at, OpsLogSummarySubscriber.log_id),
    )
    return [
        Section(
            "operations_log_category_follows",
            "Operations log categories you follow",
            [
                {
                    "organisation": r.organisation,
                    "log": r.log,
                    "category": r.category,
                    "since": utc_text(r.created_at),
                }
                for r in categories
            ],
        ),
        Section(
            "operations_log_daily_summaries",
            "Operations logs whose daily summary you get",
            [
                {
                    "organisation": r.organisation,
                    "log": r.log,
                    "since": utc_text(r.created_at),
                }
                for r in summaries
            ],
        ),
    ]
