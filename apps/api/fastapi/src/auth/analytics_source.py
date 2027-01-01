"""Daily account creation totals for Barrels (ADR-0075).

Self-service accounts keep the staff registration flag after proving their
mailbox. Rows with that flag and no proof are still pending for this count.
Staff onboarding records an explicit creation audit entry. Other admin,
test and seed accounts lack a reliable origin marker and can be counted.
"""

from datetime import date, datetime, time, timedelta

from sqlalchemy import String, cast, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.analytics import sources
from src.audit import models as audit_models
from src.organisations import models as organisation_models
from src.organisations import service as organisations

from .models import User

APP = "account"
SIGN_UP_COMPLETED = "sign_up_completed"


async def accounts_per_day(session: AsyncSession, day: date) -> list[sources.CountRow]:
    start = datetime.combine(day, time.min)
    barrels = organisations.BARRELS_ORGANISATION_ID
    organisation_exists = (
        select(organisation_models.PlatformOrganisation.id)
        .where(organisation_models.PlatformOrganisation.id == barrels)
        .exists()
    )
    audit = audit_models.AuditEntry
    staff_created = (
        select(audit.id)
        .where(
            audit.entity_type == "account",
            audit.entity_id == cast(User.id, String),
            audit.record_type == "account_activation",
            audit.action == "created",
        )
        .exists()
    )
    count = await session.scalar(
        select(func.count())
        .select_from(User)
        .where(
            User.created_at >= start,
            User.created_at < start + timedelta(days=1),
            or_(
                User.registration_pending.is_(False),
                User.email_verified_at.is_not(None),
            ),
            ~staff_created,
            organisation_exists,
        )
    )
    if not count:
        return []
    return [
        sources.CountRow(
            organisation_id=barrels, app=APP, event=SIGN_UP_COMPLETED, count=count
        )
    ]


def register() -> None:
    sources.register_source(APP, accounts_per_day)
