"""CAP webhook signing secrets at rest (``CapWebhook.secret_ref``).

New secrets are stored as ``secret_box`` tokens (``fernet:v1:`` prefix) keyed by
``ORG_SECRET_ENCRYPTION_KEYS``, the same keys outbound webhooks use. Rows written
before this change hold the plain ``token_urlsafe`` secret. A plain secret can
never start with the prefix (the URL-safe alphabet has no colon), so the reader
tells the two forms apart by the prefix alone.

The reader is the only place a stored value becomes a signing key. The backfill
batch re-seals plain rows; it is idempotent and never logs a value.
"""

import logging
from datetime import datetime

import sqlalchemy as sa
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap.exceptions import CapWebhookSecretStorageUnavailableError
from src.cap.models import CapWebhook
from src.organisations.config import organisations_settings
from src.utils import secret_box
from src.utils.datetime import utc_now

logger = logging.getLogger(__name__)


def seal_signing_secret(secret: str) -> str:
    """Box a new signing secret. Raises when no key is configured, so nothing is stored plain."""
    keys = organisations_settings.ORG_SECRET_ENCRYPTION_KEYS
    if not keys:
        raise CapWebhookSecretStorageUnavailableError()
    return secret_box.encrypt(secret, keys)


def read_signing_secret(stored: str) -> str:
    """Return the HMAC key for a stored value, plain (legacy) or boxed.

    Raises ``secret_box.SecretBoxError`` only for a boxed value the configured
    keys cannot open; the caller then refuses to deliver rather than send unsigned.
    """
    if not secret_box.is_encrypted(stored):
        return stored
    return secret_box.decrypt(stored, organisations_settings.ORG_SECRET_ENCRYPTION_KEYS)


def active_previous_secret(hook: CapWebhook, *, now: datetime) -> str | None:
    """The stored previous secret while its rotation overlap is still running, else None."""
    if (
        hook.previous_secret_ref
        and hook.previous_secret_expires_at is not None
        and hook.previous_secret_expires_at > now
    ):
        return hook.previous_secret_ref
    return None


async def _clear_expired_previous(session: AsyncSession) -> None:
    """Drop previous secrets whose rotation overlap has ended, so they do not linger at rest."""
    await session.execute(
        sa.update(CapWebhook)
        .where(
            CapWebhook.previous_secret_ref.is_not(None),
            sa.or_(
                CapWebhook.previous_secret_expires_at.is_(None),
                CapWebhook.previous_secret_expires_at <= utc_now(),
            ),
        )
        .values(previous_secret_ref=None, previous_secret_expires_at=None)
    )


async def backfill_batch(session: AsyncSession, *, limit: int) -> int:
    """Seal up to ``limit`` plain secrets; returns how many were converted.

    Only plain rows are selected (SQL filter on the prefix), so a rerun is a no-op
    and a boxed row is never touched. Without keys nothing is converted.
    """
    await _clear_expired_previous(session)
    keys = organisations_settings.ORG_SECRET_ENCRYPTION_KEYS
    if not keys:
        return 0
    rows = list(
        (
            await session.scalars(
                select(CapWebhook)
                .where(
                    CapWebhook.secret_ref.is_not(None),
                    CapWebhook.secret_ref != "",
                    sa.not_(
                        CapWebhook.secret_ref.startswith(secret_box.ENCRYPTED_PREFIX)
                    ),
                )
                .order_by(CapWebhook.id)
                .limit(limit)
                .with_for_update(skip_locked=True)
            )
        ).all()
    )
    for row in rows:
        row.secret_ref = secret_box.encrypt(str(row.secret_ref), keys)
        session.add(row)
    await session.flush()
    return len(rows)
