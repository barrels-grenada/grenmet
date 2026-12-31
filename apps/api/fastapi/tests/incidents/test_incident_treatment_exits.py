"""Treatment is health data: it leaves the database only in the detail, only for a
holder of the private key (#1878). Each other way out is checked here."""

import logging

import httpx
import pytest
from sqlalchemy import Text, cast, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.incidents import record_links as incident_links
from src.notifications.models import Notification
from src.organisations.models import Membership
from src.outbox import Outbox
from tests.incidents.support import API, People, people
from tests.organisations.support import headers_for

pytestmark = pytest.mark.asyncio

TREATMENT = "Zebrafish ointment applied"
TREATED_BY = "Quillfeather first aider"
WORDS = ("Zebrafish", "Quillfeather")


async def _made(
    client: httpx.AsyncClient, team: People, **extra: object
) -> tuple[str, str]:
    r = headers_for(team.responder, team.org_id)
    incident = (
        await client.post(
            f"{API}/incidents", headers=r, json={"title": "Fall", "location": "Gate 4"}
        )
    ).json()
    party = await client.post(
        f"{API}/incidents/{incident['id']}/parties",
        headers=r,
        json={
            "kind": "involved",
            "name": "Ann Example",
            "injured": True,
            "treatment": TREATMENT,
            "treated_by": TREATED_BY,
            **extra,
        },
    )
    assert party.status_code == 201, party.text
    return incident["id"], party.json()["id"]


async def test_the_list_and_search_never_carry_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    team = await people(db_async)
    await _made(async_client, team)
    manager = headers_for(team.manager, team.org_id)
    for query in (
        "",
        "q=Zebrafish",
        "q=Quillfeather",
        "q=Fall",
        "status=draft",
        "kind=accident",
        "report_overdue=false",
    ):
        got = await async_client.get(f"{API}/incidents?{query}", headers=manager)
        assert got.status_code == 200, query
        for word in WORDS:
            assert word not in got.text, query
        assert "treatment" not in got.text, query
    searched = await async_client.get(f"{API}/incidents?q=Zebrafish", headers=manager)
    assert searched.json()["data"] == []


async def test_the_same_incident_for_four_readers(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    team = await people(db_async)
    stranger = await people(db_async)
    incident_id, _ = await _made(async_client, team)
    url = f"{API}/incidents/{incident_id}"

    # A plain reader (read key only), a writer, the private-key holder, another org.
    reader = await async_client.get(
        url, headers=headers_for(team.department, team.org_id)
    )
    writer = await async_client.get(
        url, headers=headers_for(team.responder, team.org_id)
    )
    private = await async_client.get(
        url, headers=headers_for(team.manager, team.org_id)
    )
    foreign = await async_client.get(
        url, headers=headers_for(stranger.manager, stranger.org_id)
    )

    for hidden in (reader, writer):
        assert hidden.status_code == 200
        [person] = hidden.json()["parties"]
        assert person["injured"] is True
        assert person["treatment"] is None
        assert person["treated_by"] is None
        for word in WORDS:
            assert word not in hidden.text
    [full] = private.json()["parties"]
    assert full["treatment"] == TREATMENT
    assert full["treated_by"] == TREATED_BY
    assert foreign.status_code == 404
    for word in WORDS:
        assert word not in foreign.text


async def test_audit_marks_it_sensitive(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    team = await people(db_async)
    _, party_id = await _made(async_client, team)
    await async_client.patch(
        f"{API}/incidents/{(await _first_incident(db_async, team))}/parties/{party_id}",
        headers=headers_for(team.manager, team.org_id),
        json={"treatment": "Changed to Zebrafish gel"},
    )
    rows = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.record_type == "incident_party",
                AuditEntry.record_id == party_id,
            )
        )
    ).all()
    changes = [
        c
        for row in rows
        for c in row.changes
        if c["field"] in {"treatment", "treated_by"}
    ]
    assert changes
    assert all(c["sensitive"] is True for c in changes)
    # The trail keeps that it changed, never what it said.
    stored = str([row.changes for row in rows])
    for word in (*WORDS, "Changed to"):
        assert word not in stored
    assert all(c["old"] in (None, "[redacted]") for c in changes)
    assert all(c["new"] in (None, "[redacted]") for c in changes)


async def _first_incident(db: AsyncSession, team: People) -> str:
    from src.incidents.models import Incident

    return str(
        await db.scalar(
            select(Incident.id).where(Incident.organisation_id == team.org_id)
        )
    )


async def test_notices_outbox_and_links_hold_no_person_data(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    team = await people(db_async)
    category = await async_client.post(
        f"{API}/categories",
        headers=headers_for(team.manager, team.org_id),
        json={"name": "Ramp", "manager_user_id": str(team.manager.id)},
    )
    incident_id, _ = await _made(async_client, team)
    r = headers_for(team.responder, team.org_id)
    await async_client.patch(
        f"{API}/incidents/{incident_id}",
        headers=r,
        json={"category_id": category.json()["id"]},
    )
    opened = await async_client.post(f"{API}/incidents/{incident_id}/open", headers=r)
    assert opened.status_code == 200, opened.text
    await async_client.post(
        f"{API}/incidents/{incident_id}/close",
        headers=headers_for(team.owner, team.org_id),
    )

    for word in WORDS:
        notices = await db_async.scalars(
            select(Notification.id).where(
                Notification.entity_id == incident_id,
                (Notification.title + Notification.body).contains(word),
            )
        )
        assert notices.all() == []
        queued = await db_async.scalars(
            select(Outbox.id).where(
                Outbox.organisation_id == team.org_id,
                cast(Outbox.payload, Text).contains(word),
            )
        )
        assert queued.all() == []
    assert await db_async.scalar(
        select(Notification.id).where(Notification.entity_id == incident_id)
    )

    membership = await db_async.scalar(
        select(Membership).where(
            Membership.organisation_id == team.org_id,
            Membership.user_id == team.manager.id,
        )
    )
    assert membership is not None
    links = await incident_links._resolve(
        db_async, team.org_id, membership, [incident_id]
    )
    [link] = links.values()
    assert link.title == f"{opened.json()['reference']} Fall"


async def test_no_log_line_or_error_text_repeats_it(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    team = await people(db_async)
    caplog.set_level(logging.DEBUG)
    incident_id, party_id = await _made(async_client, team)
    r = headers_for(team.responder, team.org_id)
    refused = await async_client.post(
        f"{API}/incidents/{incident_id}/parties",
        headers=r,
        json={
            "kind": "involved",
            "name": "Bob",
            "treatment": "Zebrafish " + "x" * 1001,
            "treated_by": "Quillfeather " + "y" * 121,
        },
    )
    assert refused.status_code == 422
    # The 422 names the field and the rule, never the value that was sent.
    for word in WORDS:
        assert word not in refused.text
    wrong = await async_client.patch(
        f"{API}/incidents/{incident_id}/parties/{party_id}",
        headers=r,
        json={"treatment": "Zebrafish " + "x" * 1001},
    )
    assert wrong.status_code == 422
    assert "Zebrafish" not in wrong.text
    for word in WORDS:
        assert word not in caplog.text
