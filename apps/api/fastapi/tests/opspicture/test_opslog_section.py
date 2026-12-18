"""Ops picture: the ops log section (#2887 slice 3, ADR-0079 decision 4).

Written before the ops log publishes anything. The issue names the section only
as "the ops log events", so the names here are proposals for the builder to
declare, and they are the ones this file pins:

- event ``opslog.entry_posted`` (integration event, publisher ``opslog``),
  payload ``OpsLogEntryEvent`` in ``src/opslog/events.py``, publisher in
  ``src/opslog/register.py`` (``PUBLISHER``);
- handler ``on_opslog_entry`` in ``src/opspicture/handlers.py``;
- section key ``opslog``.

Until the builder declares them these tests fail on the missing module or
declaration, which is the intended red.
"""

import uuid
from dataclasses import replace
from datetime import timedelta

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.integration_events import IntegrationEvent
from src.opslog.events import OpsLogEntryEvent
from src.opslog.register import PUBLISHER
from src.opspicture import handlers
from src.opspicture.register import DOMAIN
from src.utils.datetime import utc_now
from tests.opspicture.test_picture import URL, _grant, _items, _org
from tests.organisations.support import headers_for

pytestmark = pytest.mark.asyncio

POSTED = "opslog.entry_posted"


def _event(
    organisation_id: str | None,
    entry_id: str,
    *,
    text: str = "Generator tested, fuel at 60 percent",
    private: bool = False,
    name: str = POSTED,
) -> IntegrationEvent:
    return IntegrationEvent(
        id=uuid.uuid4(),
        name=name,
        version=1,
        publisher=PUBLISHER,
        organisation_id=organisation_id,
        occurred_at=utc_now(),
        data=OpsLogEntryEvent(
            entry_id=entry_id,
            log_id="log-1",
            text=text,
            private=private,
        ),
    )


async def _section(client: httpx.AsyncClient, user, org: str) -> dict:
    response = await client.get(URL, headers=headers_for(user, org))
    assert response.status_code == 200, response.text
    sections = {s["key"]: s for s in response.json()["sections"]}
    return sections["opslog"]


def test_the_manifest_consumes_the_entry_event() -> None:
    assert {c.event for c in DOMAIN.consumes if "opslog" in c.event} == {
        POSTED,
        "opslog.entry_updated",
    }


