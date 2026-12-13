"""Ops picture: the incidents section (#2887 slice 2, ADR-0079 decision 4).

Written before the incidents module publishes anything. The names are the ones
the issue lists (``incidents.incident_opened`` and ``incidents.incident_closed``);
the payload (``IncidentEvent``) and the publisher name are proposed in
``src/incidents/events.py`` and ``src/incidents/register.py``. Until the builder
declares them these tests fail on the missing module or declaration, which is
the intended red.
"""

import uuid

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.incidents.events import IncidentEvent  # proposed
from src.incidents.register import PUBLISHER  # proposed
from src.integration_events import IntegrationEvent
from src.opspicture import handlers
from src.opspicture.register import DOMAIN
from src.utils.datetime import utc_now
from tests.opspicture.test_picture import URL, _items, _org
from tests.organisations.support import headers_for

pytestmark = pytest.mark.asyncio

OPENED = "incidents.incident_opened"
CLOSED = "incidents.incident_closed"


def _event(
    name: str, organisation_id: str | None, incident_id: str
) -> IntegrationEvent:
    return IntegrationEvent(
        id=uuid.uuid4(),
        name=name,
        version=1,
        publisher=PUBLISHER,
        organisation_id=organisation_id,
        occurred_at=utc_now(),
        data=IncidentEvent(
            incident_id=incident_id, title="Runway lights out", severity="high"
        ),
    )


async def _incidents(client: httpx.AsyncClient, user, org: str) -> dict:
    response = await client.get(URL, headers=headers_for(user, org))
    assert response.status_code == 200, response.text
    sections = {s["key"]: s for s in response.json()["sections"]}
    return sections["incidents"]


def test_the_manifest_consumes_the_two_incident_events() -> None:
    assert {c.event for c in DOMAIN.consumes if "incident" in c.event} == {
        OPENED,
        CLOSED,
    }


async def test_an_opened_incident_is_in_the_section_and_a_closed_one_leaves(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    org, _, reader, _ = await _org(db_async, "opspicture", "incidents")
    opened = _event(OPENED, org, "inc-1")
    for _ in range(2):  # a repeat changes nothing
        await handlers.on_incident(db_async, opened)
        await db_async.commit()
    rows = [r for r in await _items(db_async, org) if r.section == "incidents"]
    assert [(r.source_id, r.active) for r in rows] == [("inc-1", True)]

    await handlers.on_incident(db_async, _event(CLOSED, org, "inc-1"))
    await db_async.commit()
    section = await _incidents(async_client, reader, org)
    assert section["enabled"] is True
    assert section["items"] == []


async def test_a_close_that_arrives_before_its_open_keeps_the_incident_closed(
    db_async: AsyncSession,
) -> None:
    org, *_ = await _org(db_async, "opspicture", "incidents")
    await handlers.on_incident(db_async, _event(CLOSED, org, "inc-2"))
    await db_async.commit()
    await handlers.on_incident(db_async, _event(OPENED, org, "inc-2"))
    await db_async.commit()
    rows = [r for r in await _items(db_async, org) if r.source_id == "inc-2"]
    assert [r.active for r in rows] == [False]


async def test_another_organisations_incident_never_appears(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    mine, _, reader, _ = await _org(db_async, "opspicture", "incidents")
    theirs, *_ = await _org(db_async, "opspicture", "incidents")
    await handlers.on_incident(db_async, _event(OPENED, theirs, "inc-other"))
    await db_async.commit()
    section = await _incidents(async_client, reader, mine)
    assert section["items"] == []


async def test_an_organisation_without_incidents_gets_an_empty_section(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    org, _, reader, _ = await _org(db_async, "opspicture")
    await handlers.on_incident(db_async, _event(OPENED, org, "inc-3"))
    await db_async.commit()
    section = await _incidents(async_client, reader, org)
    assert section == {"key": "incidents", "enabled": False, "items": []}


async def test_an_unknown_incident_event_is_ignored(db_async: AsyncSession) -> None:
    org, *_ = await _org(db_async, "opspicture", "incidents")
    await handlers.on_incident(
        db_async, _event("incidents.incident_updated", org, "inc-4")
    )
    await db_async.commit()
    assert [r for r in await _items(db_async, org) if r.source_id == "inc-4"] == []
