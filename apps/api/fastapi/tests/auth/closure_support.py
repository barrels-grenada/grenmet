"""Shared steps of the closed-account tests (#5140)."""

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.auth.closure_models import AccountClosure
from src.auth.models import User

AUTH = "/api/v1/auth"
ME = f"{AUTH}/users/me"
SESSIONS = f"{AUTH}/sessions"
CLOSED = f"{AUTH}/closed-account"
PASSWORD = "password123"
CODE = "246810"


async def sign_in(client: httpx.AsyncClient, email: str) -> httpx.Response:
    return await client.post(SESSIONS, json={"email": email, "password": PASSWORD})


async def headers_of(client: httpx.AsyncClient, email: str) -> dict[str, str]:
    answer = await sign_in(client, email)
    assert answer.status_code == 200, answer.text
    return {"Authorization": "Bearer " + answer.json()["access_token"]}


async def close(client: httpx.AsyncClient, user: User, **body: object) -> str:
    """Close the account as the delete page does; the final date it answers."""
    headers = await headers_of(client, user.email)
    answer = await client.request("DELETE", ME, headers=headers, json=body)
    assert answer.status_code == 200, answer.text
    until = answer.json()["restorable_until"]
    assert until is not None
    return str(until)


async def prove(
    client: httpx.AsyncClient, email: str, **body: object
) -> httpx.Response:
    asked = await client.post(f"{CLOSED}/code", json={"email": email})
    assert asked.status_code == 200, asked.text
    return await client.post(
        f"{CLOSED}/check", json={"email": email, "code": CODE, **body}
    )


async def proof_of(client: httpx.AsyncClient, email: str) -> str:
    answer = await prove(client, email)
    assert answer.status_code == 200, answer.text
    return str(answer.json()["proof"])


async def closure_of(db: AsyncSession, user: User) -> AccountClosure:
    rows = await db.scalars(
        select(AccountClosure)
        .where(AccountClosure.user_id == user.id)
        .order_by(AccountClosure.closed_at.desc())
        .execution_options(populate_existing=True)
    )
    row = rows.first()
    assert row is not None
    return row


async def mails(db: AsyncSession, prefix: str) -> list[outbox.Outbox]:
    rows = await db.scalars(
        select(outbox.Outbox).where(outbox.Outbox.dedupe_key.startswith(prefix))
    )
    return list(rows.all())
