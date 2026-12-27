"""Treatment of a person (#1878): health data, private like the injury notes."""

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import registry
from src.audit.models import AuditEntry
from tests.incidents.support import API, people
from tests.organisations.support import headers_for

pytestmark = pytest.mark.asyncio


async def _incident(client: httpx.AsyncClient, headers: dict[str, str]) -> str:
    made = await client.post(
        f"{API}/incidents", headers=headers, json={"title": "Fall"}
    )
    return str(made.json()["id"])


async def test_treatment_is_only_for_holders_of_the_private_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    team = await people(db_async)
    r = headers_for(team.responder, team.org_id)
    manager = headers_for(team.manager, team.org_id)
    base = f"{API}/incidents/{await _incident(async_client, r)}"
    made = await async_client.post(
        f"{base}/parties",
        headers=r,
        json={
            "kind": "involved",
            "name": "Ann Example",
            "injured": True,
            "injury_notes": "Cut hand",
            "treatment": "Dressing applied",
            "treated_by": "First aider on shift",
        },
    )
    assert made.status_code == 201, made.text
    # No private key: not the values, and no sign that there are any.
    assert made.json()["treatment"] is None
    assert made.json()["treated_by"] is None
    seen = (await async_client.get(base, headers=r)).json()["parties"][0]
    assert seen["treatment"] is None
    assert seen["treated_by"] is None
    assert "Dressing" not in (await async_client.get(base, headers=r)).text
    assert "First aider" not in (await async_client.get(base, headers=r)).text

    full = (await async_client.get(base, headers=manager)).json()["parties"][0]
    assert full["treatment"] == "Dressing applied"
    assert full["treated_by"] == "First aider on shift"

    fixed = await async_client.patch(
        f"{base}/parties/{made.json()['id']}",
        headers=manager,
        json={"treatment": "Dressing and ice", "treated_by": None},
    )
    assert fixed.status_code == 200, fixed.text
    assert fixed.json()["treatment"] == "Dressing and ice"
    assert fixed.json()["treated_by"] is None
    # The listing never carries a person at all.
    listing = await async_client.get(f"{API}/incidents", headers=manager)
    assert "Dressing" not in listing.text


async def test_treatment_limits_and_the_history_masks_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    team = await people(db_async)
    r = headers_for(team.responder, team.org_id)
    base = f"{API}/incidents/{await _incident(async_client, r)}"
    for bad in ({"treatment": "x" * 1001}, {"treated_by": "x" * 121}):
        response = await async_client.post(
            f"{base}/parties", headers=r, json={"kind": "involved", "name": "B", **bad}
        )
        assert response.status_code == 422, bad
    ok = await async_client.post(
        f"{base}/parties",
        headers=r,
        json={
            "kind": "involved",
            "name": "B",
            "treatment": "x" * 1000,
            "treated_by": "y" * 120,
        },
    )
    assert ok.status_code == 201, ok.text

    assert {"treatment", "treated_by"} <= registry.sensitive_fields("incident_party")
    created = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.record_type == "incident_party",
                AuditEntry.record_id == ok.json()["id"],
            )
        )
    ).all()
    assert len(created) == 1


async def test_another_organisation_learns_nothing(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    team = await people(db_async)
    other = await people(db_async)
    r = headers_for(team.responder, team.org_id)
    incident_id = await _incident(async_client, r)
    party = (
        await async_client.post(
            f"{API}/incidents/{incident_id}/parties",
            headers=r,
            json={"kind": "involved", "name": "C", "treatment": "Ice"},
        )
    ).json()
    foreign = headers_for(other.manager, other.org_id)
    got = await async_client.get(f"{API}/incidents/{incident_id}", headers=foreign)
    assert got.status_code == 404
    assert "Ice" not in got.text
    patched = await async_client.patch(
        f"{API}/incidents/{incident_id}/parties/{party['id']}",
        headers=foreign,
        json={"treatment": "Gone"},
    )
    assert patched.status_code == 404
