"""Confirm it's you before changing where deposits are paid (#3618).

``PUT /org/profile`` asks for a fresh "Confirm it's you" proof on the request's own
session (``auth.confirm_identity``) when it would change a payment field
(``service.changes_payment_settings``), and ``POST /org/services`` or
``PATCH /org/services/{id}`` when they set or change a deposit or ``new_clients_only``.
It is the same proof the account app asks for before deleting an account. Only the
``account`` and ``bookings`` app sessions can reach the confirm routes
(``CONFIRM_IDENTITY_APPS``), so a Studio session is the one that holds it here. A token
with no session cannot prove it and is refused.
"""

from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.account_security import require_confirmation
from src.auth.config import auth_settings
from src.auth.models import User


def payment_settings_confirm_message() -> str:
    """The 403 sentence; the window is the setting, not a copied number."""
    minutes = auth_settings.AUTH_STEP_UP_MAX_AGE_MINUTES
    return (
        "For your safety, confirm it's you before changing what is charged, where "
        "deposits are paid or where booking links and alerts are sent. A "
        f"confirmation from the last {minutes} minutes is needed."
    )


async def require_payment_settings_confirmation(
    session: AsyncSession, user: User, token: str
) -> None:
    """403 ``recent_sign_in_required`` unless this session confirmed it's you within
    ``AUTH_STEP_UP_MAX_AGE_MINUTES``."""
    await require_confirmation(
        session, user, token, message=payment_settings_confirm_message()
    )
