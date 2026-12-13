"""A consent recorded by staff on the org route is always sourced ``manual`` (#3424)."""

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from tests.contacts.test_org_action_keys import _setup
from tests.organisations.support import headers_for

BASE = "/api/v1/contacts/org/contacts"


async def test_a_body_source_is_ignored(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    setup = await _setup(db_async)
    headers = headers_for(setup["admin"], setup["org"].id)
    created = await async_client.post(
        BASE, headers=headers, json={"email": "consent-source@example.com"}
    )
    assert created.status_code in (200, 201), created.text
    contact_id = created.json()["id"]
    recorded = await async_client.post(
        f"{BASE}/{contact_id}/consents",
        headers=headers,
        json={"purpose": "marketing", "granted": True, "source": "unsubscribe"},
    )
    assert recorded.status_code == 201, recorded.text
    assert recorded.json()["source"] == "manual"
