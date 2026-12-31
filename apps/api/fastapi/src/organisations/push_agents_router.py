"""On-site push agent routes: pairing, heartbeat and revocation (#1314).

Two zones (ADR-0025):

- ``admin``: a platform administrator issues, lists and cancels pairing codes
  and lists and revokes devices. Writes require a fresh step-up.
- ``public``: the agent exchanges the code for its device token, then sends a
  heartbeat every five minutes with ``Authorization: Bearer bdt_...``.

While ``ORG_PUSH_AGENTS_ENABLED`` is off, only device listing and revocation work.
"""

from dataclasses import dataclass
from typing import Annotated, Any

import asyncpg
from fastapi import APIRouter, Depends, Path, Query, Request, Security, status
from fastapi.security import APIKeyHeader
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.db_io import end_transaction
from src.dependencies import (
    SessionDep,
    require_global_permission,
    require_global_permission_step_up,
)
from src.models import ApiError
from src.openapi_responses import (
    AUTHENTICATED,
    CONFLICT,
    NOT_FOUND,
    RateLimitedBody,
    ResponseMap,
)
from src.pagination import PaginationDep
from src.rate_limit import hit_within, limiter, visitor_address
from src.utils.query_types import SqlText

from . import push_agents
from .exceptions import PushAgentRateLimitedError, PushAgentUnavailableError
from .models import PushAgentDevice, PushAgentPurpose
from .schemas import (
    PushAgentDeviceListPublic,
    PushAgentDevicePublic,
    PushAgentHeartbeatPublic,
    PushAgentHeartbeatRequest,
    PushAgentPaired,
    PushAgentPairingCodeCancelled,
    PushAgentPairingCodeCreate,
    PushAgentPairingCodeCreated,
    PushAgentPairingCodeListPublic,
    PushAgentPairingCodePublic,
    PushAgentPairingRequest,
)

router = APIRouter(prefix="/organisations", tags=["organisations-push-agents"])

#: Pairing is the only unauthenticated write: a tight per-address cap on top of
#: the code's own entropy (144 random bits) and one-use rule.
PAIR_LIMIT = "10/minute"
#: Heartbeat caps are counted in ``_current_device``, not by a route decorator:
#: slowapi's decorator runs after dependencies, so a bad token would be refused
#: (401) before any limit was counted. Agents behind one site address share the
#: address bucket, counted before the token is looked up, so bad tokens are capped
#: too; a heartbeat is due every five minutes per device, so this leaves room for
#: many devices and their retries.
ADDRESS_LIMIT = "120/minute"
#: Per device, counted after the token is accepted, keyed on the device id.
DEVICE_LIMIT = "6/minute"
# Six full batches and up to nineteen attempts to isolate one bad reading.
UPLOAD_LIMIT = "30/minute"

PairingCodeIssuer = Annotated[
    User,
    Depends(require_global_permission_step_up("organisations.push_agents.pair")),
]
DeviceReader = Annotated[
    User, Depends(require_global_permission("organisations.push_agents.read"))
]
DeviceRevoker = Annotated[
    User,
    Depends(require_global_permission_step_up("organisations.push_agents.revoke")),
]

_device_header = APIKeyHeader(
    name="Authorization",
    scheme_name="PushAgentDevice",
    auto_error=False,
    description="The device token from pairing: `Bearer bdt_...`.",
)

RATE_LIMITED: ResponseMap = {
    429: {
        "model": RateLimitedBody,
        "description": "Too many requests; see Retry-After",
    },
}
FEATURE_OFF: ResponseMap = {
    404: {"model": ApiError, "description": "Push agents are switched off"},
}
PAIRING_RESPONSES: ResponseMap = {
    401: {"model": ApiError, "description": "The pairing code is not recognised"},
    403: {"model": ApiError, "description": "The organisation is suspended"},
    409: {"model": ApiError, "description": "The pairing code has already been used"},
    410: {
        "model": ApiError,
        "description": "The pairing code expired or was cancelled",
    },
    412: {
        "model": ApiError,
        "description": "The pairing code is for something else and stays unused",
    },
}
DEVICE_RESPONSES: ResponseMap = {
    401: {
        "model": ApiError,
        "description": (
            "The device token is missing, malformed, unknown, expired or revoked; "
            "the agent stops and waits to be paired again"
        ),
    },
    403: {"model": ApiError, "description": "The organisation is suspended"},
}


def _token_from_header(authorization: str | None) -> str | None:
    if not authorization:
        return None
    scheme, _, token = authorization.partition(" ")
    if scheme.lower() != "bearer":
        return None
    return token.strip() or None


async def _within_limit(request: Request, device_id: str | None) -> bool:
    """One hit on the per-address bucket (``device_id`` None) or the device's."""
    if device_id is None:
        return await hit_within(
            ADDRESS_LIMIT, "push-agent-address", visitor_address(request)
        )
    return await hit_within(DEVICE_LIMIT, "push-agent-device", device_id)


DeviceHeader = Annotated[str | None, Security(_device_header)]


