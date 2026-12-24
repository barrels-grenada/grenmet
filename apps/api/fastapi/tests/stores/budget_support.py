"""Shared set-up for the budget request tests: people, grants and small API calls."""

import uuid
from datetime import timedelta
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import Role, RoleAssignmentScope, User
from src.auth.permissions import DEFAULT_ROLES
from src.auth.utils import create_access_token
from src.notifications.models import Notification
from src.staff.models import Organisation
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)

API = "/api/v1/stores"
READ = "stores.budget_request.read"
WRITE = "stores.budget_request.write"
SUBMIT = "stores.budget_request.submit"
MANAGER = "stores.budget_request.approve_manager"
DIRECTOR = "stores.budget_request.approve_director"
GENERAL = "stores.budget_request.approve_general"
RECEIVE = "stores.budget_request.receive"
DEPUTY_ADMIN = "stores.budget_deputy.manage"

DEPARTMENT = RoleAssignmentScope.DEPARTMENT
ALL = RoleAssignmentScope.ALL
SELF = RoleAssignmentScope.SELF

BODY: dict[str, Any] = {
    "budget_year": 2027,
    "item": "Folding tables",
    "details": "Twelve tables for the training room",
    "budget_line": "Furniture",
    "basis": "budgeted",
    "currency": "XCD",
    "budgeted_amount_minor": 500_00,
    "requested_amount_minor": 450_00,
}


async def with_role(
    db: AsyncSession,
    user: User,
    role_name: str,
    *,
    scope: RoleAssignmentScope = DEPARTMENT,
    department: str | None = None,
) -> User:
    """Give ``user`` the seeded role called ``role_name`` (the one notices are sent to)."""
    role = await db.scalar(select(Role).where(Role.name == role_name))
    if role is None:
        role, _ = await make_role_with_permission(
            db, *DEFAULT_ROLES[role_name][1], role_name=role_name
        )
    await assign_role(
        db,
        user=user,
        role=role,
        scope=scope,
        department_id=department if scope == DEPARTMENT else None,
    )
    return user


async def told(db: AsyncSession, user: User, event_key: str) -> list[Notification]:
    return list(
        (
            await db.scalars(
                select(Notification).where(
                    Notification.recipient_user_id == user.id,
                    Notification.event_key == event_key,
                )
            )
        ).all()
    )


def auth(user: User) -> dict[str, str]:
    token = create_access_token(user.id, timedelta(minutes=15))
    return {"Authorization": f"Bearer {token}"}


def new_try(user: User) -> dict[str, str]:
    """The headers of a new request: a key of its own for each try."""
    return {**auth(user), "Idempotency-Key": str(uuid.uuid4())}


async def grant(
    db: AsyncSession,
    user: User,
    *keys: str,
    scope: RoleAssignmentScope = DEPARTMENT,
    department: str | None = None,
    organisation: str = "gaa",
) -> None:
    """Give ``user`` a role holding ``keys`` at ``scope`` (for DEPARTMENT: ``department``)."""
    role, _ = await make_role_with_permission(db, *keys)
    await assign_role(
        db,
        user=user,
        role=role,
        scope=scope,
        department_id=department if scope == DEPARTMENT else None,
        organisation_id=organisation,
    )


async def person(
    db: AsyncSession,
    department: str = "dept_a",
    *keys: str,
    scope: RoleAssignmentScope | None = None,
    held_for: str | None = None,
    organisation: str = "gaa",
) -> User:
    """An active employee of ``department`` holding ``keys``.

    ``scope`` defaults to DEPARTMENT for the approval keys' own department and SELF
    for people who only ask; ``held_for`` is the department a DEPARTMENT grant covers
    (default: the person's own). ``organisation`` is the employer; department ids are
    unique across organisations, so another employer needs a department of its own.
    """
    if WRITE in keys and SUBMIT not in keys:
        # Whoever may ask may also send the request: one grant, two keys.
        keys = (*keys, SUBMIT)
    if await db.get(Organisation, organisation) is None:
        db.add(Organisation(id=organisation, code=organisation, name=organisation))
        await db.commit()
    await make_department(db, department, organisation_id=organisation)
    if held_for:
        await make_department(db, held_for)
    user = await make_user(db)
    await make_employee(db, user=user, department_id=department)
    if keys:
        await grant(
            db,
            user,
            *keys,
            scope=scope or DEPARTMENT,
            department=held_for or department,
            organisation=organisation,
        )
    return user


