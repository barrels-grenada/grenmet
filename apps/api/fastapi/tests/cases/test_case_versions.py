"""Versions on changes and decisions in the safety programme."""

import asyncio
from datetime import datetime, timedelta

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.cases import service
from tests.cases.test_cases_investigation import (
    API,
    _case,
    _fill,
    _to_investigating,
    _world,
)

pytestmark = pytest.mark.asyncio


async def _stale(
    client: httpx.AsyncClient,
    headers: dict[str, str],
    method: str,
    path: str,
    current: str,
    **fields: object,
) -> None:
    response = await client.request(
        method,
        path,
        headers=headers,
        json={"expected_updated_at": "2000-01-01T00:00:00Z", **fields},
    )
    assert response.status_code == 409, response.text
    assert response.json()["updated_at"] == current


async def test_two_writers_with_one_version_and_a_frozen_clock(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = await _world(db_async)
    path = f"{API}/cases/{await _case(async_client, world)}"
    headers = world.h(world.officer)
    before = (await async_client.get(path, headers=headers)).json()
    stamp = datetime.fromisoformat(before["updated_at"])
    monkeypatch.setattr(service, "utc_now", lambda: service.naive_utc(stamp))

    async def edit(title: str) -> httpx.Response:
        return await async_client.patch(
            path,
            headers=headers,
            json={"title": title, "expected_updated_at": before["updated_at"]},
        )

    responses = await asyncio.gather(edit("First edit"), edit("Second edit"))
    winner, loser = sorted(responses, key=lambda r: r.status_code)
    assert (winner.status_code, loser.status_code) == (200, 409)
    current = winner.json()["updated_at"]
    assert datetime.fromisoformat(current) == stamp + timedelta(microseconds=1)
    assert loser.json()["updated_at"] == current
    assert (await async_client.get(path, headers=headers)).json() == winner.json()
    legacy = await async_client.patch(
        path, headers=headers, json={"title": "Legacy edit"}
    )
    assert legacy.status_code == 200
    assert legacy.json()["updated_at"] != current


async def test_stale_issue_action_and_risk_decisions_write_nothing(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    path = f"{API}/cases/{await _case(async_client, world)}"
    headers = world.h(world.officer)
    manager = world.h(world.manager)
    action = (
        await async_client.post(
            f"{path}/actions",
            headers=headers,
            json={
                "title": "Repair",
                "owner_user_id": str(world.officer.id),
                "due_date": "2030-05-01",
            },
        )
    ).json()
    risk = (
        await async_client.post(
            f"{path}/risk-assessments",
            headers=headers,
            json={"kind": "residual", "severity": "C", "likelihood": 3},
        )
    ).json()
    before = (await async_client.get(path, headers=headers)).json()
    await _stale(
        async_client, headers, "PATCH", path, before["updated_at"], title="Changed"
    )
    await _stale(
        async_client,
        headers,
        "POST",
        f"{path}/status",
        before["updated_at"],
        status="assessing",
    )
    item = f"{path}/actions/{action['id']}"
    await _stale(
        async_client, headers, "PATCH", item, action["updated_at"], title="Changed"
    )
    await _stale(
        async_client,
        headers,
        "POST",
        f"{item}/status",
        action["updated_at"],
        status="done",
    )
    accept = f"{path}/risk-assessments/{risk['id']}/acceptance"
    await _stale(
        async_client, manager, "POST", accept, risk["updated_at"], note="Checked"
    )
    assert (await async_client.get(path, headers=headers)).json() == before
    accepted = await async_client.post(
        accept,
        headers=manager,
        json={"note": "Checked", "expected_updated_at": risk["updated_at"]},
    )
    assert accepted.status_code == 200
    assert accepted.json()["updated_at"] != risk["updated_at"]
    # The row moved on, then a new assessment superseded it.
    newer = await async_client.post(
        f"{path}/risk-assessments",
        headers=headers,
        json={"kind": "residual", "severity": "E", "likelihood": 1},
    )
    assert newer.status_code == 201
    replay = await async_client.post(
        accept,
        headers=manager,
        json={"note": "Again", "expected_updated_at": risk["updated_at"]},
    )
    assert replay.status_code == 409
    assert replay.json()["updated_at"] == accepted.json()["updated_at"]


async def test_investigation_versions_include_factor_only_edits_and_review(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    case_id = await _case(async_client, world)
    await _to_investigating(async_client, world, case_id)
    path = f"{API}/cases/{case_id}/investigation"
    headers = world.h(world.officer)
    manager = world.h(world.manager)
    absent = await async_client.patch(
        path,
        headers=headers,
        json={"expected_updated_at": "2000-01-01T00:00:00Z", "root_cause": "Changed"},
    )
    assert absent.status_code == 409
    assert absent.json()["updated_at"] is None
    assert (await async_client.get(path, headers=headers)).status_code == 404
    empty = await async_client.patch(
        path, headers=headers, json={"expected_updated_at": None}
    )
    await _stale(
        async_client,
        manager,
        "POST",
        f"{path}/waiver",
        empty.json()["updated_at"],
        reason="Known issue",
    )
    assert (await async_client.get(path, headers=headers)).json() == empty.json()
    await _fill(async_client, world, world.officer, case_id)
    draft = (await async_client.get(path, headers=headers)).json()
    edit = await async_client.patch(
        path,
        headers=headers,
        json={
            "expected_updated_at": draft["updated_at"],
            "contributing_factor_ids": [],
        },
    )
    assert edit.status_code == 200
    version = edit.json()["updated_at"]
    assert version != draft["updated_at"]
    await _stale(async_client, headers, "PATCH", path, version, root_cause="Changed")
    await _stale(async_client, headers, "POST", f"{path}/submit", version)
    assert (await async_client.get(path, headers=headers)).json() == edit.json()
    submitted = await async_client.post(
        f"{path}/submit", headers=headers, json={"expected_updated_at": version}
    )
    assert submitted.status_code == 200
    current = submitted.json()["updated_at"]
    assert current != version
    await _stale(
        async_client, manager, "POST", f"{path}/return", current, reason="More detail"
    )
    await _stale(async_client, manager, "POST", f"{path}/approve", current)
    assert (await async_client.get(path, headers=headers)).json() == submitted.json()


async def test_stale_grid_and_factor_cannot_replace_settings(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    headers = world.h(world.manager)
    path = f"{API}/risk-grid"
    default = (await async_client.get(path, headers=headers)).json()
    assert default["updated_at"] is None
    body = {k: default[k] for k in ("cells", "likelihoods", "severities")}
    body["expected_updated_at"] = None
    saved = await async_client.put(path, headers=headers, json=body)
    assert saved.status_code == 200
    body["cells"]["5A"] = "acceptable"
    stale = await async_client.put(path, headers=headers, json=body)
    assert stale.status_code == 409
    assert stale.json()["updated_at"] == saved.json()["updated_at"]
    body.pop("expected_updated_at")
    await _stale(async_client, headers, "PUT", path, saved.json()["updated_at"], **body)
    assert (await async_client.get(path, headers=headers)).json() == saved.json()
    factors = f"{API}/contributing-factors"
    factor = (
        await async_client.post(
            factors,
            headers=headers,
            json={"category": "training", "name": "Missing briefing"},
        )
    ).json()
    await _stale(
        async_client,
        headers,
        "PATCH",
        f"{factors}/{factor['id']}",
        factor["updated_at"],
        is_active=False,
    )
    assert factor in (await async_client.get(factors, headers=headers)).json()


async def test_a_correction_of_the_case_stops_every_decision_about_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """The row that is decided did not change, but what the case says did."""
    world = await _world(db_async)
    case_id = await _case(async_client, world)
    await _to_investigating(async_client, world, case_id)
    path = f"{API}/cases/{case_id}"
    officer, manager = world.h(world.officer), world.h(world.manager)

    async def made(url: str, **body: object) -> dict[str, str]:
        response = await async_client.post(url, headers=officer, json=body)
        assert response.status_code in (200, 201), response.text
        return response.json()

    risk = {"kind": "residual", "severity": "C", "likelihood": 3}
    rated = await made(f"{path}/risk-assessments", **risk)
    action = await made(
        f"{path}/actions",
        title="Repair",
        owner_user_id=str(world.officer.id),
        due_date="2030-05-01",
    )

    async def refused(headers: dict[str, str], url: str, **body: object) -> None:
        read = (await async_client.get(path, headers=officer)).json()
        corrected = await async_client.patch(
            path,
            headers=officer,
            json={
                "title": f"Corrected after {read['updated_at']}",
                "expected_updated_at": read["updated_at"],
            },
        )
        assert corrected.status_code == 200, corrected.text
        before = (await async_client.get(path, headers=officer)).json()
        response = await async_client.post(
            url,
            headers=headers,
            json=body | {"expected_case_updated_at": read["updated_at"]},
        )
        assert response.status_code == 409, (url, response.text)
        assert response.json()["updated_at"] == before["updated_at"]
        assert (await async_client.get(path, headers=officer)).json() == before

    await refused(officer, f"{path}/risk-assessments", **risk)
    await refused(
        manager, f"{path}/risk-assessments/{rated['id']}/acceptance", note="Seen"
    )
    await refused(officer, f"{path}/actions/{action['id']}/status", status="done")
    work = f"{path}/investigation"
    await refused(manager, f"{work}/waiver", reason="Known issue")
    await _fill(async_client, world, world.officer, case_id)
    await refused(officer, f"{work}/submit")
    await made(f"{work}/submit")
    await refused(manager, f"{work}/approve")
    await refused(manager, f"{work}/return", reason="More detail")

    # With the case as it is now, the same decision goes through.
    now = (await async_client.get(path, headers=officer)).json()["updated_at"]
    approved = await async_client.post(
        f"{work}/approve", headers=manager, json={"expected_case_updated_at": now}
    )
    assert approved.status_code == 200, approved.text
