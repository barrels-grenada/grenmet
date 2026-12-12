"""Which second factors an account has (ADR-0082 decision 6).

The authenticator app counts for everyone (``superuser_mfa.has_authenticator``). A
registered passkey counts only for privileged staff who are not superusers: a synced
passkey plus Google sign-in can put both factors behind one account, so a superuser
keeps the authenticator app as the required factor and a passkey is only a first
factor for them. This module sits below ``privileged_mfa`` and ``sessions`` so both
can ask it without an import cycle."""

from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.auth.passkeys.models import PasskeyCredential
from src.auth.superuser_mfa import has_authenticator

#: ``session.mfa_method`` values. A NULL value on a stamped session is an authenticator
#: stamp given before the column existed (read as ``METHOD_TOTP``).
METHOD_TOTP = "totp"
METHOD_PASSKEY = "passkey"
#: A recovery code given as the second step of passkey staff. It stands on the account
#: holding a second factor (an authenticator app or a counting passkey), not on one
#: passkey, so rotation keeps it while a factor remains and drops it once none does.
METHOD_RECOVERY = "recovery_code"


async def has_passkey_factor(session: AsyncSession, user: User) -> bool:
    """A usable (not disabled) passkey on an account that is not a superuser.

    Does not look at privilege: callers that already know the person is privileged
    (``require_mfa_session``) use this; the rest use ``passkey_counts``."""
    if user.is_superuser:
        return False
    return bool(
        await session.scalar(
            select(
                exists().where(
                    PasskeyCredential.user_id == user.id,
                    PasskeyCredential.disabled_at.is_(None),
                )
            )
        )
    )


async def passkey_counts(session: AsyncSession, user: User) -> bool:
    """Whether a passkey stands in for the authenticator app for this person: they are
    privileged, not a superuser, and hold a usable passkey."""
    if user.is_superuser:
        return False
    if not await has_passkey_factor(session, user):
        return False
    from src.auth.privileged_mfa import is_privileged

    return await is_privileged(session, user)


async def has_second_factor(session: AsyncSession, user: User) -> bool:
    """An enrolled authenticator app, or a passkey that counts (see ``passkey_counts``)."""
    return has_authenticator(user) or await passkey_counts(session, user)
