"""Expiry reminders through the platform notification outbox."""

import logging
import uuid
from collections.abc import Sequence
from datetime import date, timedelta

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.notifications import events
from src.notifications import service as notifications
from src.organisations import grants
from src.organisations.models import (
    Membership,
    MembershipStatus,
    OrganisationStatus,
    PlatformOrganisation,
)

from .models import OCCUPYING, Tenancy, TenancyDocument, TenancyDocumentKind, Unit

logger = logging.getLogger(__name__)

EXPIRY = "tenancies.expiry"
DAYS = (60, 30, 7)
#: How long after an end date a run after downtime still reports it.
LATE = timedelta(days=30)


def register() -> None:
    events.register(
        events.EventDef(
            key=EXPIRY,
            label="Tenancy or insurance expiring",
            description="A tenancy or an insurance document is approaching its end date.",
            audience="Members with the property reminders role",
            title="{{ kind }} of unit {{ unit }}: end date {{ end }}",
            body="The end date of the {{ kind }} record for unit {{ unit }} is {{ end }}.",
            variables=("kind", "unit", "end"),
            receivers=events.ORGANISATION_MEMBERS,
        )
    )


async def _recipients(session: AsyncSession, org: str) -> list[uuid.UUID]:
    members = await session.scalars(
        select(Membership).where(
            Membership.organisation_id == org,
            Membership.status == MembershipStatus.ACTIVE.value,
        )
    )
    return [
        member.user_id
        for member in members
        if "tenancies.reminders.receive"
        in await grants.effective_keys(session, membership=member)
    ]


async def organisations(session: AsyncSession) -> Sequence[str]:
    """Active organisations with a tenancy that can get a reminder."""
    return (
        await session.scalars(
            select(PlatformOrganisation.id)
            .where(
                PlatformOrganisation.status == OrganisationStatus.ACTIVE.value,
                select(Tenancy.id)
                .where(
                    Tenancy.organisation_id == PlatformOrganisation.id,
                    Tenancy.status.in_(OCCUPYING),
                )
                .exists(),
            )
            .order_by(PlatformOrganisation.id)
        )
    ).all()


async def send_due(session: AsyncSession, org: str, *, today: date) -> int:
    """Send the closest threshold reached, once per person, end date and threshold.

    The tenancy row is locked, so overlapping runs cannot both pass the duplicate
    check. The key never holds the day of the run: a late run sends what was missed,
    up to ``LATE`` after the end itself. Only the newest insurance counts, so a
    renewed certificate raises no alarm about the old one. A withdrawn one never does.
    """
    window = (today - LATE, today + timedelta(days=max(DAYS)))
    insured_until = (
        select(func.max(TenancyDocument.expiry_date))
        .where(
            TenancyDocument.kind == TenancyDocumentKind.INSURANCE.value,
            TenancyDocument.organisation_id == Tenancy.organisation_id,
            TenancyDocument.tenancy_id == Tenancy.id,
            TenancyDocument.withdrawn_at.is_(None),
        )
        .correlate(Tenancy)
        .scalar_subquery()
    )
    rows = await session.execute(
        select(Tenancy, Unit.code, insured_until)
        .join(Unit, Unit.id == Tenancy.unit_id)
        .join(PlatformOrganisation, PlatformOrganisation.id == Tenancy.organisation_id)
        .where(
            Tenancy.organisation_id == org,
            PlatformOrganisation.status == OrganisationStatus.ACTIVE.value,
            Tenancy.status.in_(OCCUPYING),
            Tenancy.end_date.between(*window) | insured_until.between(*window),
        )
        .order_by(Tenancy.id)
        .with_for_update(of=Tenancy, skip_locked=True)
    )
    told = 0
    due = rows.all()
    recipients = await _recipients(session, org) if due else []
    if not recipients:
        return 0
    for lease, unit_code, insurance_end in due:
        for kind, end in (("Tenancy", lease.end_date), ("Insurance", insurance_end)):
            if end is None or not window[0] <= end <= window[1]:
                continue
            days = min(d for d in DAYS if (end - today).days <= d)
            told += await notifications.notify(
                session,
                event_key=EXPIRY,
                organisation_id=org,
                recipients=recipients,
                recipients_only=True,
                context={"kind": kind, "unit": unit_code, "end": str(end)},
                entity_type="tenancy",
                entity_id=str(lease.id),
                dedupe_key=f"tenancies:{kind}:{lease.id}:{end}:{days}",
            )
    logger.info("Tenancy reminders queued: %s", told, extra={"organisation_id": org})
    return told
