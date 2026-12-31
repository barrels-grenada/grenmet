import uuid
from datetime import timedelta
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import RoleAssignmentScope, User
from src.auth.utils import create_access_token
from src.notifications.models import Notification
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)

API = "/api/v1/staff-tickets"
IT = "staff_tickets.computers.handle"
DUTY = "staff_tickets.other.handle"


def auth(user: User) -> dict[str, str]:
    return {
        "Authorization": f"Bearer {create_access_token(user.id, timedelta(minutes=15))}"
    }


async def staff(
    db: AsyncSession,
    *keys: str,
    department: str = "tickets_dept",
    scope: RoleAssignmentScope = RoleAssignmentScope.ALL,
    organisation: str = "gaa",
) -> User:
    await make_department(db, department, organisation_id=organisation)
    user = await make_user(db)
    await make_employee(db, user=user, department_id=department)
    if keys:
        role, _ = await make_role_with_permission(db, *keys)
        await assign_role(
            db,
            user=user,
            role=role,
            scope=scope,
            department_id=department
            if scope == RoleAssignmentScope.DEPARTMENT
            else None,
            organisation_id=organisation,
        )
    return user


def form(kind: str = "computers", **changes: Any) -> dict[str, Any]:
    return {
        "kind": kind,
        "what": "The printer at check-in is dead",
        "place": "Departures, counter 4",
        "once": str(uuid.uuid4()),
        **changes,
    }


def message(text: str, kind: str = "computers") -> dict[str, str]:
    return {"kind": kind, "text": text, "once": str(uuid.uuid4())}


async def reported(
    client: httpx.AsyncClient, user: User, kind: str = "computers"
) -> dict[str, Any]:
    answer = await client.post(API, headers=auth(user), json=form(kind))
    assert answer.status_code == 201, answer.text
    ticket: dict[str, Any] = answer.json()
    return ticket


async def step(
    client: httpx.AsyncClient,
    user: User,
    ticket: dict[str, Any],
    name: str,
    **body: Any,
) -> httpx.Response:
    return await client.post(
        f"{API}/{ticket['id']}/{name}",
        headers=auth(user),
        json={"version": ticket["version"], **body},
    )


async def told(db: AsyncSession, user: User) -> list[str]:
    """The keys of what the person was told, in order."""
    rows = await db.scalars(
        select(Notification.event_key)
        .where(Notification.recipient_user_id == user.id)
        .order_by(Notification.created_at)
    )
    return list(rows.all())
