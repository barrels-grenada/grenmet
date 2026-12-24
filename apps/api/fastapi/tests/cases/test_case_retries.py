"""A repeated request makes no second record; a stale one is refused."""

import asyncio
import uuid

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from tests.cases.test_cases_investigation import API, _case, _world

pytestmark = pytest.mark.asyncio


def _keyed(headers: dict[str, str], key: str) -> dict[str, str]:
    return {**headers, "Idempotency-Key": key}


async def test_a_repeated_report_makes_one_case(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    mine = _keyed(world.h(world.officer), str(uuid.uuid4()))
    body = {"title": "Fuel spill at stand 4"}

    async def report(headers: dict[str, str], **over: str) -> httpx.Response:
        return await async_client.post(
            f"{API}/cases", headers=headers, json={**body, **over}
        )

    both = await asyncio.gather(report(mine), report(mine))
    assert [r.status_code for r in both] == [201, 201]
    assert both[0].json()["id"] == both[1].json()["id"]
    again = await report(mine)
    assert again.headers["Idempotency-Replayed"] == "true"
    assert again.json() == both[0].json()
    assert (await report(mine, title="Something else")).status_code == 409
    # The key of one person never answers another.
    theirs = _keyed(world.h(world.manager), mine["Idempotency-Key"])
    assert (await report(theirs)).status_code == 409
    listed = await async_client.get(f"{API}/cases", headers=world.h(world.officer))
    assert listed.json()["count"] == 1
    assert (await report(world.h(world.officer))).status_code == 201


async def test_a_refused_report_leaves_its_key_free(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    headers = _keyed(world.h(world.officer), "k-1")
    path = f"{API}/cases/{await _case(async_client, world)}/actions"
    body = {"title": "Repair", "due_date": "2030-05-01"}
    stranger = await async_client.post(
        path, headers=headers, json={**body, "owner_user_id": str(uuid.uuid4())}
    )
    assert stranger.status_code == 422
    body["owner_user_id"] = str(world.officer.id)
    made = [await async_client.post(path, headers=headers, json=body) for _ in range(2)]
    assert [r.status_code for r in made] == [201, 201]
    assert made[0].json()["id"] == made[1].json()["id"]


async def test_repeated_ratings(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    case = f"{API}/cases/{await _case(async_client, world)}"
    headers = world.h(world.officer)

    async def rate(key: str | None, square: str, latest: str | None) -> httpx.Response:
        return await async_client.post(
            f"{case}/risk-assessments",
            headers=_keyed(headers, key) if key else headers,
            json={
                "kind": "residual",
                "likelihood": int(square[0]),
                "severity": square[1],
                "expected_latest_id": latest,
            },
        )

    first = await rate("first", "1E", None)
    assert first.status_code == 201, first.text
    second = await rate("second", "5A", first.json()["id"])
    assert second.json()["band"] == "intolerable"
    replay = await rate("first", "1E", None)
    assert replay.json()["id"] == first.json()["id"]
    assert (await rate(None, "1E", None)).status_code == 409
    detail = (await async_client.get(case, headers=headers)).json()
    assert detail["current_risk"] == {"band": "intolerable", "index": "5A"}
    assert len(detail["risk_assessments"]) == 2


async def test_of_two_ratings_at_once_one_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    path = f"{API}/cases/{await _case(async_client, world)}/risk-assessments"

    async def rate(severity: str) -> httpx.Response:
        return await async_client.post(
            path,
            headers=world.h(world.officer),
            json={
                "kind": "initial",
                "likelihood": 3,
                "severity": severity,
                "expected_latest_id": None,
            },
        )

    answers = await asyncio.gather(rate("A"), rate("E"))
    assert sorted(r.status_code for r in answers) == [201, 409]


async def test_a_rating_on_a_grid_with_other_words_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    path = f"{API}/cases/{await _case(async_client, world)}/risk-assessments"
    owner = world.h(world.owner)
    headers = world.h(world.officer)
    grid = (await async_client.get(f"{API}/risk-grid", headers=owner)).json()
    assert grid["updated_at"] is None
    rating = {
        "kind": "initial",
        "likelihood": 3,
        "severity": "C",
        "expected_band": "tolerable",
        "expected_grid_updated_at": None,
    }
    grid["severities"][2]["label"] = "Serious"
    body = {k: grid[k] for k in ("likelihoods", "severities", "cells")}
    changed = await async_client.put(f"{API}/risk-grid", headers=owner, json=body)
    assert changed.status_code == 200, changed.text
    stale = await async_client.post(path, headers=headers, json=rating)
    assert stale.status_code == 409
    rating["expected_grid_updated_at"] = changed.json()["updated_at"]
    made = await async_client.post(path, headers=headers, json=rating)
    assert made.status_code == 201, made.text
    assert made.json()["severity_label"] == "Serious"


async def test_closing_names_the_latest_assessment(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    case = f"{API}/cases/{await _case(async_client, world)}"

    async def rate(square: str) -> str:
        made = await async_client.post(
            f"{case}/risk-assessments",
            headers=world.h(world.officer),
            json={
                "kind": "residual",
                "likelihood": int(square[0]),
                "severity": square[1],
            },
        )
        assert made.status_code == 201, made.text
        assert made.json()["band"] == "acceptable"
        return str(made.json()["id"])

    async def close(**seen: str | None) -> httpx.Response:
        return await async_client.post(
            f"{case}/status",
            headers=world.h(world.manager),
            json={"status": "closed", "reason": "Repaired", **seen},
        )

    shown = await rate("1E")
    newest = await rate("1D")
    for seen in (shown, None):
        refused = await close(expected_latest_id=seen)
        assert refused.status_code == 409, refused.text
        assert "Read it again" in refused.json()["detail"]
    closed = await close(expected_latest_id=newest)
    assert closed.status_code == 200, closed.text
    assert closed.json()["status"] == "closed"
