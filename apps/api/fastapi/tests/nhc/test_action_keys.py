"""NHC operator actions each need their own key on top of the grade policy (#3424 B1)."""

from uuid import uuid4

import pytest

from src.baseline import product_access
from tests.nhc.test_nhc_flow import guidance_databases as guidance_databases
from tests.wxproducts.test_action_keys import _headers

BASE = "/api/v1/wxwatch/nhc"


@pytest.fixture(autouse=True)
def grade_access(monkeypatch: pytest.MonkeyPatch) -> None:
    async def allowed(*_args):
        return ["outlook", "cyclone", "marine"]

    monkeypatch.setattr(product_access, "allowed_kinds", allowed)


async def test_a_pull_needs_the_pull_key(async_client, db_async, guidance_databases):
    assert guidance_databases is not None
    body = {"families": ["marine"]}
    for keys in ((), ("nhc.points.sample",), ("wxproducts.products.draft",)):
        headers = await _headers(db_async, *keys)
        refused = await async_client.post(f"{BASE}/pulls", headers=headers, json=body)
        assert refused.status_code == 403, refused.text
    holder = await _headers(db_async, "nhc.pulls.create")
    queued = await async_client.post(f"{BASE}/pulls", headers=holder, json=body)
    assert queued.status_code == 202, queued.text


async def test_sampling_a_point_needs_the_point_key(
    async_client, db_async, guidance_databases
):
    assert guidance_databases is not None
    body = {"edition_id": str(uuid4()), "latitude": 12.1, "longitude": -61.7}
    for keys in ((), ("nhc.pulls.create",)):
        headers = await _headers(db_async, *keys)
        refused = await async_client.post(f"{BASE}/points", headers=headers, json=body)
        assert refused.status_code == 403, refused.text
    holder = await _headers(db_async, "nhc.points.sample")
    passed = await async_client.post(f"{BASE}/points", headers=holder, json=body)
    # The key check is passed; the edition does not exist.
    assert passed.status_code == 404, passed.text


async def test_without_grade_access_the_key_is_not_enough(
    async_client, db_async, guidance_databases, monkeypatch
):
    assert guidance_databases is not None

    async def nothing(*_args):
        return []

    monkeypatch.setattr(product_access, "allowed_kinds", nothing)
    holder = await _headers(db_async, "nhc.pulls.create", "nhc.points.sample")
    refused = await async_client.post(
        f"{BASE}/pulls", headers=holder, json={"families": ["marine"]}
    )
    assert refused.status_code == 403


async def test_without_grade_access_the_point_key_is_not_enough(
    async_client, db_async, guidance_databases, monkeypatch
):
    assert guidance_databases is not None

    async def nothing(*_args):
        return []

    monkeypatch.setattr(product_access, "allowed_kinds", nothing)
    holder = await _headers(db_async, "nhc.points.sample")
    body = {"edition_id": str(uuid4()), "latitude": 12.1, "longitude": -61.7}
    refused = await async_client.post(f"{BASE}/points", headers=holder, json=body)
    assert refused.status_code == 403
