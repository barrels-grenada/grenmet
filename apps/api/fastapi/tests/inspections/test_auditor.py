"""The two roles of an audit read every inspection, finding and work order and change
nothing."""

import re

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.main import app
from src.organisations.role_bundles import bundle_keys
from src.storage import service as storage
from tests.inspections.support import grant
from tests.inspections.test_inspections import Org
from tests.organisations.support import headers_for
from tests.storage.test_uploads import FakeStore

#: Pinned: a new read key joins a role in use by a decision, not by its name.
ROLES = {
    "inspections-auditor": {
        "inspections.templates.read",
        "inspections.plans.read",
        "inspections.inspections.read",
        "inspections.persons.read",
        "inspections.findings.read",
        "inspections.results.read",
    },
    "workorders-auditor": {
        "workorders.orders.read",
        "workorders.assets.read",
        "workorders.templates.read",
        "workorders.schedules.read",
    },
}
PRODUCTS = ("/api/v1/inspections/org/", "/api/v1/workorders/org/")
PERSON = {"kind": "person_work", "reference": "S-104", "name": "J. Example"}

ROUTES = [
    (method.upper(), path, operation)
    for path, methods in app.openapi()["paths"].items()
    if path.startswith(PRODUCTS)
    for method, operation in methods.items()
]
WRITES = [(method, path) for method, path, _ in ROUTES if method != "GET"]


@pytest.fixture
async def org(async_client: httpx.AsyncClient, db_async: AsyncSession) -> Org:
    made = await Org(async_client, db_async).make()
    for role in ROLES:
        await grant(db_async, made.id, made.plain, role)
    return made


def test_the_roles_hold_read_keys_and_the_writes_of_both_products_are_tried() -> None:
    assert {role: bundle_keys(role) for role in ROLES} == ROLES
    assert all(any(path.startswith(own) for _, path in WRITES) for own in PRODUCTS)


@pytest.mark.parametrize(("method", "path"), WRITES)
async def test_every_write_is_refused(org: Org, method: str, path: str) -> None:
    filled = re.sub(r"{\w+}", "1", path)
    response = await org.client.request(
        method, filled, headers=headers_for(org.plain, org.id), json={}
    )
    assert response.status_code == 403, response.text


@pytest.mark.parametrize(
    ("product", "purpose", "role"),
    [
        ("inspections", "inspection-photo", "inspections-inspector"),
        ("workorders", "workorder-photo", "workorders-officer"),
    ],
)
async def test_only_who_may_attach_a_photo_uploads_one(
    org: Org, monkeypatch: pytest.MonkeyPatch, product: str, purpose: str, role: str
) -> None:
    monkeypatch.setattr(storage, "storage_service", FakeStore())
    body = {
        "app": product,
        "purpose": purpose,
        "content_type": "image/jpeg",
        "size_bytes": 1000,
    }
    uploads = "/api/v1/storage/uploads"
    # The viewer of inspections gets the role that works in the product.
    await grant(org.db, org.id, org.viewer, role)
    worker, auditor = (headers_for(u, org.id) for u in (org.viewer, org.plain))
    refused = await org.client.post(uploads, headers=auditor, json=body)
    assert refused.status_code == 403, refused.text
    made = await org.client.post(uploads, headers=worker, json=body)
    assert made.status_code == 201, made.text
    done = await org.client.post(
        f"{uploads}/{made.json()['id']}/complete", headers=auditor
    )
    assert done.status_code == 403, done.text


async def test_reads_findings_about_a_persons_work_and_their_orders(org: Org) -> None:
    inspection = await org.start(await org.template(), subject=PERSON)
    await org.answer(
        inspection, "surface", result="fail", photo_ids=[await org.photo()], note="Left"
    )
    await org.answer(inspection, "depth", number=1)
    finding = (await org.finish(inspection))["findings"][0]["id"]
    assert (await org.call("GET", "/findings", by=org.viewer))["count"] == 0

    listed = await org.call("GET", "/findings", by=org.plain)
    assert [row["id"] for row in listed["data"]] == [finding]
    await org.call("GET", f"/findings/{finding}", by=org.plain)
    shown = await org.call("GET", f"/inspections/{inspection}", by=org.plain)
    assert shown["subject"] == PERSON

    base = "/api/v1/workorders/org"
    made = await org.client.post(
        f"{base}/orders",
        headers={**headers_for(org.owner, org.id), "Idempotency-Key": "mop"},
        json={"title": "Mop", "description": "Again", "place": "Hall"},
    )
    assert made.status_code == 201, made.text
    order = f"{base}/orders/{made.json()['id']}"
    for path in (f"{base}/orders", order, f"{base}/assets", f"{base}/templates"):
        read = await org.client.get(path, headers=headers_for(org.plain, org.id))
        assert read.status_code == 200, (path, read.text)
