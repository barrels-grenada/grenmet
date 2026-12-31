"""On-site push agents: pairing, heartbeat and revocation (#1314, ADR-0056 item 8).

A small program on a client's own computer (first use: the airport clock-in
terminals) pairs once with a one-time code, receives a device token and then only
calls outward over HTTPS. Ideas from https://github.com/wmo-raf/adl-agent (no
licence: ideas only, no code copied).

- **Pairing code:** ``bpc_<random>``, made by a platform administrator for one
  organisation, shown once, stored as SHA-256. Short-lived (default one hour, at
  most 48 hours) and single-use. Exchange and cancellation lock the same row.
  With a purpose the code starts with ``bpcs_``, so a release from before purposes
  refuses it as unknown instead of spending it on a device without its binding.
  Only the issuer can set the device's purpose and binding.
- **Device token:** ``bdt_<8 hex prefix>_<32 random bytes, urlsafe>``, returned once
  by the exchange, stored as SHA-256 (the ADR-0029 key shape). It expires after a
  year (ADR-0080: new keys need an expiry) and stops at once when revoked; nothing
  is cached, so revocation takes effect on the next call.
- **Heartbeat:** one conditional update of last contact and reported backlog.

Functions flush but never commit; the caller owns the transaction.
"""

import hashlib
import hmac
import logging
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import case, func, literal, select, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import defer

from src.audit import service as audit_service
from src.auth.models import User
from src.utils.datetime import utc_now

from .config import organisations_settings
from .exceptions import (
    DeviceTokenInvalidError,
    OrganisationNotFoundError,
    OrganisationSuspendedError,
    PairingCodeCancelledError,
    PairingCodeExpiredError,
    PairingCodeForOtherUseError,
    PairingCodeInvalidError,
    PairingCodeNotFoundError,
    PairingCodeUsedError,
    PushAgentDeviceNotFoundError,
    PushAgentsOffError,
)
from .models import (
    OrganisationStatus,
    PlatformOrganisation,
    PushAgentDevice,
    PushAgentPairingCode,
    PushAgentPurpose,
    new_push_agent_device_id,
    new_push_agent_pairing_code_id,
)
from .schemas import PushAgentHeartbeatRequest

logger = logging.getLogger(__name__)

CODE_PREFIX = "bpc_"
PURPOSE_CODE_PREFIX = "bpcs_"
TOKEN_PREFIX = "bdt_"
TOKEN_PREFIX_LENGTH = 8
MAX_SECRET_LENGTH = 128
DEVICE_LIFETIME = timedelta(days=365)
HEARTBEAT_INTERVAL_SECONDS = 300


def hash_secret(secret: str) -> str:
    return hashlib.sha256(secret.encode()).hexdigest()


def require_enabled() -> None:
    """404 while the feature is off, so a dark feature looks absent."""
    if not organisations_settings.ORG_PUSH_AGENTS_ENABLED:
        raise PushAgentsOffError()


def looks_like_code(value: str) -> bool:
    prefix, separator, secret = value.partition("_")
    return (
        prefix + separator in (CODE_PREFIX, PURPOSE_CODE_PREFIX)
        and len(value) <= MAX_SECRET_LENGTH
        and bool(secret)
    )


def looks_like_token(value: str) -> bool:
    """Cheap shape check so JWTs, API keys and junk never reach the database."""
    if not value.startswith(TOKEN_PREFIX) or len(value) > MAX_SECRET_LENGTH:
        return False
    parts = value.split("_", 2)
    return len(parts) == 3 and len(parts[1]) == TOKEN_PREFIX_LENGTH and bool(parts[2])


@dataclass(frozen=True)
class NewToken:
    token: str
    prefix: str
    token_hash: str