async def _authenticate(
    request: Request, session: AsyncSession, authorization: str | None
) -> PushAgentDevice:
    push_agents.require_enabled()
    if not await _within_limit(request, None):
        raise PushAgentRateLimitedError()
    return await push_agents.authenticate(session, _token_from_header(authorization))


async def _current_device(
    request: Request, session: SessionDep, authorization: DeviceHeader
) -> PushAgentDevice:
    device = await _authenticate(request, session, authorization)
    if not await _within_limit(request, device.id):
        raise PushAgentRateLimitedError()
    return device


CurrentDevice = Annotated[PushAgentDevice, Depends(_current_device)]


@dataclass(frozen=True)
class UploadDevice:
    id: str
    organisation_id: str
    purpose: str | None
    binding_id: str | None


async def _upload_device(
    request: Request, session: SessionDep, authorization: DeviceHeader
) -> UploadDevice:
    """Release the connection before the product reads the upload stream."""
    try:
        device = await _authenticate(request, session, authorization)
        agent = UploadDevice(
            id=device.id,
            organisation_id=device.organisation_id,
            purpose=device.purpose,
            binding_id=device.binding_id,
        )
        await end_transaction(session)
    except SQLAlchemyError, asyncpg.PostgresError, asyncpg.InterfaceError, OSError:
        raise PushAgentUnavailableError() from None
    if not await hit_within(UPLOAD_LIMIT, "push-agent-upload", agent.id):
        raise PushAgentRateLimitedError()
    return agent


UploadAgent = Annotated[UploadDevice, Depends(_upload_device)]


async def confirm_upload_device(session: AsyncSession, device: UploadDevice) -> None:
    """Call after the body has been read, directly before storing it: a slow upload can
    outlive the device."""
    try:
        await push_agents.require_still_active(session, device.id)
        await end_transaction(session)
    except SQLAlchemyError, asyncpg.PostgresError, asyncpg.InterfaceError, OSError:
        raise PushAgentUnavailableError() from None


