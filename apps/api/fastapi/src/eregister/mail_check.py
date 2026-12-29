"""Looks at a queued observation email right before each try. Drops it if the
observation was rejected or another report of the same hour took its place. When a
correction was accepted but never emailed, it is queued here in place of the old one.

Installed by the manifest's ``registrations``, so the platform mail code imports no
eRegister code. A check that fails sends the mail as queued: a report is never dropped
on a guess. Only a mail with values known to be corrected waits for its next try.
"""

import logging

from sqlalchemy.ext.asyncio import AsyncSession

from src.subscriptions import list_hooks

logger = logging.getLogger(__name__)


async def _withdrawn(session: AsyncSession, dedupe_key: str) -> str | None:
    # Imported here: this module loads with the manifest.
    from src.eregister import sends

    if not sends.can_check_mail(dedupe_key):
        return None
    try:
        # A savepoint, so a failed query leaves the send's transaction usable.
        async with session.begin_nested():
            return await sends.replaced_reason(session, dedupe_key)
    except sends.CorrectionWaitsError:
        raise
    except Exception as exc:
        logger.error(
            "Observation email check failed; sending",
            extra={"error_type": type(exc).__name__},
        )
        return None


def register() -> None:
    list_hooks.register_mail_withdrawn(_withdrawn)
