"""Ops picture: catch-up replay and 48-hour pruning (#2887 slice 4).

Catch-up works from the stored events, the platform outbox rows of the picture's
consumer topics (a delivered row's payload is cleared, so only pending and dead
rows can be replayed). It is safe to run repeatedly: a row it already re-armed is
pending, the receipt and the handlers' upserts make a repeat change nothing.
"""

import uuid
from datetime import datetime, timedelta

import pytest
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src import integration_events, outbox
from src.aviationmet.register import EVENT_NAMES, PUBLISHER
from src.opspicture import maintenance
from src.opspicture.models import PictureItem
from src.utils.datetime import utc_now
from tests.opspicture.test_picture import _event, _items, _org

pytestmark = pytest.mark.asyncio

ISSUE = EVENT_NAMES[("aerodrome", "issue")]
TOPIC = f"event:opspicture:{ISSUE}"


async def _publish(db: AsyncSession, org: str, warning: str) -> outbox.Outbox:
    integration_events.install()
    await integration_events.publish(
        db,
        publisher=PUBLISHER,
        event=ISSUE,
        data=_event(ISSUE, org, warning).data,
        key=f"{warning}:issue",
        organisation_id=org,
    )
    await db.commit()
    return await _row(db, org, warning)


async def _row(db: AsyncSession, org: str, warning: str) -> outbox.Outbox:
    rows = await db.scalars(
        select(outbox.Outbox)
        .where(outbox.Outbox.topic == TOPIC, outbox.Outbox.organisation_id == org)
        .execution_options(populate_existing=True)
    )
    return next(r for r in rows if warning in r.payload.get("data", {}).values())


async def _set(db: AsyncSession, row: outbox.Outbox, **values: object) -> None:
    await db.execute(
        update(outbox.Outbox).where(outbox.Outbox.id == row.id).values(**values)
    )
    await db.commit()


async def _drain(db: AsyncSession) -> int:
    return await outbox.drain(db, only_topics={TOPIC})


# --- Catch-up ---------------------------------------------------------------------


async def test_a_dead_event_is_replayed_into_the_picture(
    db_async: AsyncSession,
) -> None:
    org = (await _org(db_async, "opspicture", "aviationmet"))[0]
    row = await _publish(db_async, org, "w-dead")
    await _set(db_async, row, status="dead", attempts=5)
    assert await _items(db_async, org) == []

    result = await maintenance.catch_up(db_async, organisation_id=org)
    await db_async.commit()
    assert result.rearmed == 1
    assert await _drain(db_async) == 1
    assert [r.source_id for r in await _items(db_async, org)] == ["w-dead"]


async def test_catch_up_is_safe_to_run_again(db_async: AsyncSession) -> None:
    org = (await _org(db_async, "opspicture", "aviationmet"))[0]
    row = await _publish(db_async, org, "w-twice")
    await _set(db_async, row, status="dead", attempts=5)
    first = await maintenance.catch_up(db_async, organisation_id=org)
    await db_async.commit()
    await _drain(db_async)
    second = await maintenance.catch_up(db_async, organisation_id=org)
    await db_async.commit()
    assert (first.rearmed, second.rearmed, second.advanced) == (1, 0, 0)
    assert await _drain(db_async) == 0
    assert len(await _items(db_async, org)) == 1
    await db_async.refresh(row)
    assert (row.status, row.rearms) == ("done", 1)


async def test_a_pending_event_delayed_over_an_hour_is_brought_forward(
    db_async: AsyncSession,
) -> None:
    org = (await _org(db_async, "opspicture", "aviationmet"))[0]
    row = await _publish(db_async, org, "w-wait")
    await _set(db_async, row, next_attempt_at=utc_now() + timedelta(hours=2))
    assert await _drain(db_async) == 0
    result = await maintenance.catch_up(db_async, organisation_id=org)
    await db_async.commit()
    assert (result.rearmed, result.advanced) == (0, 1)
    assert await _drain(db_async) == 1
    assert [r.source_id for r in await _items(db_async, org)] == ["w-wait"]


