"""Drops a queued warning mail whose warning ended while it waited (#4798).

Installed by the cap manifest's ``registrations``, so the platform mail code
imports no CAP code. The mail is found by the dedupe key ``email_channel`` gives
it. A key that matches no alert is sent: a warning is never dropped on a guess.
"""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap.models import CapAlert
from src.subscriptions import list_hooks

_PREFIX = "cap-alert:"


async def _withdrawn(session: AsyncSession, dedupe_key: str) -> str | None:
    if not dedupe_key.startswith(_PREFIX):
        return None
    from src.cap.publish import dispatch

    identifier = dedupe_key.removeprefix(_PREFIX).rpartition(":")[0]
    alert = await session.scalar(
        select(CapAlert)
        .where(CapAlert.identifier == identifier)
        .execution_options(populate_existing=True)
    )
    if alert is None:
        return None
    return await dispatch.alert_not_in_force(session=session, alert=alert)


def register() -> None:
    list_hooks.register_mail_withdrawn(_withdrawn)
