"""Drops a queued warning mail whose warning no longer stands (#4798, #4783).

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
    from src.cap.publish import in_force

    identifier = dedupe_key.removeprefix(_PREFIX).rpartition(":")[0]
    alert_id = await session.scalar(
        select(CapAlert.id).where(CapAlert.identifier == identifier)
    )
    if alert_id is None:
        return None
    return await in_force.reason_not_to_send(session=session, alert_id=alert_id)


def register() -> None:
    list_hooks.register_mail_withdrawn(_withdrawn)
