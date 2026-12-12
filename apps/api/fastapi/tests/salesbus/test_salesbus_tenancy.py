"""Salesbus tenancy inventory and cross-organisation harness (ADR-0063, #2669).

A new ``/commerce/org/salesbus`` operation without a row in ``OPERATIONS`` fails
``test_every_salesbus_operation_is_covered`` on purpose.
"""

import uuid
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.contacts.models import Contact
from src.main import app
from src.salesbus.models import SalesbusVisit
from tests.commerce.support import create_product, entitled_org, org_headers
from tests.organisations.support import headers_for
from tests.salesbus.salesbus_support import (
    ROUTES_URL,
    RUNS_URL,
    SALESBUS_URL,
    create_route,
    route_and_run,
    visit_body,
)

ROUTE_ID = "{route_id}"
RUN_ID = "{run_id}"
STOP_ID = "{stop_id}"
RUN_PATH = f"{RUNS_URL}/{RUN_ID}"

#: Every Salesbus operation -> a valid body for writes (None for reads).
OPERATIONS: dict[tuple[str, str], dict[str, Any] | None] = {
    ("get", ROUTES_URL): None,
    ("post", ROUTES_URL): {"name": "Harness", "stops": [{"label": "Probe"}]},
    ("get", RUNS_URL): None,
    ("post", RUNS_URL): {"route_id": ROUTE_ID},
    ("get", RUN_PATH): None,
    ("get", f"{RUN_PATH}/visits"): None,
    ("post", f"{RUN_PATH}/visits"): {"stop_id": STOP_ID},
    ("get", f"{RUN_PATH}/summary"): None,
}


def test_every_salesbus_operation_is_covered() -> None:
    spec = app.openapi()
    found = {
        (method, path)
        for path, item in spec["paths"].items()
        if path.startswith(SALESBUS_URL)
        for method in item
        if method in {"get", "post", "put", "patch", "delete"}
    }
    covered = set(OPERATIONS)
    assert found == covered, (
        f"uncovered: {sorted(found - covered)}; stale: {sorted(covered - found)}"
    )


def _fill(value: Any, ids: dict[str, str]) -> Any:
    if isinstance(value, str):
        for placeholder, real in ids.items():
            value = value.replace(placeholder, real)
        return value
    if isinstance(value, dict):
        return {k: _fill(v, ids) for k, v in value.items()}
    if isinstance(value, list):
        return [_fill(v, ids) for v in value]
    return value


async def _victim(
    client: httpx.AsyncClient, db: AsyncSession
) -> tuple[Any, Any, dict[str, str]]:
    user, org = await entitled_org(db, "Victim Distributor")
    route, run = await route_and_run(client, user, org)
    product = await create_product(client, user, org, "Victim Juice")
    stop = route["stops"][0]["id"]
    resp = await client.post(
        f"{RUNS_URL}/{run['id']}/visits",
        headers=org_headers(user, org),
        json=visit_body(
            stop,
            [{"product_id": product["id"], "quantity": 2, "unit_price_minor": 500}],
            cash_collected_minor=1000,
        ),
    )
    assert resp.status_code == 201, resp.text
    ids = {ROUTE_ID: route["id"], RUN_ID: run["id"], STOP_ID: route["stops"][1]["id"]}
    return user, org, ids


def _body(method: str, path: str, ids: dict[str, str]) -> dict[str, Any] | None:
    body = OPERATIONS[(method, path)]
    if path.endswith("/visits") and method == "post":
        body = visit_body(ids[STOP_ID], [])
    return _fill(body, ids)


@pytest.mark.parametrize(
    ("method", "path"),
    [key for key in OPERATIONS if ROUTE_ID in str(OPERATIONS[key]) or RUN_ID in key[1]],
)
async def test_other_organisations_run_or_route_answers_404(
    method: str,
    path: str,
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
) -> None:
    _, _, ids = await _victim(async_client, db_async)
    attacker, attacker_org = await entitled_org(db_async, "Attacker Distributor")
    url = _fill(path, ids)
    resp = await async_client.request(
        method.upper(),
        url,
        headers=org_headers(attacker, attacker_org, **{"Idempotency-Key": "probe"}),
        json=_body(method, path, ids),
    )
    assert resp.status_code == 404, f"{method} {url}: {resp.status_code} {resp.text}"