def new_token() -> NewToken:
    prefix = secrets.token_hex(TOKEN_PREFIX_LENGTH // 2)
    token = f"{TOKEN_PREFIX}{prefix}_{secrets.token_urlsafe(32)}"
    return NewToken(token=token, prefix=prefix, token_hash=hash_secret(token))


async def create_pairing_code(
    session: AsyncSession,
    actor: User,
    *,
    organisation_id: str,
    label: str,
    expires_in_minutes: int,
    purpose: PushAgentPurpose | None = None,
    binding_id: str | None = None,
) -> tuple[PushAgentPairingCode, str]:
    """Issue a code for an active organisation; returns the row and the one-time code."""
    organisation = await session.get(PlatformOrganisation, organisation_id)
    if organisation is None:
        raise OrganisationNotFoundError()
    if organisation.status != OrganisationStatus.ACTIVE.value:
        raise OrganisationSuspendedError()
    audit_service.set_actor(session, actor.id)
    prefix = CODE_PREFIX if purpose is None else PURPOSE_CODE_PREFIX
    code = f"{prefix}{secrets.token_urlsafe(24)}"
    row = PushAgentPairingCode(
        id=new_push_agent_pairing_code_id(),
        organisation_id=organisation_id,
        label=label,
        purpose=purpose.value if purpose is not None else None,
        binding_id=binding_id,
        code_hash=hash_secret(code),
        created_by_user_id=actor.id,
        expires_at=utc_now() + timedelta(minutes=expires_in_minutes),
    )
    session.add(row)
    await session.flush()
    logger.info(
        "Push agent pairing code created",
        extra={"organisation_id": organisation_id, "target_id": row.id},
    )
    return row, code


async def list_pairing_codes(
    session: AsyncSession, *, organisation_id: str | None, skip: int, limit: int
) -> tuple[list[PushAgentPairingCode], int]:
    filters = [
        PushAgentPairingCode.used_at.is_(None),
        PushAgentPairingCode.cancelled_at.is_(None),
        PushAgentPairingCode.expires_at > utc_now(),
    ]
    if organisation_id is not None:
        filters.append(PushAgentPairingCode.organisation_id == organisation_id)
    total = await session.scalar(
        select(func.count()).select_from(PushAgentPairingCode).where(*filters)
    )
    rows = await session.scalars(
        select(PushAgentPairingCode)
        .options(defer(PushAgentPairingCode.code_hash, raiseload=True))
        .where(*filters)
        .order_by(PushAgentPairingCode.created_at.desc(), PushAgentPairingCode.id)
        .offset(skip)
        .limit(limit)
    )
    return list(rows), total or 0


async def cancel_pairing_code(
    session: AsyncSession, actor: User, *, code_id: str
) -> PushAgentPairingCode:
    row = await session.scalar(
        select(PushAgentPairingCode)
        .where(PushAgentPairingCode.id == code_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if row is None:
        raise PairingCodeNotFoundError()
    if row.used_at is not None:
        raise PairingCodeUsedError()
    if row.cancelled_at is None:
        audit_service.set_actor(session, actor.id)
        now = utc_now()
        row.cancelled_at = now
        # The release before this one knows no cancellation. It checks the expiry.
        row.expires_at = min(row.expires_at, now)
        await session.flush()
        logger.info(
            "Push agent pairing code cancelled",
            extra={"organisation_id": row.organisation_id, "target_id": row.id},
        )
    return row


async def pair(
    session: AsyncSession,
    *,
    code: str,
    agent_version: str | None,
    purpose: PushAgentPurpose | None = None,
    organisation_id: str | None = None,
    binding_id: str | None = None,
) -> tuple[PushAgentDevice, str]:
    """Spend a pairing code and create the device; returns the row and its token.

    Order: an unknown or malformed code is 401; a used code 409; expired or cancelled
    410; a suspended organisation 403; a code for something else than the agent
    expects 412. Only a device that is made spends the code."""
    if not looks_like_code(code):
        raise PairingCodeInvalidError()
    digest = hash_secret(code)
    row = (
        await session.execute(
            select(PushAgentPairingCode, PlatformOrganisation)
            .join(
                PlatformOrganisation,
                PlatformOrganisation.id == PushAgentPairingCode.organisation_id,
            )
            .where(PushAgentPairingCode.code_hash == digest)
            .with_for_update(of=PushAgentPairingCode)
            .execution_options(populate_existing=True)
        )
    ).first()
    if row is None:
        raise PairingCodeInvalidError()
    pairing, organisation = row
    if not hmac.compare_digest(pairing.code_hash, digest):
        raise PairingCodeInvalidError()
    if pairing.used_at is not None:
        raise PairingCodeUsedError()
    if pairing.cancelled_at is not None:
        raise PairingCodeCancelledError()
    now = utc_now()
    if pairing.expires_at <= now:
        raise PairingCodeExpiredError()
    if organisation.status != OrganisationStatus.ACTIVE.value:
        raise OrganisationSuspendedError()
    expected = (purpose.value if purpose else None, organisation_id, binding_id)
    actual = (pairing.purpose, pairing.organisation_id, pairing.binding_id)
    if any(e is not None and e != a for e, a in zip(expected, actual, strict=True)):
        raise PairingCodeForOtherUseError()

    audit_service.set_actor(session, None)
    token = new_token()
    device = PushAgentDevice(
        id=new_push_agent_device_id(),
        organisation_id=pairing.organisation_id,
        label=pairing.label,
        purpose=pairing.purpose,
        binding_id=pairing.binding_id,
        token_prefix=token.prefix,
        token_hash=token.token_hash,
        pairing_code_id=pairing.id,
        paired_by_user_id=pairing.created_by_user_id,
        agent_version=agent_version,
        expires_at=now + DEVICE_LIFETIME,
        created_at=now,
    )
    session.add(device)
    pairing.used_at = now
    pairing.device_id = device.id
    await session.flush()
    logger.info(
        "Push agent paired",
        extra={"organisation_id": device.organisation_id, "target_id": device.id},
    )
    return device, token.token


def _active(device: PushAgentDevice, now: datetime) -> bool:
    return device.revoked_at is None and device.expires_at > now


async def authenticate(session: AsyncSession, token: str | None) -> PushAgentDevice:
    """The device behind a presented token, or 401 (403 for a suspended organisation)."""
    if not token or not looks_like_token(token):
        raise DeviceTokenInvalidError()
    digest = hash_secret(token)
    row = (
        await session.execute(
            select(PushAgentDevice, PlatformOrganisation.status)
            .join(
                PlatformOrganisation,
                PlatformOrganisation.id == PushAgentDevice.organisation_id,
            )
            .where(PushAgentDevice.token_hash == digest)
        )
    ).first()
    if row is None:
        raise DeviceTokenInvalidError()
    device: PushAgentDevice = row[0]
    organisation_status: str = row[1]
    if not hmac.compare_digest(device.token_hash, digest) or not _active(
        device, utc_now()
    ):
        raise DeviceTokenInvalidError()
    if organisation_status != OrganisationStatus.ACTIVE.value:
        raise OrganisationSuspendedError()
    return device


async def require_still_active(session: AsyncSession, device_id: str) -> None:
    """The checks of ``authenticate`` once more, for a device it already accepted."""
    row = (
        await session.execute(
            select(
                PushAgentDevice.revoked_at,
                PushAgentDevice.expires_at,
                PlatformOrganisation.status,
            )
            .join(
                PlatformOrganisation,
                PlatformOrganisation.id == PushAgentDevice.organisation_id,
            )
            .where(PushAgentDevice.id == device_id)
        )
    ).first()
    if row is None or row.revoked_at is not None or row.expires_at <= utc_now():
        raise DeviceTokenInvalidError()
    if row.status != OrganisationStatus.ACTIVE.value:
        raise OrganisationSuspendedError()


async def record_upload(
    session: AsyncSession, device_id: str, received_at: datetime
) -> None:
    """Overlapping uploads may finish out of order. Keep the latest receipt."""
    stamp = received_at.astimezone(UTC).replace(tzinfo=None)
    await session.execute(
        update(PushAgentDevice)
        .where(PushAgentDevice.id == device_id)
        .values(last_upload_at=func.greatest(PushAgentDevice.last_upload_at, stamp))
    )


async def record_heartbeat(
    session: AsyncSession,
    device: PushAgentDevice,
    body: PushAgentHeartbeatRequest,
    received_at: datetime,
) -> None:
    """Stamp the heartbeat with one conditional ``UPDATE``.

    The ``revoked_at IS NULL`` condition means a revocation committed after the
    token was checked still wins: such a heartbeat writes nothing and is refused.
    Overlapping heartbeats may finish out of order: the older one is accepted and
    leaves the newer one's values, because each value looks at the stored time.
    ``received_at`` is when the request arrived, so one that is held up in the token
    or limit check stays the older one. The expiry is judged by the time now."""
    values = body.model_dump(
        include={"pending_count", "oldest_pending_at"}, exclude_unset=True
    )
    values["last_heartbeat_at"] = received_at
    if body.agent_version is not None:
        values["agent_version"] = body.agent_version
    newer_stored = func.coalesce(PushAgentDevice.last_heartbeat_at > received_at, False)
    result = await session.execute(
        update(PushAgentDevice)
        .where(
            PushAgentDevice.id == device.id,
            PushAgentDevice.revoked_at.is_(None),
            PushAgentDevice.expires_at > utc_now(),
        )
        .values(
            {
                name: case(
                    (newer_stored, getattr(PushAgentDevice, name)),
                    else_=literal(value, getattr(PushAgentDevice, name).type),
                )
                for name, value in values.items()
            }
        )
    )
    if not getattr(result, "rowcount", 0):
        raise DeviceTokenInvalidError()


async def list_devices(
    session: AsyncSession, *, organisation_id: str | None, skip: int, limit: int
) -> tuple[list[PushAgentDevice], int]:
    filters = []
    if organisation_id is not None:
        filters.append(PushAgentDevice.organisation_id == organisation_id)
    total = await session.scalar(
        select(func.count()).select_from(PushAgentDevice).where(*filters)
    )
    rows = await session.scalars(
        select(PushAgentDevice)
        .where(*filters)
        .order_by(PushAgentDevice.created_at.desc(), PushAgentDevice.id)
        .offset(skip)
        .limit(limit)
    )
    return list(rows), total or 0


async def revoke_device(
    session: AsyncSession, actor: User, *, device_id: str
) -> PushAgentDevice:
    """Revoke now. Idempotent: a revoked device keeps its first ``revoked_at``."""
    device = await session.scalar(
        select(PushAgentDevice).where(PushAgentDevice.id == device_id).with_for_update()
    )
    if device is None:
        raise PushAgentDeviceNotFoundError()
    if device.revoked_at is None:
        audit_service.set_actor(session, actor.id)
        device.revoked_at = utc_now()
        device.revoked_by_user_id = actor.id
        await session.flush()
        logger.info(
            "Push agent revoked",
            extra={"organisation_id": device.organisation_id, "target_id": device.id},
        )
    return device
