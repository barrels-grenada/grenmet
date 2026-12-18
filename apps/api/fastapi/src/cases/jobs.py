"""Worker jobs of the cases module (listed in ``register.py``).

Task dependencies are imported inside the job: the worker health probe loads
``WorkerSettings`` (and so this module) without them.
"""

from typing import Any

from src.worker.cron_monitor import monitored


@monitored(schedule="30 11 * * *", checkin_margin=30, max_runtime=30)
async def remind_overdue_case_actions(_ctx: dict[str, Any]) -> int:
    """Tell owners (and, after a grace period, approvers) of overdue corrective actions.

    11:30 UTC is 07:30 in Grenada. Safe to rerun: one reminder per action per day.
    An organisation that fails is logged and skipped; the others still run."""
    from datetime import UTC, datetime

    from src.database import async_session_factory
    from src.utils.timezones import GRENADA

    from . import overdue

    today = datetime.now(UTC).astimezone(GRENADA).date()
    async with async_session_factory() as session:
        result = await overdue.remind_overdue_actions(session, today=today)
        return result.notified
