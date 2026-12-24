"""Shared set-up of the incident report tests: an organisation with its people."""

import uuid
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.organisations.models import (
    Membership,
    MembershipGrant,
    MembershipRole,
    new_grant_id,
)
from src.utils.datetime import utc_now
from tests.factories import make_user
from tests.organisations.support import make_org

API = "/api/v1/incidents/org"


@dataclass(frozen=True)
class People:
    org_id: str
    owner: User
    responder: User
    manager: User
    department: User
    safety: User


async def grant(db: AsyncSession, org_id: str, user: User, role_key: str) -> None:
    membership = await db.scalar(
        select(Membership).where(
            Membership.organisation_id == org_id, Membership.user_id == user.id
        )
    )
    assert membership is not None
    db.add(
        MembershipGrant(
            id=new_grant_id(),
            membership_id=membership.id,
            organisation_id=org_id,
            role_key=role_key,
            granted_at=utc_now(),
        )
    )
    await db.commit()


async def people(db: AsyncSession) -> People:
    users = [await make_user(db) for _ in range(5)]
    org = await make_org(
        db,
        f"Airport {uuid.uuid4().hex[:6]}",
        members=(
            (users[0], MembershipRole.OWNER),
            *((user, MembershipRole.MEMBER) for user in users[1:]),
        ),
        apps=("incidents",),
    )
    for user, role in zip(
        users[1:],
        (
            "incidents-responder",
            "incidents-manager",
            "incidents-department-commenter",
            "incidents-safety-office",
        ),
        strict=True,
    ):
        await grant(db, org.id, user, role)
    return People(org.id, *users)