@router.post(
    "/admin/push-agents/pairing-codes",
    response_model=PushAgentPairingCodeCreated,
    status_code=status.HTTP_201_CREATED,
    summary="Make a one-time pairing code for an on-site push agent",
    description=(
        "Control plane, needs `organisations.push_agents.pair` and a fresh step-up. "
        "Set purpose and binding_id together or omit both. Pairing fixes both "
        "on the device. "
        "The code is shown once, works once and expires (default one hour, at most "
        "48 hours). 404 while push agents are off or the organisation is unknown; "
        "403 for a suspended organisation."
    ),
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def create_push_agent_pairing_code(
    *,
    session: SessionDep,
    admin: PairingCodeIssuer,
    body: PushAgentPairingCodeCreate,
) -> Any:
    push_agents.require_enabled()
    row, code = await push_agents.create_pairing_code(
        session,
        admin,
        organisation_id=body.organisation_id,
        label=body.label,
        purpose=body.purpose,
        binding_id=body.binding_id,
        expires_in_minutes=body.expires_in_minutes,
    )
    await session.commit()
    return PushAgentPairingCodeCreated(
        id=row.id,
        organisation_id=row.organisation_id,
        label=row.label,
        purpose=body.purpose,
        binding_id=row.binding_id,
        created_by_user_id=row.created_by_user_id,
        code=code,
        expires_at=row.expires_at,
        created_at=row.created_at,
    )


@router.get(
    "/admin/push-agents/pairing-codes",
    response_model=PushAgentPairingCodeListPublic,
    status_code=status.HTTP_200_OK,
    summary="List open push agent pairing codes",
    description=(
        "Needs `organisations.push_agents.read`. Lists unused, unexpired codes "
        "that have not been cancelled. Filter with `organisation_id`. "
        "Never returns the code or its hash."
    ),
    responses={**AUTHENTICATED, **FEATURE_OFF},
)
async def list_push_agent_pairing_codes(
    *,
    session: SessionDep,
    _admin: DeviceReader,
    pagination: PaginationDep,
    organisation_id: Annotated[SqlText | None, Query(max_length=100)] = None,
) -> Any:
    push_agents.require_enabled()
    rows, total = await push_agents.list_pairing_codes(
        session,
        organisation_id=organisation_id,
        skip=pagination.skip,
        limit=pagination.limit,
    )
    return PushAgentPairingCodeListPublic(
        data=[
            PushAgentPairingCodePublic.model_validate(row, from_attributes=True)
            for row in rows
        ],
        count=total,
        page=pagination.page,
        size=pagination.size,
    )


@router.post(
    "/admin/push-agents/pairing-codes/{code_id}/cancel",
    response_model=PushAgentPairingCodeCancelled,
    status_code=status.HTTP_200_OK,
    summary="Cancel an unused push agent pairing code",
    description=(
        "Needs `organisations.push_agents.revoke` and a fresh step-up. "
        "Repeating the request returns the first cancellation time. "
        "409 for a used code, 404 for an unknown code or while switched off."
    ),
    responses={**AUTHENTICATED, **NOT_FOUND, **CONFLICT},
)
async def cancel_push_agent_pairing_code(
    *,
    session: SessionDep,
    admin: DeviceRevoker,
    code_id: Annotated[SqlText, Path(max_length=100)],
) -> Any:
    push_agents.require_enabled()
    row = await push_agents.cancel_pairing_code(session, admin, code_id=code_id)
    await session.commit()
    return row


@router.get(
    "/admin/push-agents",
    response_model=PushAgentDeviceListPublic,
    summary="List paired on-site push agents",
    description=(
        "Control plane, needs `organisations.push_agents.read`. Shows each device's "
        "purpose, binding, last heartbeat, last upload and reported backlog. "
        "Filter with `organisation_id`. Never returns a token."
    ),
    responses={**AUTHENTICATED},
)
async def list_push_agent_devices(
    *,
    session: SessionDep,
    _admin: DeviceReader,
    pagination: PaginationDep,
    organisation_id: Annotated[str | None, Query(max_length=100)] = None,
) -> Any:
    rows, total = await push_agents.list_devices(
        session,
        organisation_id=organisation_id,
        skip=pagination.skip,
        limit=pagination.limit,
    )
    return PushAgentDeviceListPublic(
        data=[
            PushAgentDevicePublic.model_validate(r, from_attributes=True) for r in rows
        ],
        count=total,
        page=pagination.page,
        size=pagination.size,
    )


@router.post(
    "/admin/push-agents/{device_id}/revoke",
    response_model=PushAgentDevicePublic,
    summary="Revoke an on-site push agent",
    description=(
        "Control plane, needs `organisations.push_agents.revoke` and a fresh step-up. "
        "The device's next "
        "call is refused (401) and the agent stops. Idempotent. Works whether or not "
        "push agents are switched on."
    ),
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def revoke_push_agent_device(
    *,
    session: SessionDep,
    admin: DeviceRevoker,
    device_id: Annotated[str, Path(max_length=100)],
) -> Any:
    device = await push_agents.revoke_device(session, admin, device_id=device_id)
    await session.commit()
    return device


@router.post(
    "/public/push-agents/pairings",
    response_model=PushAgentPaired,
    status_code=status.HTTP_201_CREATED,
    summary="Pair an on-site push agent with its one-time code",
    description=(
        "No account: the code is the proof. Returns the device token once. Limited to "
        "10 attempts a minute per address. 401 for an unknown code, 409 for a used "
        "one, 410 for an expired or cancelled one, 403 for a suspended organisation. "
        "With `purpose`, `organisation_id` or `binding_id`, 412 for a code that is for "
        "something else. A refusal never spends the code."
    ),
    responses={**PAIRING_RESPONSES, **FEATURE_OFF, **RATE_LIMITED},
)
@limiter.limit(PAIR_LIMIT, key_func=visitor_address)
async def pair_push_agent(
    *,
    request: Request,
    session: SessionDep,
    body: PushAgentPairingRequest,
) -> Any:
    del request  # slowapi reads it from the signature to key the limit
    push_agents.require_enabled()
    device, token = await push_agents.pair(
        session,
        code=body.code,
        agent_version=body.agent_version,
        purpose=body.purpose,
        organisation_id=body.organisation_id,
        binding_id=body.binding_id,
    )
    await session.commit()
    return PushAgentPaired(
        device_id=device.id,
        organisation_id=device.organisation_id,
        label=device.label,
        purpose=PushAgentPurpose(device.purpose) if device.purpose else None,
        binding_id=device.binding_id,
        device_token=token,
        expires_at=device.expires_at,
        heartbeat_interval_seconds=push_agents.HEARTBEAT_INTERVAL_SECONDS,
    )


@router.post(
    "/public/push-agents/heartbeats",
    response_model=PushAgentHeartbeatPublic,
    summary="Report that an on-site push agent is alive",
    description=(
        "Authenticated with `Authorization: Bearer bdt_...` (the device token from "
        "pairing, not a user session). Send one every `heartbeat_interval_seconds`. "
        "Omit either backlog field to keep its last value or send null to clear it. "
        "A 401 means the device was revoked or expired: stop and wait to be paired "
        "again. Limited to 120 a minute per address, counted before the token is "
        "checked (so bad tokens count too), and 6 a minute per device; 429 past "
        "either."
    ),
    responses={**DEVICE_RESPONSES, **FEATURE_OFF, **RATE_LIMITED},
)
async def push_agent_heartbeat(
    *,
    request: Request,
    session: SessionDep,
    device: CurrentDevice,
    body: PushAgentHeartbeatRequest,
) -> Any:
    received_at = request.state.received_at
    await push_agents.record_heartbeat(session, device, body, received_at)
    await session.commit()
    return PushAgentHeartbeatPublic(
        device_id=device.id,
        organisation_id=device.organisation_id,
        received_at=received_at,
        heartbeat_interval_seconds=push_agents.HEARTBEAT_INTERVAL_SECONDS,
    )
