"""Ops picture: the incidents section (#2887 slice 2, ADR-0079 decision 4).

Written before the incidents module publishes anything. The names are the ones
the issue lists (``incidents.incident_opened`` and ``incidents.incident_closed``);
the payload (``IncidentEvent``) and the publisher name are proposed in
``src/incidents/events.py`` and ``src/incidents/register.py``. Until the builder
declares them these tests fail on the missing module or declaration, which is
the intended red.
"""

import uuid
from datetime import datetime, timedelta

import httpx
import pytest
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from src.incidents.events import IncidentEvent  # proposed
from src.incidents.register import PUBLISHER  # proposed
from src.integration_events import IntegrationEvent
from src.opspicture import handlers
from src.opspicture.models import PictureItem
from src.opspicture.register import DOMAIN
from src.utils.datetime import utc_now
from tests.aviationmet.test_warning_routes import _grant
from tests.opspicture.test_picture import URL, _items, _org
from tests.organisations.support import headers_for

pytestmark = pytest.mark.asyncio

OPENED = "incidents.incident_opened"
CLOSED = "incidents.incident_closed"
REOPENED = "incidents.incident_reopened"


def _event(
    name: str,
    organisation_id: str | None,
    incident_id: str,
    occurred_at: datetime | None = None,
    **details,
) -> IntegrationEvent:
    return IntegrationEvent(
        id=uuid.uuid4(),
        name=name,
        version=1,
        publisher=PUBLISHER,
        organisation_id=organisation_id,
        occurred_at=occurred_at or utc_now(),
        data=IncidentEvent(
            incident_id=incident_id,
            title="Runway lights out",
            severity="high",
            **details,
        ),
    )


async def _org_with_incidents_reader(db: AsyncSession):
    """An organisation whose ops picture reader also holds the incidents read key."""
    org, owner, reader, plain = await _org(db, "opspicture", "incidents")
    await _grant(db, org, reader, "incidents-responder")
    return org, owner, reader, plain


async def _incidents(client: httpx.AsyncClient, user, org: str) -> dict:
    response = await client.get(URL, headers=headers_for(user, org))
    assert response.status_code == 200, response.text
    sections = {s["key"]: s for s in response.json()["sections"]}
    return sections["incidents"]


def test_the_manifest_consumes_the_three_incident_events() -> None:
    assert {c.event for c in DOMAIN.consumes if "incident_" in c.event} == {
        OPENED,
        CLOSED,
        REOPENED,
    }


