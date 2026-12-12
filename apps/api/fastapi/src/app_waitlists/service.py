"""Notify-me sign-up for coming-soon apps (#2475). Moved out of subscriptions (#2998)."""

import logging

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.lockout import LoginLockout
from src.notifications import service as notification_service
from src.redis_config import redis_config
from src.subscriptions import service as subscriptions_service
from src.subscriptions.models import ListSubscription, SubscriptionStatus
from src.utils.email_hash import hash_email

from . import app_waitlist
from .exceptions import AppNoticeNotFoundError

logger = logging.getLogger(__name__)

# Sign-ups one address may make across all coming-soon apps in an hour. Past the
# cap the reply is unchanged, so the cap cannot be seen from outside. Each sign-up
# sends a confirmation mail, so the cap is low (#2495).
APP_NOTICE_EMAIL_LIMIT_PER_HOUR = 3
APP_NOTICE_EMAIL_LIMIT = LoginLockout(
    redis_url=redis_config.REDIS_URL,
    max_attempts=APP_NOTICE_EMAIL_LIMIT_PER_HOUR,
    lockout_seconds=3600,
    window_seconds=3600,
    prefix="appnoticeemail",
)


async def subscribe_to_app_notice(
    *, session: AsyncSession, app_id: str, email: str
) -> None:
    """Sign up an address for one coming-soon app's notify list.

    Only ids the catalogue marks coming soon are accepted; any other id raises
    ``AppNoticeNotFoundError``. The address then goes through ``subscribe``, so
    its reply and double opt-in are the same as every other list."""
    if not app_waitlist.is_coming_soon(app_id):
        raise AppNoticeNotFoundError()
    address = notification_service.normalise_email(email)
    if not await APP_NOTICE_EMAIL_LIMIT.allow(hash_email(address)):
        logger.info("App notice skipped: address over its sign-up cap")
        return
    await subscriptions_service.subscribe(
        session=session, list_key=app_waitlist.list_key(app_id), email=address
    )


async def app_open_recipients(
    session: AsyncSession, app_id: str
) -> list[ListSubscription]:
    """Confirmed addresses on one app's notify list (read only, no marker check).

    The "now open" sender (``app_open.send_batch``) does not use this: it claims
    unsent rows itself, in SQL, so a row is marked in the same transaction as its
    mail. This list is for reads. It does not check the catalogue."""
    rows = await session.scalars(
        select(ListSubscription)
        .where(
            ListSubscription.list_key == app_waitlist.list_key(app_id),
            ListSubscription.status == SubscriptionStatus.CONFIRMED.value,
        )
        .order_by(ListSubscription.confirmed_at, ListSubscription.id)
    )
    return list(rows)
