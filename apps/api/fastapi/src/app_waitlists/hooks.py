"""What makes an ``app-open-<app id>`` list special to the subscriptions module (#2998).

Installed by ``register()`` from the manifest's ``registrations``, so the
subscriptions module imports no app_waitlists code (``subscriptions.list_hooks``):
the notify lists' names, the store site their links use, the status page query,
the queued "now open" mail dropped on unsubscribe, and its send-time check.

``app_open`` is imported when a hook runs, not when this module loads:
registrations run while ``src.database`` is still being imported, and
``app_open`` imports the notifications dispatcher.
"""

from sqlalchemy.ext.asyncio import AsyncSession

from src.email_colour import DEFAULT_ACCENT
from src.subscriptions import list_hooks

from . import app_waitlist


def _site_key_for(list_key: str) -> str | None:
    if list_key.startswith(app_waitlist.LIST_KEY_PREFIX):
        return app_waitlist.STORE_SITE_KEY
    return None


def _status_query(list_key: str) -> dict[str, str]:
    app_id = app_waitlist.app_id_for(list_key)
    return {"list": "app-open", "app": app_id} if app_id is not None else {}


async def _release_queued_mail(
    session: AsyncSession, row: app_waitlist.ListRow
) -> None:
    from . import app_open

    await app_open.release_queued_mail(session, row)


async def _still_wanted(session: AsyncSession, dedupe_key: str) -> bool:
    from . import app_open

    return await app_open.still_wanted(session, dedupe_key)


def register() -> None:
    list_hooks.add_mailing_lists(
        {key: name for key, (_, name) in app_waitlist.mailing_lists().items()},
        accent=DEFAULT_ACCENT,
    )
    list_hooks.register_site_key_for(_site_key_for)
    list_hooks.register_status_query(_status_query)
    list_hooks.register_launched_name(app_waitlist.launched_name)
    list_hooks.register_on_unsubscribed(_release_queued_mail)
    list_hooks.register_mail_still_wanted(_still_wanted)
