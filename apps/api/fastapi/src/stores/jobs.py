"""Keep worker startup independent of database models."""

from typing import Any

from src.worker.cron_monitor import monitored


@monitored(schedule="7,22,37,52 * * * *", checkin_margin=10, max_runtime=10)
async def check_budget_signers(_ctx: dict[str, Any]) -> int:
    """Budget requests and deputies that nobody can act for, or can again."""
    from src.database import async_session_factory
    from src.feature_flags.releases import OPS_BUDGET
    from src.feature_flags.service import is_enabled

    from . import budget_signers

    async with async_session_factory() as session:
        if not await is_enabled(session, OPS_BUDGET.key):
            return 0
        return await budget_signers.sweep(session)