async def test_a_row_that_used_its_rearms_stays_dead_and_does_not_stop_the_run(
    db_async: AsyncSession,
) -> None:
    org = (await _org(db_async, "opspicture", "aviationmet"))[0]
    spent = await _publish(db_async, org, "w-spent")
    fresh = await _publish(db_async, org, "w-fresh")
    await _set(db_async, spent, status="dead", rearms=outbox.MAX_REARMS)
    await _set(db_async, fresh, status="dead")
    result = await maintenance.catch_up(db_async, organisation_id=org)
    await db_async.commit()
    assert (result.rearmed, result.refused) == (1, 1)
    assert (await _row(db_async, org, "w-spent")).status == "dead"


async def test_catch_up_leaves_other_rows_alone(db_async: AsyncSession) -> None:
    org = (await _org(db_async, "opspicture", "aviationmet"))[0]
    other = (await _org(db_async, "opspicture", "aviationmet"))[0]
    old = await _publish(db_async, org, "w-old")
    erased = await _publish(db_async, org, "w-erased")
    theirs = await _publish(db_async, other, "w-theirs")
    await _set(
        db_async,
        old,
        status="dead",
        created_at=utc_now() - maintenance.WINDOW - timedelta(minutes=1),
    )
    await _set(db_async, erased, status="dead", payload={})
    await _set(db_async, theirs, status="dead")
    unrelated = outbox.Outbox(
        topic="email.send",
        payload={"x": 1},
        dedupe_key=str(uuid.uuid4()),
        status="dead",
    )
    db_async.add(unrelated)
    await db_async.commit()

    result = await maintenance.catch_up(db_async, organisation_id=org)
    await db_async.commit()
    assert result.rearmed == 0
    for row in (old, erased, theirs, unrelated):
        await db_async.refresh(row)
        assert row.status == "dead"


async def test_catch_up_can_rebuild_one_section(db_async: AsyncSession) -> None:
    org = (await _org(db_async, "opspicture", "aviationmet", "opslog"))[0]
    warning = await _publish(db_async, org, "w-section")
    log = outbox.Outbox(
        organisation_id=org,
        topic="event:opspicture:opslog.entry_posted",
        payload={"x": 1},
        dedupe_key=str(uuid.uuid4()),
        status="dead",
    )
    db_async.add(log)
    await _set(db_async, warning, status="dead")
    await db_async.refresh(log)
    result = await maintenance.catch_up(db_async, section="opslog")
    await db_async.commit()
    assert result.rearmed == 1
    await db_async.refresh(log)
    assert log.status == "pending"
    assert (await _row(db_async, org, "w-section")).status == "dead"


async def test_an_unknown_section_is_refused(db_async: AsyncSession) -> None:
    with pytest.raises(ValueError, match="section"):
        await maintenance.catch_up(db_async, section="nope")


# --- Pruning ----------------------------------------------------------------------


def _item(
    org: str,
    section: str,
    source: str,
    *,
    active: bool,
    updated_hours: float,
    occurred_hours: float | None = None,
    valid_hours: float | None = None,
) -> PictureItem:
    now: datetime = utc_now()
    return PictureItem(
        organisation_id=org,
        section=section,
        source_id=source,
        title=source,
        severity="info",
        occurred_at=now - timedelta(hours=occurred_hours or updated_hours),
        valid_until=None if valid_hours is None else now - timedelta(hours=valid_hours),
        active=active,
        updated_at=now - timedelta(hours=updated_hours),
    )


async def _survivors(db: AsyncSession, org: str) -> set[str]:
    return {r.source_id for r in await _items(db, org)}


