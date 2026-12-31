"""Keep worker startup independent of database models."""

from typing import Any

from src.worker.cron_monitor import monitored


async def _run(*, cleanup: bool) -> int:
    from src.database import async_session_factory
    from src.utils.datetime import utc_now

    from . import reminders

    async with async_session_factory() as session:
        return await reminders.sweep(session, utc_now(), cleanup=cleanup)


@monitored(schedule="40 11 * * *", checkin_margin=30, max_runtime=30)
async def remind_fleet(_ctx: dict[str, Any]) -> int:
    return await _run(cleanup=False)


@monitored(schedule="10 12 * * *", checkin_margin=30, max_runtime=30)
async def remove_fleet_holders(_ctx: dict[str, Any]) -> int:
    return await _run(cleanup=True)
