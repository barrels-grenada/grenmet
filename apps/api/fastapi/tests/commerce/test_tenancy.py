"""Tenancy inventory and cross-organisation harness (ADR-0063, decision 2.10).

A new commerce table without ``organisation_id``, or a new ``/commerce/org``
operation without a cross-organisation case below, fails here on purpose.
"""

import uuid
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.commerce.constants import APP_KEY
from src.main import app
from src.organisations.models import MembershipRole, OrganisationApp
from src.orm import Base
from tests.commerce.support import (
    PRODUCTS_URL,
    create_product,
    entitled_org,
    org_headers,
)
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

ORG_PREFIX = "/api/v1/commerce/org"
ME_PREFIX = "/api/v1/commerce/me"
#: Salesbus keeps its own inventory and harness in ``test_salesbus_tenancy.py``.
SALESBUS_PREFIX = f"{ORG_PREFIX}/salesbus"
PRODUCT_ID = "{product_id}"
VICTIM_PRODUCT_PATH = f"{ORG_PREFIX}/products/{PRODUCT_ID}"
BARCODE = "{barcode}"
VICTIM_BARCODE = "5000112637922"
VICTIM_UNIT_ID = "0b6f7a52-6a0e-4b8e-9f63-2f0c5e7d1a11"
BARCODE_PATH = f"{ORG_PREFIX}/barcodes/{BARCODE}"
SALE_ID = "{sale_id}"
VICTIM_SALE_PATH = f"{ORG_PREFIX}/sales/{SALE_ID}"
HARNESS_SALE_ID = "5d0c8e1a-3b7f-4c2e-9a61-7e4f2b9c0d22"
HARNESS_VOID_ID = "8a2f6c4e-1d3b-4f5a-b7c9-0e1d2f3a4b55"

#: Every /commerce/org and /commerce/me operation -> a valid body for writes (None for
#: reads). Adding a route without a row here fails test_every_org_operation_is_covered.
#: The /commerce/me rows name no organisation, so the header case below skips them.
OPERATIONS: dict[tuple[str, str], dict[str, Any] | None] = {
    ("get", f"{ORG_PREFIX}/products"): None,
    ("post", f"{ORG_PREFIX}/products"): {"name": "Harness", "base_unit": "each"},
    ("get", VICTIM_PRODUCT_PATH): None,
    ("get", f"{VICTIM_PRODUCT_PATH}/prices"): None,
    ("post", f"{VICTIM_PRODUCT_PATH}/prices"): {"amount_minor": 100},
    ("get", f"{ME_PREFIX}/organisations"): None,
    ("patch", VICTIM_PRODUCT_PATH): {"zero_rated": True},
    ("get", f"{VICTIM_PRODUCT_PATH}/units"): None,
    ("post", f"{VICTIM_PRODUCT_PATH}/units"): {
        "id": VICTIM_UNIT_ID,
        "name": "Harness case",
        "units_per_unit": 24,
        "barcode": None,
    },
    ("get", BARCODE_PATH): None,
    ("put", f"{VICTIM_PRODUCT_PATH}/favourite"): {"position": 1},
    ("delete", f"{VICTIM_PRODUCT_PATH}/favourite"): None,
    ("get", f"{ORG_PREFIX}/favourites"): None,
    ("get", f"{ORG_PREFIX}/settings"): None,
    ("put", f"{ORG_PREFIX}/settings"): {"vat_registered": False},
    ("get", f"{ORG_PREFIX}/sales"): None,
    ("post", f"{ORG_PREFIX}/sales"): {
        "id": HARNESS_SALE_ID,
        "lines": [
            {
                "description": "Harness item",
                "quantity": 1,
                "unit_price_minor": 100,
                "vat_rate_bp": 0,
            }
        ],
        "tendered_minor": 100,
    },
    ("get", VICTIM_SALE_PATH): None,
    ("post", f"{VICTIM_SALE_PATH}/voids"): {"id": HARNESS_VOID_ID},
}
ORG_OPERATIONS = {
    key: body for key, body in OPERATIONS.items() if key[1].startswith(ORG_PREFIX)
}


def _url(path: str, product: dict[str, Any]) -> str:
    """Fill the victim's product id, barcode and sale id into an operation path."""
    return (
        path.replace(PRODUCT_ID, product["id"])
        .replace(BARCODE, VICTIM_BARCODE)
        .replace(SALE_ID, product["sale_id"])
    )


def test_every_commerce_table_carries_organisation_id() -> None:
    commerce = [t for t in Base.metadata.tables.values() if t.schema == "commerce"]
    assert commerce, "the commerce schema has no tables"
    missing = [t.fullname for t in commerce if "organisation_id" not in t.c]
    assert missing == [], f"commerce tables without organisation_id: {missing}"