async def test_a_posted_entry_is_in_the_section_and_a_repeat_changes_nothing(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    org, _, reader, _ = await _org(db_async, "opspicture", "opslog")
    await _grant(db_async, org, reader, "opslog-writer")
    event = _event(org, "entry-1")
    for _ in range(2):  # a repeat is harmless
        await handlers.on_opslog_entry(db_async, event)
        await db_async.commit()
    rows = [r for r in await _items(db_async, org) if r.section == "opslog"]
    assert [(r.source_id, r.active) for r in rows] == [("entry-1", True)]

    section = await _section(async_client, reader, org)
    assert section["enabled"] is True
    assert [item["id"] for item in section["items"]] == ["entry-1"]


async def test_the_title_is_the_entry_text_cut_to_the_picture_limit(
    db_async: AsyncSession,
) -> None:
    org, *_ = await _org(db_async, "opspicture", "opslog")
    await handlers.on_opslog_entry(db_async, _event(org, "entry-2", text="x" * 500))
    await db_async.commit()
    (row,) = [r for r in await _items(db_async, org) if r.source_id == "entry-2"]
    assert len(row.title) == 200
    assert row.title.startswith("xxx")


async def test_a_private_entry_never_reaches_the_picture(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    org, _, reader, _ = await _org(db_async, "opspicture", "opslog")
    await _grant(db_async, org, reader, "opslog-writer")
    await handlers.on_opslog_entry(db_async, _event(org, "entry-private", private=True))
    await db_async.commit()
    assert [
        r for r in await _items(db_async, org) if r.source_id == "entry-private"
    ] == []
    section = await _section(async_client, reader, org)
    assert section["items"] == []


async def test_another_organisations_entry_never_appears(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    mine, _, reader, _ = await _org(db_async, "opspicture", "opslog")
    await _grant(db_async, mine, reader, "opslog-writer")
    theirs, *_ = await _org(db_async, "opspicture", "opslog")
    await handlers.on_opslog_entry(db_async, _event(theirs, "entry-other"))
    await db_async.commit()
    section = await _section(async_client, reader, mine)
    assert section["items"] == []


async def test_a_reader_without_the_ops_log_read_key_gets_the_section_off_and_empty(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    org, _, reader, _ = await _org(db_async, "opspicture", "opslog")
    await handlers.on_opslog_entry(db_async, _event(org, "entry-hidden"))
    await db_async.commit()
    # The picture key alone does not show another module's free text.
    section = await _section(async_client, reader, org)
    assert section == {"key": "opslog", "enabled": False, "items": []}
    await _grant(db_async, org, reader, "opslog-writer")
    section = await _section(async_client, reader, org)
    assert section["enabled"] is True
    assert [item["id"] for item in section["items"]] == ["entry-hidden"]


async def test_an_organisation_without_the_ops_log_gets_an_empty_section(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    org, _, reader, _ = await _org(db_async, "opspicture")
    await handlers.on_opslog_entry(db_async, _event(org, "entry-3"))
    await db_async.commit()
    section = await _section(async_client, reader, org)
    assert section == {"key": "opslog", "enabled": False, "items": []}


async def test_an_unknown_ops_log_event_is_ignored(db_async: AsyncSession) -> None:
    org, *_ = await _org(db_async, "opspicture", "opslog")
    await handlers.on_opslog_entry(
        db_async, _event(org, "entry-4", name="opslog.entry_edited")
    )
    await db_async.commit()
    assert [r for r in await _items(db_async, org) if r.source_id == "entry-4"] == []


UPDATED = "opslog.entry_updated"


async def test_an_update_replaces_the_text_and_an_older_one_is_ignored(
    db_async: AsyncSession,
) -> None:
    org, *_ = await _org(db_async, "opspicture", "opslog")
    await handlers.on_opslog_entry(
        db_async, _event(org, "entry-3", text="Call Jane Doe")
    )
    newer = _event(org, "entry-3", text="Call the duty officer", name=UPDATED)
    older = replace(
        _event(org, "entry-3", text="Mid edit", name=UPDATED),
        occurred_at=newer.occurred_at - timedelta(days=1),
    )
    await handlers.on_opslog_entry(db_async, newer)
    await handlers.on_opslog_entry(db_async, older)
    await db_async.commit()
    (row,) = [r for r in await _items(db_async, org) if r.source_id == "entry-3"]
    assert row.title == "Call the duty officer"
    assert row.active is True


async def test_an_update_before_the_post_still_shows_the_new_text(
    db_async: AsyncSession,
) -> None:
    org, *_ = await _org(db_async, "opspicture", "opslog")
    await handlers.on_opslog_entry(
        db_async, _event(org, "entry-4", text="New", name=UPDATED)
    )
    await handlers.on_opslog_entry(db_async, _event(org, "entry-4", text="Old"))
    await db_async.commit()
    (row,) = [r for r in await _items(db_async, org) if r.source_id == "entry-4"]
    assert row.title == "New"


async def test_a_private_update_removes_the_item_and_a_late_post_does_not_bring_it_back(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    org, _, reader, _ = await _org(db_async, "opspicture", "opslog")
    await _grant(db_async, org, reader, "opslog-writer")
    await handlers.on_opslog_entry(db_async, _event(org, "entry-5"))
    await handlers.on_opslog_entry(
        db_async, _event(org, "entry-5", private=True, name=UPDATED)
    )
    await handlers.on_opslog_entry(db_async, _event(org, "entry-5"))
    await db_async.commit()
    section = await _section(async_client, reader, org)
    assert section["items"] == []


async def test_a_private_update_of_an_unseen_entry_adds_nothing_active(
    db_async: AsyncSession,
) -> None:
    org, *_ = await _org(db_async, "opspicture", "opslog")
    await handlers.on_opslog_entry(
        db_async, _event(org, "entry-6", private=True, name=UPDATED)
    )
    await db_async.commit()
    assert [
        r for r in await _items(db_async, org) if r.source_id == "entry-6" and r.active
    ] == []


def test_the_manifest_consumes_the_updated_event() -> None:
    assert UPDATED in {c.event for c in DOMAIN.consumes}
