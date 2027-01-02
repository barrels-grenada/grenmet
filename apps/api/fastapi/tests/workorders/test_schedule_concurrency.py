"""Exercise both lock orders with separate PostgreSQL transactions."""

import asyncio
from datetime import date

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.database import async_session_factory
from src.workorders import schedules, schemas, service
from src.workorders.exceptions import WorkOrderConflictError
from src.workorders.models import WorkOrder, WorkOrderAsset, WorkOrderSchedule
from tests.workorders.test_routes import ASSET, create, world
from tests.workorders.test_schedules import setup_schedule

pytestmark = pytest.mark.asyncio
DAY = date(2028, 1, 31)


async def _wait_for_block(
    first: AsyncSession,
    first_pid: int,
    second_pid: int,
    waiting: asyncio.Task[None],
) -> None:
    # Release only when PostgreSQL confirms the second writer is waiting.
    while not waiting.done():
        blockers = await first.scalar(select(func.pg_blocking_pids(second_pid)))
        assert blockers is not None
        if first_pid in blockers:
            return
    await waiting
    pytest.fail("The second writer finished without waiting for the first")


async def _write(session: AsyncSession, org: str, row_id: str, action: str) -> None:
    if action == "job":
        assert await schedules.generate_due(session, today=DAY) == 1
    elif action.startswith("asset"):
        await service.update_asset(
            session, org, row_id, schemas.WorkOrderAssetUpdate(version=1, name=action)
        )
    else:
        body = (
            schemas.WorkOrderScheduleUpdate(version=1, ended=True)
            if action == "end"
            else schemas.WorkOrderScheduleUpdate(version=1, place=action)
        )
        await schedules.update(session, org, row_id, body)


@pytest.mark.parametrize(
    ("winner", "loser"),
    [
        ("asset A", "asset B"),
        ("Hall A", "Hall B"),
        ("Hall A", "end"),
        ("end", "Hall B"),
        ("job", "Hall B"),
        ("job", "end"),
    ],
)
async def test_waiting_writer_checks_the_committed_version(
    async_client: httpx.AsyncClient, db_async: AsyncSession, winner: str, loser: str
) -> None:
    w = await world(db_async, async_client)
    asset = winner.startswith("asset")
    row = (
        await create(async_client, w, "assets", **ASSET)
        if asset
        else await setup_schedule(async_client, w)
    )
    row_id = row["id"]
    async with async_session_factory() as first, async_session_factory() as second:
        first_pid = await first.scalar(select(func.pg_backend_pid()))
        second_pid = await second.scalar(select(func.pg_backend_pid()))
        assert first_pid is not None
        assert second_pid is not None
        assert first_pid != second_pid
        await _write(first, w.org, row_id, winner)
        waiting = asyncio.create_task(_write(second, w.org, row_id, loser))
        try:
            await _wait_for_block(first, first_pid, second_pid, waiting)
            await first.commit()
            with pytest.raises(WorkOrderConflictError, match="Reload") as conflict:
                await waiting
            assert conflict.value.status_code == 409
        finally:
            await first.rollback()
            await asyncio.gather(waiting, return_exceptions=True)
            await second.rollback()

    if asset:
        saved = await service.by_id(db_async, WorkOrderAsset, w.org, row_id)
        assert (saved.version, saved.name) == (2, winner)
        return
    schedule = await service.by_id(db_async, WorkOrderSchedule, w.org, row_id)
    assert schedule.version == 2
    assert schedule.place == ("Hall A" if winner == "Hall A" else "Hall")
    assert schedule.ended == (winner == "end")
    assert schedule.active == (winner != "end")
    assert schedule.next_due == (date(2028, 2, 29) if winner == "job" else DAY)
    orders = await db_async.execute(
        select(WorkOrder.place, WorkOrder.scheduled_for).where(
            WorkOrder.schedule_id == row_id
        )
    )
    assert orders.tuples().all() == ([("Hall", DAY)] if winner == "job" else [])


@pytest.mark.parametrize(
    "retire_first", [True, False], ids=["retire-first", "move-first"]
)
async def test_moving_schedule_serializes_with_asset_retirement(
    async_client: httpx.AsyncClient, db_async: AsyncSession, retire_first: bool
) -> None:
    w = await world(db_async, async_client)
    asset = await create(async_client, w, "assets", **ASSET)
    row = await setup_schedule(async_client, w)

    async def retire(session: AsyncSession) -> None:
        await service.update_asset(
            session,
            w.org,
            asset["id"],
            schemas.WorkOrderAssetUpdate(in_service=False, version=1),
        )

    async def move(session: AsyncSession) -> None:
        await schedules.update(
            session,
            w.org,
            row["id"],
            schemas.WorkOrderScheduleUpdate(asset_id=asset["id"], version=1),
        )

    first_write, second_write = (retire, move) if retire_first else (move, retire)
    async with async_session_factory() as first, async_session_factory() as second:
        first_pid = await first.scalar(select(func.pg_backend_pid()))
        second_pid = await second.scalar(select(func.pg_backend_pid()))
        assert first_pid is not None
        assert second_pid is not None
        assert first_pid != second_pid
        await first_write(first)
        waiting = asyncio.create_task(second_write(second))
        try:
            await _wait_for_block(first, first_pid, second_pid, waiting)
            await first.commit()
            if retire_first:
                with pytest.raises(
                    WorkOrderConflictError, match="Asset is out of service"
                ):
                    await waiting
            else:
                await waiting
                await second.commit()
        finally:
            await first.rollback()
            await asyncio.gather(waiting, return_exceptions=True)
            await second.rollback()

    saved_asset = await service.by_id(db_async, WorkOrderAsset, w.org, asset["id"])
    saved = await service.by_id(db_async, WorkOrderSchedule, w.org, row["id"])
    assert (saved_asset.in_service, saved_asset.version) == (False, 2)
    assert (saved.asset_id, saved.place, saved.version) == (
        (row["asset_id"], row["place"], 1)
        if retire_first
        else (asset["id"], asset["place"], 2)
    )


@pytest.mark.parametrize("action", ["Hall A", "end"])
async def test_job_skips_a_locked_schedule_then_uses_the_committed_change(
    async_client: httpx.AsyncClient, db_async: AsyncSession, action: str
) -> None:
    w = await world(db_async, async_client)
    row = await setup_schedule(async_client, w)
    async with async_session_factory() as editor, async_session_factory() as worker:
        await _write(editor, w.org, row["id"], action)
        assert await schedules.generate_due(worker, today=DAY) == 0
        await worker.commit()
        await editor.commit()
        assert await schedules.generate_due(worker, today=DAY) == int(action != "end")
        await worker.commit()
        assert await schedules.generate_due(worker, today=DAY) == 0
        await worker.commit()
    saved = await service.by_id(db_async, WorkOrderSchedule, w.org, row["id"])
    orders = list(
        await db_async.scalars(
            select(WorkOrder).where(WorkOrder.schedule_id == row["id"])
        )
    )
    if action == "end":
        assert saved.ended
        assert not saved.active
        assert (saved.version, saved.next_due) == (2, DAY)
        assert orders == []
    else:
        assert (saved.version, saved.next_due) == (3, date(2028, 2, 29))
        assert saved.place == "Hall A"
        assert [(o.place, o.scheduled_for) for o in orders] == [("Hall A", DAY)]
