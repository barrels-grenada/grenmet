"""Keyed retries: a raced retry answers with the filed record, keys are per cleaner (#3530)."""

from collections.abc import Callable
from typing import Any

import httpx
import pytest

from src.janitorial.work import problems, service

from .test_cleaner_api import WORK, _area_code, _roster
from .test_portal_api import BASE, MANAGER, Accounts
from .test_problems_api import REPORT

pytestmark = pytest.mark.usefixtures("clock")

KEY = "outbox-key-0001"


def _miss_once(module: Any, name: str, monkeypatch: pytest.MonkeyPatch) -> None:
    """The first look for an earlier record finds nothing, as when the first
    request has not committed yet; the insert then loses the unique index."""
    real = getattr(module, name)
    calls = {"n": 0}

    async def lookup(*args: Any, **kwargs: Any) -> Any:
        calls["n"] += 1
        return None if calls["n"] == 1 else await real(*args, **kwargs)

    monkeypatch.setattr(module, name, lookup)


async def test_a_raced_visit_retry_returns_the_filed_visit(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ids = await _roster(api, accounts)
    token = await _area_code(api, 10)
    body = {"qrToken": token, "idempotencyKey": KEY}
    async with api(*WORK, user_id=ids["maria"]) as client:
        first = await client.post(f"{BASE}/me/visits", json=body)
        _miss_once(service, "_replay_visit", monkeypatch)
        raced = await client.post(f"{BASE}/me/visits", json=body)
    assert first.status_code == raced.status_code == 201, raced.text
    assert raced.json()["id"] == first.json()["id"]


async def test_a_raced_visit_retry_after_the_first_is_completed(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ids = await _roster(api, accounts)
    token = await _area_code(api, 10)
    body = {"qrToken": token, "idempotencyKey": KEY}
    async with api(*WORK, user_id=ids["maria"]) as client:
        first = await client.post(f"{BASE}/me/visits", json=body)
        done = await client.post(f"{BASE}/me/visits/{first.json()['id']}/complete")
        _miss_once(service, "_replay_visit", monkeypatch)
        raced = await client.post(f"{BASE}/me/visits", json=body)
        listed = (await client.get(f"{BASE}/me/visits")).json()
    assert done.status_code == 200, done.text
    # No second open visit: the lost unique index answers with the filed one.
    assert raced.status_code == 201, raced.text
    assert raced.json()["id"] == first.json()["id"]
    assert len(listed) == 1


async def test_a_raced_report_retry_returns_the_filed_report(
    api: Callable[..., httpx.AsyncClient],
    accounts: Accounts,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ids = await _roster(api, accounts)
    body = {**REPORT, "idempotencyKey": KEY}
    async with api(*WORK, user_id=ids["maria"]) as client:
        first = await client.post(f"{BASE}/me/problems", json=body)
        _miss_once(problems, "_replay", monkeypatch)
        raced = await client.post(f"{BASE}/me/problems", json=body)
        listed = (await client.get(f"{BASE}/me/problems")).json()
    assert first.status_code == raced.status_code == 201, raced.text
    assert raced.json()["id"] == first.json()["id"]
    assert len(listed) == 1


async def test_two_cleaners_may_use_the_same_key(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    ids = await _roster(api, accounts)
    body = {**REPORT, "idempotencyKey": KEY}
    async with api(*WORK, user_id=ids["maria"]) as client:
        maria = await client.post(f"{BASE}/me/problems", json=body)
    async with api(*WORK, user_id=ids["sam"]) as client:
        sam = await client.post(f"{BASE}/me/problems", json={**body, "areaId": 20})
        sam_list = (await client.get(f"{BASE}/me/problems")).json()
    assert maria.status_code == sam.status_code == 201, sam.text
    assert maria.json()["id"] != sam.json()["id"]
    assert [row["id"] for row in sam_list] == [sam.json()["id"]]


async def test_a_deactivated_cleaners_replay_is_refused(
    api: Callable[..., httpx.AsyncClient], accounts: Accounts
) -> None:
    ids = await _roster(api, accounts)
    token = await _area_code(api, 10)
    visit = {"qrToken": token, "idempotencyKey": KEY}
    report = {**REPORT, "idempotencyKey": KEY}
    async with api(*WORK, user_id=ids["maria"]) as client:
        assert (await client.post(f"{BASE}/me/visits", json=visit)).status_code == 201
        assert (
            await client.post(f"{BASE}/me/problems", json=report)
        ).status_code == 201
    async with api(*MANAGER) as client:
        staff = (await client.get(f"{BASE}/staff")).json()
        row = next(s for s in staff["staff"] if s["userId"] == str(ids["maria"]))
        await client.patch(
            f"{BASE}/staff/{row['id']}",
            json={
                "contractorId": row["contractorId"],
                "role": row["role"],
                "badgeNo": row["badgeNo"],
                "active": False,
                "expectedRevision": row["revision"],
            },
        )
    async with api(*WORK, user_id=ids["maria"]) as client:
        again_visit = await client.post(f"{BASE}/me/visits", json=visit)
        again_report = await client.post(f"{BASE}/me/problems", json=report)
    assert again_visit.status_code == 403
    assert again_report.status_code == 403
