"""Budget requests: nobody reaches the requests of another organisation.

The other organisation's people hold every budget key for their whole organisation,
so only the organisation boundary keeps them out.
"""

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from tests.stores.budget_support import (
    ALL,
    API,
    BODY,
    DEPUTY_ADMIN,
    DIRECTOR,
    GENERAL,
    MANAGER,
    READ,
    RECEIVE,
    WRITE,
    accounts,
    act,
    asked,
    auth,
    change,
    director,
    general_manager,
    manager,
    new_try,
    person,
    read,
    requester,
)

OTHER = "other_org"
REQUEST = "/budget-requests/00000000-0000-4000-8000-000000000001"
SEEN = {"revision": 1, "round": 1}
DECISION = {"step": "manager", "round": 1, "note": "For the training room"}


async def _outsider(db: AsyncSession) -> User:
    return await person(
        db,
        "other_hq",
        READ,
        WRITE,
        MANAGER,
        DIRECTOR,
        GENERAL,
        RECEIVE,
        DEPUTY_ADMIN,
        scope=ALL,
        organisation=OTHER,
    )


async def _request_waiting_for(
    db: AsyncSession, client: httpx.AsyncClient, step: str
) -> str:
    """A sent request of the first organisation that waits for ``step``."""
    created = await asked(client, await requester(db), submit=True)
    signers = {
        "manager": await manager(db),
        "director": await director(db),
        "general": await general_manager(db),
    }
    for name, signer in signers.items():
        if name == step:
            break
        signed = await act(client, signer, created["id"], "approve")
        assert signed.status_code == 200, signed.text
    return str(created["id"])


async def test_another_organisation_cannot_read_a_request(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    request_id = await _request_waiting_for(db_async, async_client, "manager")
    outsider = await _outsider(db_async)

    assert (await read(async_client, outsider, request_id)).status_code == 404
    history = await async_client.get(
        f"/api/v1/audit/stores_budget_request/{request_id}", headers=auth(outsider)
    )
    assert history.status_code == 403
    for query in ("", "?waiting_for_me=true"):
        listing = await async_client.get(
            f"{API}/budget-requests{query}", headers=auth(outsider)
        )
        assert listing.status_code == 200, listing.text
        assert (listing.json()["count"], listing.json()["data"]) == (0, [])

    # The same reach inside the organisation does read it.
    own = await accounts(db_async)
    assert (await read(async_client, own, request_id)).status_code == 200


@pytest.mark.parametrize("step", ["manager", "director", "general"])
async def test_another_organisation_cannot_decide_a_request(
    db_async: AsyncSession, async_client: httpx.AsyncClient, step: str
) -> None:
    request_id = await _request_waiting_for(db_async, async_client, step)
    outsider = await _outsider(db_async)
    decision = {"step": step, "round": 1, "note": "From another employer"}

    for verb in ("approve", "reject", "return"):
        refused = await act(async_client, outsider, request_id, verb, **decision)
        assert refused.status_code == 404, (verb, refused.text)

    own = await accounts(db_async)
    seen = (await read(async_client, own, request_id)).json()
    assert seen["status"] == f"waiting_{step}"


async def test_another_organisation_cannot_receive_change_send_or_cancel(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    approved = await _request_waiting_for(db_async, async_client, "accounts")
    draft = (await asked(async_client, await requester(db_async)))["id"]
    outsider = await _outsider(db_async)

    received = await act(async_client, outsider, approved, "receive")
    assert received.status_code == 404, received.text
    changed = await change(async_client, outsider, draft, BODY)
    assert changed.status_code == 404, changed.text
    for verb in ("submit", "cancel"):
        refused = await act(async_client, outsider, draft, verb)
        assert refused.status_code == 404, (verb, refused.text)

    own = await accounts(db_async)
    assert (await read(async_client, own, approved)).json()["status"] == "approved"


async def test_the_deputy_of_one_organisation_is_not_shown_to_or_set_by_another(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    admin = await person(db_async, "dept_hq", DEPUTY_ADMIN, scope=ALL)
    deputy = await general_manager(db_async)
    outsider = await _outsider(db_async)
    url = f"{API}/budget-deputy"
    named = {"user_id": str(deputy.id), "replaces": None}

    # Someone employed elsewhere cannot be named.
    refused = await async_client.put(url, headers=auth(outsider), json=named)
    assert refused.status_code in (404, 422), refused.text
    saved = await async_client.put(url, headers=auth(admin), json=named)
    assert saved.status_code == 200, saved.text

    theirs = await async_client.get(url, headers=auth(outsider))
    assert str(deputy.id) not in theirs.text


async def test_a_budget_draft_cannot_be_filed_from_another_organisations_page(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    employee = await _outsider(db_async)
    headers = new_try(employee)
    url = f"{API}/budget-requests"
    refused = await async_client.post(
        url, headers={**headers, "X-Barrels-Organisation": "gaa"}, json=BODY
    )
    assert refused.status_code == 403, refused.text
    assert (await async_client.get(url, headers=auth(employee))).json()["count"] == 0
    saved = await async_client.post(
        url, headers={**headers, "X-Barrels-Organisation": OTHER}, json=BODY
    )
    assert saved.status_code == 201, saved.text
    assert saved.json()["organisation_id"] == OTHER


@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        ("GET", "/access", None),
        ("GET", "/budget-requests", None),
        ("GET", REQUEST, None),
        ("PATCH", REQUEST, BODY | SEEN),
        ("POST", f"{REQUEST}/submit", SEEN),
        ("POST", f"{REQUEST}/cancel", SEEN),
        ("POST", f"{REQUEST}/approve", DECISION),
        ("POST", f"{REQUEST}/reject", DECISION),
        ("POST", f"{REQUEST}/return", DECISION),
        ("POST", f"{REQUEST}/receive", {}),
        ("GET", "/budget-deputy", None),
        ("GET", "/budget-deputy/people", None),
        (
            "PUT",
            "/budget-deputy",
            {"user_id": "00000000-0000-4000-8000-000000000002", "replaces": None},
        ),
    ],
)
async def test_budget_operations_require_the_page_organisation_to_match_employment(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    method: str,
    path: str,
    body: dict[str, object] | None,
) -> None:
    employee = await _outsider(db_async)
    response = await async_client.request(
        method,
        f"{API}{path}",
        headers={**auth(employee), "X-Barrels-Organisation": "gaa"},
        json=body,
    )
    assert response.status_code == 403, response.text
    assert response.json()["detail"].startswith(
        "You no longer work for the organisation on this page."
    )