async def test_an_opened_incident_is_in_the_section_and_a_closed_one_leaves(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    org, _, reader, _ = await _org_with_incidents_reader(db_async)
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
    start = utc_now()
    await handlers.on_incident(
        db_async, _event(CLOSED, org, "inc-2", start + timedelta(minutes=5))
    )
    await db_async.commit()
    await handlers.on_incident(db_async, _event(OPENED, org, "inc-2", start))
    await db_async.commit()
    rows = [r for r in await _items(db_async, org) if r.source_id == "inc-2"]
    assert [r.active for r in rows] == [False]


async def test_another_organisations_incident_never_appears(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    mine, _, reader, _ = await _org_with_incidents_reader(db_async)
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


async def test_a_reopened_incident_returns_and_a_later_close_ends_it_again(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    org, _, reader, _ = await _org_with_incidents_reader(db_async)
    t0 = utc_now()
    steps = [
        (OPENED, 0, False),
        (CLOSED, 1, False),
        (REOPENED, 2, True),
        (CLOSED, 3, False),
    ]
    for name, minutes, _ in steps:
        await handlers.on_incident(
            db_async, _event(name, org, "inc-5", t0 + timedelta(minutes=minutes))
        )
        await db_async.commit()
        rows = [r for r in await _items(db_async, org) if r.source_id == "inc-5"]
        await db_async.refresh(rows[0])
        assert rows[0].active is (name != CLOSED)
    assert (await _incidents(async_client, reader, org))["items"] == []


async def test_a_reopening_that_arrives_after_a_newer_close_is_ignored(
    db_async: AsyncSession,
) -> None:
    org, *_ = await _org(db_async, "opspicture", "incidents")
    t0 = utc_now()
    for name, minutes in ((OPENED, 0), (CLOSED, 3), (REOPENED, 2)):
        await handlers.on_incident(
            db_async, _event(name, org, "inc-6", t0 + timedelta(minutes=minutes))
        )
        await db_async.commit()
    [row] = [r for r in await _items(db_async, org) if r.source_id == "inc-6"]
    await db_async.refresh(row)
    assert row.active is False


async def test_a_reopening_alone_shows_the_incident(db_async: AsyncSession) -> None:
    org, *_ = await _org(db_async, "opspicture", "incidents")
    await handlers.on_incident(db_async, _event(REOPENED, org, "inc-7"))
    await db_async.commit()
    [row] = [r for r in await _items(db_async, org) if r.source_id == "inc-7"]
    assert row.active is True


CHECKLIST = "incidents.checklist_updated"


async def test_the_item_carries_location_and_checklist_progress(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    org, _, reader, _ = await _org_with_incidents_reader(db_async)
    t0 = utc_now()
    await handlers.on_incident(
        db_async,
        _event(
            OPENED, org, "inc-d", t0, location="Gate 3", checks_done=0, checks_total=4
        ),
    )
    await handlers.on_checklist(
        db_async,
        _event(
            CHECKLIST,
            org,
            "inc-d",
            t0 + timedelta(minutes=2),
            location="Gate 3",
            checks_done=2,
            checks_total=4,
        ),
    )
    await db_async.commit()
    section = await _incidents(async_client, reader, org)
    [item] = section["items"]
    assert (item["location"], item["checks_done"], item["checks_total"]) == (
        "Gate 3",
        2,
        4,
    )


async def test_a_reader_without_the_incidents_key_gets_no_incident_section(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    org, _, reader, _ = await _org(db_async, "opspicture", "incidents")
    await handlers.on_incident(
        db_async, _event(OPENED, org, "inc-k", location="Gate 3")
    )
    await db_async.commit()
    section = await _incidents(async_client, reader, org)
    assert section == {"key": "incidents", "enabled": False, "items": []}
    await _grant(db_async, org, reader, "incidents-responder")
    [item] = (await _incidents(async_client, reader, org))["items"]
    assert item["location"] == "Gate 3"


async def test_editing_the_location_reaches_the_picture(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    org, _, reader, _ = await _org_with_incidents_reader(db_async)
    t0 = utc_now()
    await handlers.on_incident(
        db_async, _event(OPENED, org, "inc-l", t0, location="Gate 3", checks_total=2)
    )
    await handlers.on_checklist(
        db_async,
        _event(
            CHECKLIST,
            org,
            "inc-l",
            t0 + timedelta(minutes=1),
            checks_done=1,
            checks_total=2,
        ),
    )
    await handlers.on_checklist(
        db_async,
        _event(
            CHECKLIST,
            org,
            "inc-l",
            t0 + timedelta(minutes=2),
            location="Apron",
            checks_done=1,
            checks_total=2,
        ),
    )
    await db_async.commit()
    [item] = (await _incidents(async_client, reader, org))["items"]
    assert item["location"] == "Apron"


async def test_a_checklist_event_updates_an_item_with_no_details_yet(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    org, _, reader, _ = await _org_with_incidents_reader(db_async)
    t0 = utc_now()
    await handlers.on_incident(db_async, _event(OPENED, org, "inc-n", t0))
    await db_async.execute(
        update(PictureItem)
        .where(PictureItem.source_id == "inc-n")
        .values(details_at=None, checks_done=None, checks_total=None)
    )
    await handlers.on_checklist(
        db_async,
        _event(CHECKLIST, org, "inc-n", t0, checks_done=1, checks_total=3),
    )
    await db_async.commit()
    [item] = (await _incidents(async_client, reader, org))["items"]
    assert (item["checks_done"], item["checks_total"]) == (1, 3)


async def test_an_older_checklist_event_never_overwrites_a_newer_one(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    org, _, reader, _ = await _org_with_incidents_reader(db_async)
    t0 = utc_now()
    await handlers.on_incident(
        db_async, _event(OPENED, org, "inc-e", t0, checks_total=3)
    )
    for minutes, done in ((3, 3), (1, 1)):  # the older one arrives last
        await handlers.on_checklist(
            db_async,
            _event(
                CHECKLIST,
                org,
                "inc-e",
                t0 + timedelta(minutes=minutes),
                checks_done=done,
                checks_total=3,
            ),
        )
    await db_async.commit()
    [item] = (await _incidents(async_client, reader, org))["items"]
    assert (item["checks_done"], item["checks_total"]) == (3, 3)


async def test_a_checklist_event_before_the_opening_adds_nothing(
    db_async: AsyncSession,
) -> None:
    org, *_ = await _org(db_async, "opspicture", "incidents")
    await handlers.on_checklist(
        db_async, _event(CHECKLIST, org, "inc-f", checks_done=1, checks_total=2)
    )
    await db_async.commit()
    assert [r for r in await _items(db_async, org) if r.source_id == "inc-f"] == []


async def test_the_manifest_consumes_the_checklist_event() -> None:
    assert CHECKLIST in {c.event for c in DOMAIN.consumes}