async def requester(db: AsyncSession, department: str = "dept_a") -> User:
    return await person(db, department, READ, WRITE, SUBMIT, scope=SELF)


async def manager(db: AsyncSession, department: str = "dept_a") -> User:
    return await person(db, department, READ, MANAGER)


async def director(db: AsyncSession, department: str = "dept_a") -> User:
    return await person(db, department, READ, DIRECTOR)


async def general_manager(db: AsyncSession, department: str = "dept_hq") -> User:
    return await person(db, department, READ, GENERAL, scope=ALL)


async def accounts(db: AsyncSession, department: str = "dept_fin") -> User:
    return await person(db, department, READ, RECEIVE, scope=ALL)


async def deputy_admin(db: AsyncSession, department: str = "dept_hq") -> User:
    return await person(db, department, DEPUTY_ADMIN, scope=ALL)


async def put_deputy(
    client: httpx.AsyncClient, admin: User, user_id: object
) -> httpx.Response:
    """Name somebody from a page that shows who the deputy is now."""
    shown = await client.get(f"{API}/budget-deputy", headers=auth(admin))
    replaces = shown.json().get("user_id") if shown.status_code == 200 else None
    return await client.put(
        f"{API}/budget-deputy",
        headers=auth(admin),
        json={"user_id": str(user_id), "replaces": replaces},
    )


async def name_deputy(
    db: AsyncSession,
    client: httpx.AsyncClient,
    deputy: User,
    department: str = "dept_hq",
) -> None:
    admin = await deputy_admin(db, department)
    response = await put_deputy(client, admin, deputy.id)
    assert response.status_code == 200, response.text


async def ask(
    client: httpx.AsyncClient,
    user: User,
    *,
    submit: bool = False,
    **changes: Any,
) -> httpx.Response:
    """Save a draft; with ``submit`` also send it, and answer with the submit's reply."""
    created = await client.post(
        f"{API}/budget-requests",
        headers=new_try(user),
        json={**BODY, **changes},
    )
    if not submit or created.status_code != 201:
        return created
    return await client.post(
        f"{API}/budget-requests/{created.json()['id']}/submit",
        headers=auth(user),
        json=seen_draft(created.json()),
    )


def seen_draft(draft: dict[str, Any]) -> dict[str, Any]:
    """What a submit says about the draft the person was looking at."""
    return {"revision": draft.get("revision", 1), "round": draft["round"]}


async def asked(
    client: httpx.AsyncClient, user: User, *, submit: bool = False, **changes: Any
) -> dict[str, Any]:
    response = await ask(client, user, submit=submit, **changes)
    assert response.status_code == (200 if submit else 201), response.text
    return response.json()


async def change(
    client: httpx.AsyncClient, user: User, request_id: str, body: dict[str, Any]
) -> httpx.Response:
    """Change the draft as the page shows it now, unless ``body`` names what was seen."""
    seen = await read(client, user, request_id)
    shown = (
        seen_draft(seen.json())
        if seen.status_code == 200
        else {"revision": 1, "round": 1}
    )
    return await client.patch(
        f"{API}/budget-requests/{request_id}", headers=auth(user), json=shown | body
    )


async def act(
    client: httpx.AsyncClient,
    user: User,
    request_id: str,
    verb: str,
    **body: Any,
) -> httpx.Response:
    """Post a verb. A decision names the step and round the caller is looking at, and a
    submit or a cancel the request: unless the test names them, they are read from the request first,
    like a screen does."""
    if verb in ("submit", "cancel") and not body:
        seen = await read(client, user, request_id)
        body = (
            seen_draft(seen.json())
            if seen.status_code == 200
            else {"revision": 1, "round": 1}
        )
    if verb in ("approve", "reject", "return") and "step" not in body:
        seen = await read(client, user, request_id)
        if seen.status_code == 200:
            detail = seen.json()
            waiting = next(
                (s["step"] for s in detail["steps"] if s["state"] == "waiting"),
                "manager",
            )
            body = {"step": waiting, "round": detail["round"], **body}
        else:
            body = {"step": "manager", "round": 1, **body}
    return await client.post(
        f"{API}/budget-requests/{request_id}/{verb}", headers=auth(user), json=body
    )


async def read(
    client: httpx.AsyncClient, user: User, request_id: str
) -> httpx.Response:
    return await client.get(f"{API}/budget-requests/{request_id}", headers=auth(user))


def step_states(detail: dict[str, Any]) -> dict[str, str]:
    return {step["step"]: step["state"] for step in detail["steps"]}
