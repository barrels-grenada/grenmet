"""Bells carry the stamped number alone."""

from uuid import UUID

from sqlalchemy import Select, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.notifications import events, service
from src.organisations import grants
from src.organisations.models import (
    Membership,
    MembershipStatus,
    OrganisationStatus,
    PlatformOrganisation,
)

OFFERED = "fleet.offered"
TAKEN_OVER = "fleet.taken_over"
DECLINED = "fleet.declined"
HANDOVER = "fleet.handed_over"
TENANT = "fleet.tenant_conflict"
OVERDUE = "fleet.key_overdue"
DATES = {
    "service_due_on": "service",
    "insurance_until": "insurance",
    "licence_until": "licence",
}


def register() -> None:
    notices = {
        OFFERED: ("A key is offered to you", "Proposed holder"),
        TAKEN_OVER: ("Key taken over", "Previous holder"),
        DECLINED: ("Key offer declined", "Current holder"),
        HANDOVER: ("Key handed to you", "New holder"),
        TENANT: ("Key also held by a tenant", "Keys officers"),
        OVERDUE: ("Key overdue", "Holder and keys officers"),
    }
    for field in DATES.values():
        for stage, when in (
            (30, "due within 30 days"),
            (7, "due within seven days"),
            (0, "overdue"),
        ):
            notices[f"fleet.{field}_{stage}"] = (
                f"Vehicle {field} {when}",
                "Vehicle managers",
            )
    for key, (title, audience) in notices.items():
        events.register(
            events.EventDef(
                key=key,
                label=title,
                description=title,
                audience=audience,
                title=title,
                body=title + " · {{ number }}",
                variables=("number",),
                receivers=events.ORGANISATION_MEMBERS,
                default_email=False,
            )
        )


def active(org: str) -> Select[tuple[Membership]]:
    return (
        select(Membership)
        .join(User, User.id == Membership.user_id)
        .join(
            PlatformOrganisation, PlatformOrganisation.id == Membership.organisation_id
        )
        .where(
            Membership.organisation_id == org,
            Membership.status == MembershipStatus.ACTIVE.value,
            User.is_active.is_(True),
            PlatformOrganisation.status == OrganisationStatus.ACTIVE.value,
        )
    )


async def recipients(
    session: AsyncSession, org: str
) -> tuple[set[UUID], set[UUID], set[UUID]]:
    members = set[UUID]()
    officers = set[UUID]()
    managers = set[UUID]()
    for member in await session.scalars(active(org)):
        members.add(member.user_id)
        keys = await grants.effective_keys(session, membership=member)
        if "fleet.keys.sign_out" in keys:
            officers.add(member.user_id)
        if "fleet.vehicles.write" in keys:
            managers.add(member.user_id)
    return members, officers, managers


async def bell(
    session: AsyncSession,
    org: str,
    event: str,
    number: str,
    users: set[UUID],
    token: str,
) -> int:
    if not users:
        return 0
    return await service.notify(
        session,
        event_key=event,
        organisation_id=org,
        recipients=users,
        recipients_only=True,
        context={"number": number},
        dedupe_key=f"{event}:{token}",
    )
