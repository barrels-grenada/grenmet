from typing import Any

from src.worker.cron_monitor import monitored


@monitored(schedule="15 10 * * *", checkin_margin=30, max_runtime=60)
async def send_tenancy_reminders(_ctx: dict[str, Any]) -> int:
    """Run each morning, including thresholds missed during downtime."""
    from src.database import async_session_factory
    from src.tenancies import reminders
    from src.utils.timezones import local_today

    async with async_session_factory() as session:
        count = await reminders.send_due(session, today=local_today())
        await session.commit()
        return count
