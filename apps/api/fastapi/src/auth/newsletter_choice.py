"""The Account home's newsletter switch for a verified account (#3976).

The account's own address is already proven, so switching on confirms the list at once
(no mail); switching off stops a confirmed subscription and never touches a pending one.
"""

from typing import Literal

from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.app_service import NEWSLETTER_LIST_KEY
from src.auth.email_verification import require_verified_email
from src.auth.models import User
from src.auth.newsletter_schemas import NewsletterStatus


async def status(session: AsyncSession, user: User) -> NewsletterStatus:
    from src.subscriptions import service as subscriptions
    from src.subscriptions.constants import MAILING_LISTS
    from src.subscriptions.models import SubscriptionStatus

    found = await subscriptions.address_status(
        session, list_key=NEWSLETTER_LIST_KEY, email=user.email
    )
    value: Literal["none", "pending", "confirmed"] = "none"
    if found is SubscriptionStatus.CONFIRMED:
        value = "confirmed"
    elif found is SubscriptionStatus.PENDING:
        value = "pending"
    return NewsletterStatus(
        list_key=NEWSLETTER_LIST_KEY,
        list_name=MAILING_LISTS[NEWSLETTER_LIST_KEY].name,
        status=value,
    )


async def choose(
    session: AsyncSession, user: User, *, opt_in: bool
) -> NewsletterStatus:
    from src.subscriptions import service as subscriptions

    require_verified_email(user, "change the newsletter")
    if opt_in:
        await subscriptions.confirm_verified(
            session, list_key=NEWSLETTER_LIST_KEY, email=user.email
        )
        await session.commit()
    else:
        await subscriptions.opt_out(
            session, list_key=NEWSLETTER_LIST_KEY, email=user.email
        )
    return await status(session, user)
