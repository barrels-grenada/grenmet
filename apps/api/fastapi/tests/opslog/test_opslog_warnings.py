"""Ops log: one automatic entry per met warning step (#1887 slice 2)."""

import uuid
from datetime import timedelta

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.aviationmet.events import WarningEvent
from src.integration_events import IntegrationEvent
from src.opslog import outbox_handlers, warning_handlers
from src.opslog.messages import ENTRY_POST_TOPIC
from src.opslog.models import OpsLog, OpsLogEntry, OpsLogEntrySource
from src.opslog.register import DOMAIN
from src.utils.datetime import utc_now
from tests.opslog.test_opslog_outbox import _add_log, _org

pytestmark = pytest.mark.asyncio

assert outbox_handlers.entry_post is not None


def _event(
    name: str, org: str | None, warning_id: str, *, supersedes_id: str | None = None
) -> IntegrationEvent:
    return IntegrationEvent(
        id=uuid.uuid4(),
        name=name,
        version=1,
        publisher="aviationmet",
        organisation_id=org,
        occurred_at=utc_now(),
        data=WarningEvent(
            warning_id=warning_id,
            kind="aerodrome",
            aerodrome="TGPY",
            phenomenon="heavy_rain",
            valid_from=utc_now(),
            valid_to=utc_now() + timedelta(hours=3),
            text="Heavy rain expected",
            supersedes_id=supersedes_id,
        ),
    )


async def _handle(db: AsyncSession, event: IntegrationEvent) -> None:
    await warning_handlers.on_aviationmet_warning(db, event)
    await db.commit()
    await outbox.drain(db, only_topics=[ENTRY_POST_TOPIC])


async def _entries(db: AsyncSession, org: str) -> list[OpsLogEntry]:
    return list(
        (
            await db.scalars(
                select(OpsLogEntry)
                .where(OpsLogEntry.organisation_id == org)
                .order_by(OpsLogEntry.created_at)
            )
        ).all()
    )


async def test_manifest_follows_issued_amended_and_cancelled_of_both_kinds() -> None:
    events = {
        c.event
        for c in DOMAIN.consumes
        if c.handler.endswith(":on_aviationmet_warning")
    }
    assert events == {
        f"aviationmet.{noun}_{step}"
        for noun in ("aerodrome_warning", "wind_shear_warning")
        for step in ("issued", "amended", "cancelled")
    }


async def test_an_issued_warning_writes_one_automatic_entry_even_if_it_arrives_twice(
    db_async: AsyncSession,
) -> None:
    org = await _org(db_async)
    await _add_log(db_async, org)
    event = _event("aviationmet.aerodrome_warning_issued", org, "w-1")
    await _handle(db_async, event)
    await _handle(db_async, event)
    entries = await _entries(db_async, org)
    assert len(entries) == 1
    entry = entries[0]
    assert entry.source == OpsLogEntrySource.AUTOMATIC.value
    assert "Aerodrome warning TGPY issued: heavy rain" in entry.text
    assert "Heavy rain expected" in entry.text
    assert (entry.source_kind, entry.source_id) == ("aviationmet.warning", "w-1")
    assert entry.location == "TGPY"


async def test_each_step_of_a_warning_gets_its_own_entry(
    db_async: AsyncSession,
) -> None:
    org = await _org(db_async)
    await _add_log(db_async, org)
    await _handle(db_async, _event("aviationmet.wind_shear_warning_issued", org, "w-1"))
    await _handle(
        db_async,
        _event(
            "aviationmet.wind_shear_warning_amended", org, "w-2", supersedes_id="w-1"
        ),
    )
    await _handle(
        db_async, _event("aviationmet.wind_shear_warning_cancelled", org, "w-2")
    )
    texts = [e.text for e in await _entries(db_async, org)]
    assert len(texts) == 3
    assert "Wind shear warning TGPY issued" in texts[0]
    assert "amended" in texts[1]
    assert "replaces an earlier warning" in texts[1]
    assert "cancelled" in texts[2]


async def test_organisation_without_a_receiving_log_or_the_entitlement_gets_nothing(
    db_async: AsyncSession,
) -> None:
    quiet = await _org(db_async)
    await _add_log(db_async, quiet, automatic_entries=False)
    unentitled = await _org(db_async, apps=())
    for org in (quiet, unentitled):
        await _handle(
            db_async, _event("aviationmet.aerodrome_warning_issued", org, "w-1")
        )
        assert await _entries(db_async, org) == []
    assert (
        await db_async.scalar(
            select(OpsLog.id).where(OpsLog.organisation_id == unentitled)
        )
        is None
    )


async def test_an_event_for_another_organisation_does_not_leak_into_this_one(
    db_async: AsyncSession,
) -> None:
    mine, other = await _org(db_async), await _org(db_async)
    await _add_log(db_async, mine)
    await _add_log(db_async, other)
    await _handle(
        db_async, _event("aviationmet.aerodrome_warning_issued", other, "w-1")
    )
    assert await _entries(db_async, mine) == []
    assert len(await _entries(db_async, other)) == 1


async def test_unknown_event_and_missing_organisation_are_ignored(
    db_async: AsyncSession,
) -> None:
    org = await _org(db_async)
    await _add_log(db_async, org)
    await _handle(db_async, _event("aviationmet.aerodrome_warning_expired", org, "w-1"))
    await _handle(db_async, _event("aviationmet.aerodrome_warning_issued", None, "w-1"))
    assert await _entries(db_async, org) == []
