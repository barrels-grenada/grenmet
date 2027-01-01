"""Catch up on each crossed threshold, even after a missed day."""

from datetime import datetime, timedelta

from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from src.notifications import events, named_people
from src.notifications import service as notifications
from src.organisations import grants
from src.organisations.models import (
    Membership,
    OrganisationStatus,
    PlatformOrganisation,
)
from src.utils.timezones import GRENADA, utc_to_local

from .models import AccessPass, PassStatus
from .transitions import move_pass

EXPIRING = "passes.expiring"


def register() -> None:
    events.register(
        events.EventDef(
            key=EXPIRING,
            label="Access pass expiry",
            description="A personal pass is approaching its last valid day.",
            audience="The pass holder",
            title="Access pass expiry reminder",
            body="Your access pass expires at the end of {{ day }} in Grenada.",
            variables=("day",),
            receivers=events.ORGANISATION_MEMBERS,
        )
    )


async def process(session: AsyncSession, *, now: datetime) -> int:
    # Reminder inserts need the user row. Wait for deletion before locking passes.
    await named_people.hold_for_a_sweep(session)
    today = utc_to_local(now, GRENADA).date()
    successor = aliased(AccessPass)
    renewed = (
        select(successor.id)
        .where(
            successor.organisation_id == AccessPass.organisation_id,
            successor.previous_id == AccessPass.id,
            successor.issued_at.is_not(None),
            successor.valid_from <= AccessPass.valid_to + 1,
            successor.cancelled_before_use_at.is_(None),
        )
        .exists()
    )
    due = (
        select(AccessPass)
        .where(
            AccessPass.status == PassStatus.ISSUED,
            AccessPass.applicant_id.is_not(None),
            or_(
                AccessPass.valid_to < today,
                and_(
                    ~renewed,
                    AccessPass.valid_to <= today + timedelta(days=30),
                    AccessPass.reminded_30.is_(False),
                ),
                and_(
                    ~renewed,
                    AccessPass.valid_to <= today + timedelta(days=7),
                    AccessPass.reminded_7.is_(False),
                ),
            ),
        )
        .order_by(AccessPass.id)
        .with_for_update(skip_locked=True)
        .execution_options(populate_existing=True)
    )
    count = 0
    for row in await session.scalars(due):
        assert row.valid_to is not None
        remaining = (row.valid_to - today).days
        if remaining < 0:
            row.previous_valid_to = None
            move_pass(row, PassStatus.EXPIRED)
            count += 1
            continue
        member = await session.scalar(
            select(Membership)
            .join(
                PlatformOrganisation,
                PlatformOrganisation.id == Membership.organisation_id,
            )
            .where(
                Membership.organisation_id == row.organisation_id,
                Membership.user_id == row.applicant_id,
                PlatformOrganisation.status == OrganisationStatus.ACTIVE.value,
            )
        )
        if (
            member is None
            or "passes.applications.export"
            not in await grants.effective_keys(session, membership=member)
        ):
            continue
        # One message per run: after downtime, or for a short pass, the 7-day
        # reminder also stands for the 30-day one, whose text is the same.
        days = 7 if remaining <= 7 else 30
        count += await notifications.notify(
            session,
            event_key=EXPIRING,
            organisation_id=row.organisation_id,
            recipients=[member.user_id],
            recipients_only=True,
            context={"day": row.valid_to.isoformat()},
            entity_type="access_pass",
            entity_id=str(row.id),
            dedupe_key=f"passes.expiring:{row.id}:{days}",
        )
        row.reminded_30 = True
        row.reminded_7 = row.reminded_7 or days == 7
    await session.flush()
    return count