async def test_prune_removes_only_rows_past_48_hours(db_async: AsyncSession) -> None:
    org = (await _org(db_async, "opspicture"))[0]
    db_async.add_all(
        [
            _item(org, "incidents", "ended-old", active=False, updated_hours=50),
            _item(org, "incidents", "ended-new", active=False, updated_hours=47),
            # Open for days: the item is still current, never pruned for age.
            _item(org, "incidents", "open-old", active=True, updated_hours=200),
            _item(
                org,
                "aviationmet",
                "lapsed-old",
                active=True,
                updated_hours=60,
                valid_hours=49,
            ),
            _item(
                org,
                "aviationmet",
                "lapsed-new",
                active=True,
                updated_hours=60,
                valid_hours=2,
            ),
            _item(
                org,
                "aviationmet",
                "valid",
                active=True,
                updated_hours=60,
                valid_hours=-3,
            ),
            _item(org, "opslog", "log-old", active=True, updated_hours=70),
            _item(org, "opslog", "log-new", active=True, updated_hours=5),
        ]
    )
    await db_async.commit()
    deleted = await maintenance.prune(db_async)
    await db_async.commit()
    assert deleted == 3
    assert await _survivors(db_async, org) == {
        "ended-new",
        "open-old",
        "lapsed-new",
        "valid",
        "log-new",
    }


async def test_prune_is_safe_to_run_again_and_works_in_batches(
    db_async: AsyncSession,
) -> None:
    org = (await _org(db_async, "opspicture"))[0]
    db_async.add_all(
        _item(org, "incidents", f"old-{n}", active=False, updated_hours=60)
        for n in range(5)
    )
    await db_async.commit()
    assert await maintenance.prune(db_async, batch=2) == 5
    assert await maintenance.prune(db_async, batch=2) == 0
    count = await db_async.scalar(
        select(func.count())
        .select_from(PictureItem)
        .where(PictureItem.organisation_id == org)
    )
    assert count == 0


async def test_a_normal_backoff_is_respected_and_a_terminal_failure_stays_dead(
    db_async: AsyncSession,
) -> None:
    org = (await _org(db_async, "opspicture", "aviationmet"))[0]
    waiting = await _publish(db_async, org, "w-backoff")
    terminal = await _publish(db_async, org, "w-terminal")
    later = utc_now() + timedelta(minutes=30)
    await _set(db_async, waiting, next_attempt_at=later)
    await _set(db_async, terminal, status="dead", last_error="TerminalFailure")
    result = await maintenance.catch_up(db_async, organisation_id=org)
    await db_async.commit()
    assert (result.rearmed, result.advanced, result.refused) == (0, 0, 0)
    assert (await _row(db_async, org, "w-terminal")).status == "dead"
    assert (await _row(db_async, org, "w-backoff")).next_attempt_at == later


async def test_the_job_is_in_the_manifest_and_prunes(db_async: AsyncSession) -> None:
    from src.opspicture.jobs import maintain_opspicture
    from src.opspicture.register import DOMAIN

    assert [job.function for job in DOMAIN.jobs] == [
        "src.opspicture.jobs:maintain_opspicture"
    ]
    org = (await _org(db_async, "opspicture"))[0]
    db_async.add(_item(org, "incidents", "old", active=False, updated_hours=60))
    await db_async.commit()
    assert await maintain_opspicture({}) >= 1
    assert await _survivors(db_async, org) == set()


@pytest.mark.usefixtures("db_async")
async def test_the_job_records_a_failure_and_raises(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src import operational_metrics
    from src.opspicture import jobs

    recorded: list[bool] = []

    async def record(*args: object) -> None:
        recorded.append(bool(args[3]))

    async def boom(*_args: object) -> None:
        raise RuntimeError("catch-up failed")

    monkeypatch.setattr(operational_metrics, "record_job", record)
    monkeypatch.setattr(maintenance, "catch_up", boom)
    with pytest.raises(RuntimeError, match="catch-up failed"):
        await jobs.maintain_opspicture({"job_id": "j1"})
    assert recorded == [False]


async def test_catch_up_rearms_a_row_once_and_leaves_the_rest_to_the_operator(
    db_async: AsyncSession,
) -> None:
    org = (await _org(db_async, "opspicture", "aviationmet"))[0]
    once = await _publish(db_async, org, "w-once")
    await _set(db_async, once, status="dead", rearms=maintenance.AUTO_REARMS)
    result = await maintenance.catch_up(db_async, organisation_id=org)
    await db_async.commit()
    assert (result.rearmed, result.refused) == (0, 1)
    row = await _row(db_async, org, "w-once")
    assert (row.status, row.rearms) == ("dead", maintenance.AUTO_REARMS)
