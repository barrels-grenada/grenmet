"""Incident report fields (#1878): kind, severity, immediate causes, recurrence."""

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from tests.incidents.support import API, people
from tests.organisations.support import headers_for

pytestmark = pytest.mark.asyncio


async def test_the_report_fields_are_optional_and_set_on_create(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    team = await people(db_async)
    r = headers_for(team.responder, team.org_id)
    plain = await async_client.post(f"{API}/incidents", headers=r, json={"title": "A"})
    assert plain.status_code == 201, plain.text
    for field in ("kind", "severity", "immediate_causes", "recurrence"):
        assert plain.json()[field] is None

    full = await async_client.post(
        f"{API}/incidents",
        headers=r,
        json={
            "title": "Tug hit a bridge",
            "kind": "accident",
            "severity": "moderate",
            "immediate_causes": "Wet apron, driver late braking",
            "recurrence": "possible",
        },
    )
    assert full.status_code == 201, full.text
    body = full.json()
    assert (body["kind"], body["severity"], body["recurrence"]) == (
        "accident",
        "moderate",
        "possible",
    )
    assert body["immediate_causes"] == "Wet apron, driver late braking"


async def test_the_values_are_checked(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    team = await people(db_async)
    r = headers_for(team.responder, team.org_id)
    for bad in (
        {"kind": "disaster"},
        {"severity": "huge"},
        {"recurrence": "daily"},
        {"immediate_causes": "x" * 5001},
    ):
        response = await async_client.post(
            f"{API}/incidents", headers=r, json={"title": "A", **bad}
        )
        assert response.status_code == 422, bad
    edge = await async_client.post(
        f"{API}/incidents",
        headers=r,
        json={"title": "A", "immediate_causes": "x" * 5000},
    )
    assert edge.status_code == 201


async def test_change_clear_lock_and_history(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    team = await people(db_async)
    r = headers_for(team.responder, team.org_id)
    made = (
        await async_client.post(
            f"{API}/incidents", headers=r, json={"title": "A", "severity": "minor"}
        )
    ).json()
    base = f"{API}/incidents/{made['id']}"
    changed = await async_client.patch(
        base, headers=r, json={"severity": "severe", "kind": "incident"}
    )
    assert changed.status_code == 200, changed.text
    assert (changed.json()["severity"], changed.json()["kind"]) == (
        "severe",
        "incident",
    )
    # Only the fields sent change; null clears.
    cleared = await async_client.patch(base, headers=r, json={"kind": None})
    assert cleared.json()["kind"] is None
    assert cleared.json()["severity"] == "severe"

    changes = [
        change
        for row in await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.record_type == "incident",
                AuditEntry.record_id == made["id"],
                AuditEntry.action == "update",
            )
        )
        for change in row.changes
        if change["field"] == "severity"
    ]
    assert [(c["old"], c["new"]) for c in changes] == [("minor", "severe")]

    o = headers_for(team.owner, team.org_id)
    await async_client.post(f"{base}/open", headers=o)
    await async_client.post(f"{base}/close", headers=o)
    locked = await async_client.patch(base, headers=r, json={"severity": "fatal"})
    assert locked.status_code == 409


async def test_the_list_filters_by_kind_and_severity_inside_the_organisation(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    team = await people(db_async)
    other = await people(db_async)
    r = headers_for(team.responder, team.org_id)
    ids = {}
    for title, extra in (
        ("near", {"kind": "near_miss", "severity": "no_harm"}),
        ("hurt", {"kind": "accident", "severity": "severe"}),
        ("blank", {}),
    ):
        ids[title] = (
            await async_client.post(
                f"{API}/incidents", headers=r, json={"title": title, **extra}
            )
        ).json()["id"]
    await async_client.post(
        f"{API}/incidents",
        headers=headers_for(other.responder, other.org_id),
        json={"title": "elsewhere", "kind": "accident", "severity": "severe"},
    )

    async def listed(query: str) -> list[str]:
        response = await async_client.get(f"{API}/incidents?{query}", headers=r)
        assert response.status_code == 200, response.text
        return [row["id"] for row in response.json()["data"]]

    assert await listed("kind=accident") == [ids["hurt"]]
    assert await listed("severity=no_harm") == [ids["near"]]
    assert await listed("kind=accident&severity=severe") == [ids["hurt"]]
    assert await listed("kind=accident&severity=minor") == []
    assert (
        await async_client.get(f"{API}/incidents?kind=nope", headers=r)
    ).status_code == 422
