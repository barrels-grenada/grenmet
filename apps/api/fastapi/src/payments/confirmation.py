"""Confirm it's you before changing where the business is paid (#3672).

``PUT /payments/org/merchant-accounts/{provider}`` stores the business's WiPay account,
the most sensitive payment change, so it asks for the same fresh "Confirm it's you"
proof on the request's own session (``auth.confirm_identity``) as the Bookings payment
settings. A recent sign-in alone does not count, and a token with no session cannot
prove it.
"""

from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.account_security import require_confirmation
from src.auth.config import auth_settings
from src.auth.models import User


def merchant_account_confirm_message() -> str:
    """The 403 sentence; the window is the setting, not a copied number."""
    minutes = auth_settings.AUTH_STEP_UP_MAX_AGE_MINUTES
    return (
        "For your safety, confirm it's you before changing the payment account "
        f"customers pay into. A confirmation from the last {minutes} minutes is needed."
    )


async def require_merchant_account_confirmation(
    session: AsyncSession, user: User, token: str
) -> None:
    """403 ``recent_sign_in_required`` unless this session confirmed it's you within
    ``AUTH_STEP_UP_MAX_AGE_MINUTES``."""
    await require_confirmation(
        session, user, token, message=merchant_account_confirm_message()
    )
