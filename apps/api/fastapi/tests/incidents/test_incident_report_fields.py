"""Incident report fields (#1878): kind, severity, immediate causes, recurrence."""

import httpx
import pytest
from pydantic import BaseModel, ValidationError
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.incidents.schemas import (
    IncidentCommentCreate,
    IncidentCreate,
    IncidentPartyCreate,
    IncidentPartyUpdate,
    IncidentUpdate,
)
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


@pytest.mark.parametrize(
    ("body", "values"),
    [
        (IncidentCreate, {"title": "Slip", "immediate_causes": "Wet\x00floor"}),
        (IncidentUpdate, {"immediate_causes": "Wet\x00floor"}),
        (
            IncidentPartyCreate,
            {"kind": "involved", "name": "Test Person", "treatment": "First\x00aid"},
        ),
        (IncidentPartyUpdate, {"treated_by": "Test\x00Nurse"}),
        (IncidentCommentCreate, {"text": "Seen\x00by us"}),
    ],
)
async def test_a_text_the_database_cannot_store_is_refused(
    body: type[BaseModel], values: dict[str, str]
) -> None:
    with pytest.raises(ValidationError, match="NUL character"):
        body.model_validate(values)


async def test_the_release_before_this_one_can_still_write(
    db_async: AsyncSession,
) -> None:
    """During a deploy, and after going back, v1.28.1 writes to these tables. It names
    only its own columns (all of them, below); the new ones must take that."""
    team = await people(db_async)
    values = {"org": team.org_id, "who": team.responder.id}
    await db_async.execute(
        text(
            "INSERT INTO incidents.incident (id, organisation_id, reference, "
            "category_id, title, summary, location, occurred_at, exercise, status, "
            "reported_by, weather_station, weather_observed_at, weather_report, "
            "weather_source, opened_at, closed_at, closed_by, created_at, updated_at) "
            "VALUES ('old_incident', :org, 'OLD-1', NULL, 'Slip', NULL, NULL, now(), "
            "false, 'draft', :who, NULL, NULL, NULL, NULL, NULL, NULL, NULL, now(), "
            "now())"
        ),
        values,
    )
    await db_async.execute(
        text(
            "INSERT INTO incidents.party (id, incident_id, organisation_id, kind, name, "
            "affiliation, company, contact_phone, contact_email, injured, injury_notes, "
            "statement, added_by, created_at, updated_at) VALUES ('old_party', "
            "'old_incident', :org, 'involved', 'Test Person', 'staff', NULL, NULL, "
            "NULL, false, NULL, NULL, :who, now(), now())"
        ),
        values,
    )
    await db_async.execute(
        text(
            "INSERT INTO incidents.note (id, incident_id, organisation_id, author_id, "
            "text, private, created_at) VALUES ('old_note', 'old_incident', :org, :who, "
            "'Seen', false, now())"
        ),
        values,
    )
    new = await db_async.execute(
        text(
            "SELECT i.kind, i.severity, i.immediate_causes, i.recurrence, p.treatment, "
            "p.treated_by, n.kind FROM incidents.incident i "
            "JOIN incidents.party p ON p.incident_id = i.id "
            "JOIN incidents.note n ON n.incident_id = i.id WHERE i.id = 'old_incident'"
        )
    )
    assert tuple(new.one()) == (None, None, None, None, None, None, "note")
