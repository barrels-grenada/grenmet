"""Notification audience roles for Add Staff (#4255).

Baseline defines the hook (``src.baseline.setup_hooks``) and imports no
notifications code; this module installs it at startup (``registrations`` in
``src/notifications/register.py``).
"""

import uuid
from collections.abc import Sequence

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import Role
from src.baseline import setup_hooks
from src.notifications import events
from src.notifications.models import NotificationSetting


async def audience_role_ids(
    session: AsyncSession, roles: Sequence[Role]
) -> set[uuid.UUID]:
    """Roles named in a notification audience (an event's default roles or an
    organisation's saved ``recipient_roles``): widening them to ALL would grow
    who is told."""
    # cap-admin is a default audience but stays widenable: its holders need CAP access
    # on deploy and the wider audience reads only what the alerts already tell it.
    named = {
        name
        for event in events.all_events()
        for name in event.default_roles
        if name != "cap-admin"
    }
    for saved in (
        await session.scalars(select(NotificationSetting.recipient_roles))
    ).all():
        named.update(saved or [])
    # The settings screens save the locked default recipients back, so a saved
    # row can name cap-admin too; the carve-out above covers both sources.
    named.discard("cap-admin")
    return {role.id for role in roles if role.name in named}


def register() -> None:
    setup_hooks.register_scope_bound_roles("notifications.audience", audience_role_ids)