@pytest.mark.parametrize(("method", "path"), list(OPERATIONS))
async def test_naming_another_organisation_in_the_header_answers_404(
    method: str,
    path: str,
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
) -> None:
    _, victim_org, ids = await _victim(async_client, db_async)
    attacker, _ = await entitled_org(db_async, "Header Probe Distributor")
    url = _fill(path, ids)
    headers = headers_for(attacker, victim_org.id) | {"Idempotency-Key": "probe"}
    resp = await async_client.request(
        method.upper(), url, headers=headers, json=_body(method, path, ids)
    )
    assert resp.status_code == 404, f"{method} {url}: {resp.status_code} {resp.text}"


async def test_a_driver_sees_only_their_organisations_runs_and_routes(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    await _victim(async_client, db_async)
    driver, org = await entitled_org(db_async, "Driver Co")
    await create_route(async_client, driver, org, name="Mine")
    routes = await async_client.get(ROUTES_URL, headers=org_headers(driver, org))
    runs = await async_client.get(RUNS_URL, headers=org_headers(driver, org))
    assert [r["name"] for r in routes.json()["data"]] == ["Mine"]
    assert runs.json()["data"] == []


async def test_a_line_naming_another_organisations_product_is_404(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    victim_user, victim_org = await entitled_org(db_async, "Product Owner")
    secret = await create_product(async_client, victim_user, victim_org, "Secret")
    driver, org = await entitled_org(db_async, "Borrower")
    route, run = await route_and_run(async_client, driver, org)
    resp = await async_client.post(
        f"{RUNS_URL}/{run['id']}/visits",
        headers=org_headers(driver, org),
        json=visit_body(
            route["stops"][0]["id"],
            [{"product_id": secret["id"], "quantity": 1, "unit_price_minor": 1}],
        ),
    )
    assert resp.status_code == 404, resp.text


async def test_a_visit_client_id_from_another_organisation_is_id_reused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    victim_user, victim_org = await entitled_org(db_async, "First Van Co")
    v_route, v_run = await route_and_run(async_client, victim_user, victim_org)
    shared_id = str(uuid.uuid4())
    body = visit_body(v_route["stops"][0]["id"], []) | {"id": shared_id}
    first = await async_client.post(
        f"{RUNS_URL}/{v_run['id']}/visits",
        headers=org_headers(victim_user, victim_org),
        json=body,
    )
    assert first.status_code == 201, first.text
    driver, org = await entitled_org(db_async, "Second Van Co")
    route, run = await route_and_run(async_client, driver, org)
    resp = await async_client.post(
        f"{RUNS_URL}/{run['id']}/visits",
        headers=org_headers(driver, org),
        json=visit_body(route["stops"][0]["id"], []) | {"id": shared_id},
    )
    assert resp.status_code == 409
    assert "id_reused" in resp.text


async def test_a_stop_contact_from_another_organisation_is_404(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    _victim_user, victim_org = await entitled_org(db_async, "Contact Owner")
    contact = Contact(organisation_id=victim_org.id, name="Their shop", source="test")
    db_async.add(contact)
    await db_async.commit()
    driver, org = await entitled_org(db_async, "Contact Prober")
    resp = await async_client.post(
        ROUTES_URL,
        headers=org_headers(driver, org, **{"Idempotency-Key": "contact-probe"}),
        json={"name": "Probe", "stops": [{"label": "X", "contact_id": contact.id}]},
    )
    assert resp.status_code == 404, resp.text


async def test_a_visit_posted_into_another_organisations_run_writes_nothing(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    victim_user, victim_org, ids = await _victim(async_client, db_async)
    attacker, attacker_org = await entitled_org(db_async, "Writer Distributor")
    body = visit_body(ids[STOP_ID], [])
    url = f"{RUNS_URL}/{ids[RUN_ID]}/visits"
    for headers in (
        org_headers(attacker, attacker_org),
        headers_for(attacker, victim_org.id),
    ):
        resp = await async_client.post(url, headers=headers, json=body)
        assert resp.status_code == 404, resp.text
    stored = await db_async.scalar(
        select(func.count()).where(SalesbusVisit.id == uuid.UUID(body["id"]))
    )
    assert stored == 0
    visits = await async_client.get(url, headers=org_headers(victim_user, victim_org))
    assert len(visits.json()) == 1