def test_every_org_operation_is_covered() -> None:
    spec = app.openapi()
    found = {
        (method, path)
        for path, item in spec["paths"].items()
        if path.startswith((ORG_PREFIX, ME_PREFIX))
        and not path.startswith(SALESBUS_PREFIX)
        for method in item
        if method in {"get", "post", "put", "patch", "delete"}
    }
    covered = set(OPERATIONS)
    assert found == covered, (
        f"uncovered: {sorted(found - covered)}; stale: {sorted(covered - found)}"
    )


async def _victim_product(
    async_client: httpx.AsyncClient, db: AsyncSession
) -> tuple[Any, Any, dict[str, Any]]:
    victim_user, victim_org = await entitled_org(db, "Victim Co")
    product = await create_product(async_client, victim_user, victim_org, "Secret Cola")
    unit = await async_client.post(
        f"{PRODUCTS_URL}/{product['id']}/units",
        headers=org_headers(
            victim_user, victim_org, **{"Idempotency-Key": "victim-unit"}
        ),
        json={
            "id": str(uuid.uuid4()),
            "name": "Victim single",
            "units_per_unit": 1,
            "barcode": VICTIM_BARCODE,
        },
    )
    assert unit.status_code == 201, unit.text
    sale = await async_client.post(
        f"{ORG_PREFIX}/sales",
        headers=org_headers(
            victim_user, victim_org, **{"Idempotency-Key": "victim-sale"}
        ),
        json={
            "id": str(uuid.uuid4()),
            "lines": [
                {
                    "product_unit_id": unit.json()["id"],
                    "quantity": 2,
                    "unit_price_minor": 350,
                    "vat_rate_bp": 0,
                }
            ],
            "tendered_minor": 1000,
        },
    )
    assert sale.status_code == 201, sale.text
    return victim_user, victim_org, {**product, "sale_id": sale.json()["id"]}


@pytest.mark.parametrize(
    ("method", "path"),
    [
        key
        for key in OPERATIONS
        if PRODUCT_ID in key[1] or BARCODE in key[1] or SALE_ID in key[1]
    ],
)
async def test_other_organisations_product_answers_404(
    method: str,
    path: str,
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
) -> None:
    _, _victim_org, product = await _victim_product(async_client, db_async)
    attacker, attacker_org = await entitled_org(db_async, "Attacker Co")
    body = OPERATIONS[(method, path)]
    url = _url(path, product)
    headers = org_headers(attacker, attacker_org, **{"Idempotency-Key": "probe"})
    resp = await async_client.request(method.upper(), url, headers=headers, json=body)
    assert resp.status_code == 404, f"{method} {url}: {resp.status_code} {resp.text}"


@pytest.mark.parametrize(("method", "path"), list(ORG_OPERATIONS))
async def test_naming_another_organisation_in_the_header_answers_404(
    method: str,
    path: str,
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
) -> None:
    _victim_user, victim_org, product = await _victim_product(async_client, db_async)
    attacker, _ = await entitled_org(db_async, "Header Probe Co")
    body = OPERATIONS[(method, path)]
    url = _url(path, product)
    headers = headers_for(attacker, victim_org.id) | {"Idempotency-Key": "probe"}
    resp = await async_client.request(method.upper(), url, headers=headers, json=body)
    assert resp.status_code == 404, f"{method} {url}: {resp.status_code} {resp.text}"


async def test_product_list_shows_only_the_callers_organisation(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    victim_user, victim_org = await entitled_org(db_async, "List Victim")
    await create_product(async_client, victim_user, victim_org, "Victim Only")
    owner, org = await entitled_org(db_async, "List Owner")
    await create_product(async_client, owner, org, "Mine")
    resp = await async_client.get(PRODUCTS_URL, headers=org_headers(owner, org))
    names = [row["name"] for row in resp.json()["data"]]
    assert names == ["Mine"]


async def test_a_member_of_two_organisations_sees_each_separately(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    first = await make_org(db_async, "Two A", members=((user, MembershipRole.OWNER),))
    second = await make_org(db_async, "Two B", members=((user, MembershipRole.OWNER),))
    for org in (first, second):
        db_async.add(
            OrganisationApp(organisation_id=org.id, app_key=APP_KEY, enabled=True)
        )
    await db_async.commit()
    await create_product(async_client, user, first, "Only in A")
    resp = await async_client.get(PRODUCTS_URL, headers=org_headers(user, second))
    assert resp.status_code == 200
    assert resp.json()["data"] == []
