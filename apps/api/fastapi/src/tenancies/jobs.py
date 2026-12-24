import logging
from typing import Any

from src.worker.cron_monitor import monitored

logger = logging.getLogger(__name__)


@monitored(schedule="15 10 * * *", checkin_margin=30, max_runtime=60)
async def send_tenancy_reminders(_ctx: dict[str, Any]) -> int:
    """Run each morning, including thresholds missed during downtime.

    One transaction for each organisation: a failure loses no other organisation's
    reminders. The run still ends as failed, so monitoring sees it, and the next run
    sends what is missing."""
    from src.database import async_session_factory
    from src.tenancies import reminders
    from src.utils.timezones import local_today

    today = local_today()
    async with async_session_factory() as session:
        organisations = await reminders.organisations(session)
    told, failed = 0, 0
    for org in organisations:
        try:
            async with async_session_factory() as session:
                told += await reminders.send_due(session, org, today=today)
                await session.commit()
        except Exception as error:
            # Broad on purpose: whatever stops one organisation, the others go on.
            failed += 1
            logger.warning(
                "Tenancy reminders failed for one organisation",
                extra={"organisation_id": org, "error_type": type(error).__name__},
            )
    if failed:
        raise RuntimeError(f"Tenancy reminders failed for {failed} organisation(s)")
    return told
