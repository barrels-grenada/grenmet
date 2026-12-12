"""Commerce routes enforce their keys (ADR-0044, ADR-0063 section 2).

Members hold exact keys through a test-only role bundle (see
``install_test_role_bundles``). Each write needs its own key; reads need
``commerce.sell``. A member without the key is refused with 403, not 404: they
are in the organisation, they just may not do this.
"""

import uuid
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from tests.commerce.support import (
    PRODUCTS_URL,
    create_product,
    entitled_org,
    install_test_role_bundles,
    keyed_member,
    org_headers,
)

SETTINGS_URL = "/api/v1/commerce/org/settings"
FAVOURITES_URL = "/api/v1/commerce/org/favourites"
BARCODE_URL = "/api/v1/commerce/org/barcodes/5000112637922"

SELL = frozenset({"commerce.sell"})
CATALOGUE = frozenset({"commerce.catalogue.manage"})
SETTINGS = frozenset({"commerce.settings.manage"})


async def _setup(
    async_client: httpx.AsyncClient, db: AsyncSession, monkeypatch: Any, name: str
) -> tuple[Any, Any, dict[str, Any], dict[str, frozenset[str]]]:
    owner, org = await entitled_org(db, name)
    registry = install_test_role_bundles(monkeypatch)
    product = await create_product(async_client, owner, org, f"{name} item")
    unit = await async_client.post(
        f"{PRODUCTS_URL}/{product['id']}/units",
        headers=org_headers(owner, org, **{"Idempotency-Key": "seed-unit"}),
        json={
            "id": str(uuid.uuid4()),
            "name": "Single",
            "units_per_unit": 1,
            "barcode": "5000112637922",
        },
    )
    assert unit.status_code == 201, unit.text
    return owner, org, product, registry


def _writes(product_id: str) -> list[tuple[str, str, Any, bool]]:
    """(method, url, body, needs Idempotency-Key) for every organisation write."""
    return [
        ("patch", f"{PRODUCTS_URL}/{product_id}", {"zero_rated": True}, False),
        ("put", f"{PRODUCTS_URL}/{product_id}/favourite", {"position": 1}, False),
        ("delete", f"{PRODUCTS_URL}/{product_id}/favourite", None, False),
        (
            "post",
            f"{PRODUCTS_URL}/{product_id}/units",
            {
                "id": str(uuid.uuid4()),
                "name": "Case",
                "units_per_unit": 24,
                "barcode": None,
            },
            True,
        ),
        ("put", SETTINGS_URL, {"vat_registered": True}, False),
    ]


async def test_sell_only_is_refused_every_write(
    async_client: httpx.AsyncClient, db_async: AsyncSession, monkeypatch: Any
) -> None:
    _owner, org, product, registry = await _setup(
        async_client, db_async, monkeypatch, "Sell Only Co"
    )
    member = await keyed_member(db_async, org, registry, SELL)
    for method, url, body, needs_key in _writes(product["id"]):
        headers = org_headers(
            member, org, **({"Idempotency-Key": "denied"} if needs_key else {})
        )
        resp = await async_client.request(
            method.upper(), url, headers=headers, json=body
        )
        assert resp.status_code == 403, (
            f"{method} {url}: {resp.status_code} {resp.text}"
        )


async def test_catalogue_key_cannot_save_settings(
    async_client: httpx.AsyncClient, db_async: AsyncSession, monkeypatch: Any
) -> None:
    owner, org, _product, registry = await _setup(
        async_client, db_async, monkeypatch, "Catalogue Only Co"
    )
    member = await keyed_member(db_async, org, registry, CATALOGUE)
    resp = await async_client.put(
        SETTINGS_URL, headers=org_headers(member, org), json={"vat_registered": True}
    )
    assert resp.status_code == 403, resp.text
    unchanged = await async_client.get(SETTINGS_URL, headers=org_headers(owner, org))
    assert unchanged.json()["vat_registered"] is False


async def test_catalogue_key_can_change_products(
    async_client: httpx.AsyncClient, db_async: AsyncSession, monkeypatch: Any
) -> None:
    _owner, org, product, registry = await _setup(
        async_client, db_async, monkeypatch, "Catalogue Works Co"
    )
    member = await keyed_member(db_async, org, registry, CATALOGUE)
    resp = await async_client.patch(
        f"{PRODUCTS_URL}/{product['id']}",
        headers=org_headers(member, org),
        json={"zero_rated": True},
    )
    assert resp.status_code == 200, resp.text


async def test_settings_key_saves_settings(
    async_client: httpx.AsyncClient, db_async: AsyncSession, monkeypatch: Any
) -> None:
    _owner, org, _product, registry = await _setup(
        async_client, db_async, monkeypatch, "Settings Key Co"
    )
    member = await keyed_member(db_async, org, registry, SETTINGS)
    resp = await async_client.put(
        SETTINGS_URL, headers=org_headers(member, org), json={"vat_registered": True}
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["vat_registered"] is True


async def test_settings_key_alone_cannot_read_the_catalogue(
    async_client: httpx.AsyncClient, db_async: AsyncSession, monkeypatch: Any
) -> None:
    _owner, org, product, registry = await _setup(
        async_client, db_async, monkeypatch, "Settings Reader Co"
    )
    member = await keyed_member(db_async, org, registry, SETTINGS)
    headers = org_headers(member, org)
    for url in (
        PRODUCTS_URL,
        f"{PRODUCTS_URL}/{product['id']}",
        f"{PRODUCTS_URL}/{product['id']}/units",
        FAVOURITES_URL,
        BARCODE_URL,
        SETTINGS_URL,
    ):
        resp = await async_client.get(url, headers=headers)
        assert resp.status_code == 403, f"{url}: {resp.status_code} {resp.text}"


@pytest.mark.parametrize(
    "url",
    [
        PRODUCTS_URL,
        FAVOURITES_URL,
        BARCODE_URL,
        SETTINGS_URL,
    ],
)
async def test_sell_key_reads(
    url: str,
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: Any,
) -> None:
    _owner, org, _product, registry = await _setup(
        async_client, db_async, monkeypatch, f"Reader {uuid.uuid4().hex[:6]}"
    )
    member = await keyed_member(db_async, org, registry, SELL)
    resp = await async_client.get(url, headers=org_headers(member, org))
    assert resp.status_code == 200, f"{url}: {resp.status_code} {resp.text}"
