"""On-site push agent routes: pairing, heartbeat and revocation (#1314).

Two zones (ADR-0025):

- ``admin``: a platform administrator makes a one-time pairing code for one
  organisation, lists and cancels unused codes, lists the paired devices with their
  last heartbeat, and revokes a device. One global key per action
  (``organisations.push_agents.*``, declared in ``src/auth/register.py``; ``revoke``
  ends a device or an unused code, because the key that makes codes may not also
  cancel, #3424); making or cancelling a code and revoking a device also need a fresh
  step-up, as API key revocation does.
- ``public``: the agent exchanges the code for its device token, then sends a
  heartbeat every five minutes with ``Authorization: Bearer bdt_...``.

While ``ORG_PUSH_AGENTS_ENABLED`` is off, code creation, pairing and heartbeats
answer 404; listing, cancelling and revoking always work, so a code or a device can be
stopped at any time.
"""

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Path, Query, Request, Security, status
from fastapi.concurrency import run_in_threadpool
from fastapi.security import APIKeyHeader
from limits import parse

from src.auth.models import User
from src.dependencies import (
    CurrentUser,
    SessionDep,
    require_global_permission,
    require_global_permission_step_up,
)
from src.models import ApiError
from src.openapi_responses import (
    AUTHENTICATED,
    NOT_FOUND,
    RateLimitedBody,
    ResponseMap,
)
from src.pagination import PaginationDep
from src.rate_limit import (
    account_address,
    limiter,
    remember_account,
    visitor_address,
)

from . import push_agents
from .exceptions import PushAgentRateLimitedError
from .models import PushAgentDevice
from .schemas import (
    PushAgentDeviceListPublic,
    PushAgentDevicePublic,
    PushAgentHeartbeatPublic,
    PushAgentHeartbeatRequest,
    PushAgentPaired,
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
ADDRESS_LIMIT = parse("120/minute")
#: Per device, counted after the token is accepted, keyed on the device id.
DEVICE_LIMIT = parse("6/minute")

#: Making and cancelling codes, each counted per signed-in administrator: far above
#: any real use, low enough to stop a script.
CODE_WRITE_LIMIT = "20/minute"


async def _count_per_account(request: Request, current_user: CurrentUser) -> None:
    """The route's limit counts the signed-in account, not the console's address."""
    remember_account(request, current_user.id)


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
        "description": "The pairing code has expired or was cancelled",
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
    if not limiter.enabled:
        return True
    if device_id is None:
        return await run_in_threadpool(
            limiter.limiter.hit,
            ADDRESS_LIMIT,
            "push-agent-address",
            visitor_address(request),
        )
    return await run_in_threadpool(
        limiter.limiter.hit, DEVICE_LIMIT, "push-agent-device", device_id
    )


async def _current_device(
    request: Request,
    session: SessionDep,
    authorization: Annotated[str | None, Security(_device_header)],
) -> PushAgentDevice:
    """Switch, address cap, token, device cap: in that order (ADR-0029 pattern)."""
    push_agents.require_enabled()
    if not await _within_limit(request, None):
        raise PushAgentRateLimitedError()
    device = await push_agents.authenticate(session, _token_from_header(authorization))
    if not await _within_limit(request, device.id):
        raise PushAgentRateLimitedError()
    return device


CurrentDevice = Annotated[PushAgentDevice, Depends(_current_device)]


@router.post(
    "/admin/push-agents/pairing-codes",
    response_model=PushAgentPairingCodeCreated,
    status_code=status.HTTP_201_CREATED,
    summary="Make a one-time pairing code for an on-site push agent",
    description=(
        "Control plane, needs `organisations.push_agents.pair` and a fresh step-up. "
        "The code is shown once, works once and expires (default one hour, at most "
        "48 hours). 404 while push agents are off or the organisation is unknown; "
        "403 for a suspended organisation. Limited to 20 a minute per account."
    ),
    responses={**AUTHENTICATED, **NOT_FOUND, **RATE_LIMITED},
    dependencies=[Depends(_count_per_account)],
)
@limiter.limit(CODE_WRITE_LIMIT, key_func=account_address)
async def create_push_agent_pairing_code(
    *,
    request: Request,
    session: SessionDep,
    admin: PairingCodeIssuer,
    body: PushAgentPairingCodeCreate,
) -> Any:
    del request  # slowapi reads it from the signature to key the limit
    push_agents.require_enabled()
    row, code = await push_agents.create_pairing_code(
        session,
        admin,
        organisation_id=body.organisation_id,
        label=body.label,
        expires_in_minutes=body.expires_in_minutes,
    )
    await session.commit()
    return PushAgentPairingCodeCreated(
        id=row.id,
        organisation_id=row.organisation_id,
        label=row.label,
        code=code,
        expires_at=row.expires_at,
        created_at=row.created_at,
    )


@router.get(
    "/admin/push-agents/pairing-codes",
    response_model=PushAgentPairingCodeListPublic,
    summary="List unused pairing codes",
    description=(
        "Control plane, needs `organisations.push_agents.read`. Codes that would "
        "still pair a device, newest first; filter with `organisation_id`. Never "
        "returns a code."
    ),
    responses={**AUTHENTICATED},
)
async def list_push_agent_pairing_codes(
    *,
    session: SessionDep,
    _admin: DeviceReader,
    pagination: PaginationDep,
    organisation_id: Annotated[str | None, Query(max_length=100)] = None,
) -> Any:
    rows, total = await push_agents.list_unused_codes(
        session,
        organisation_id=organisation_id,
        skip=pagination.skip,
        limit=pagination.limit,
    )
    return PushAgentPairingCodeListPublic(
        data=[
            PushAgentPairingCodePublic.model_validate(r, from_attributes=True)
            for r in rows
        ],
        count=total,
        page=pagination.page,
        size=pagination.size,
    )


@router.post(
    "/admin/push-agents/pairing-codes/{code_id}/cancel",
    response_model=PushAgentPairingCodePublic,
    summary="Cancel an unused pairing code",
    description=(
        "Control plane, needs `organisations.push_agents.revoke` and a fresh step-up. "
        "The code stops working at once; a device that tries it gets the answer for "
        "an expired code. 409 once the code has paired a device (revoke the device "
        "instead), 410 when it had already expired or been cancelled. Limited to 20 "
        "a minute per account. Works whether or not push agents are switched on."
    ),
    responses={
        **AUTHENTICATED,
        **NOT_FOUND,
        409: {"model": ApiError, "description": "The code has paired a device"},
        410: {
            "model": ApiError,
            "description": "The code had already expired or been cancelled",
        },
        **RATE_LIMITED,
    },
    dependencies=[Depends(_count_per_account)],
)
@limiter.limit(CODE_WRITE_LIMIT, key_func=account_address)
async def cancel_push_agent_pairing_code(
    *,
    request: Request,
    session: SessionDep,
    admin: DeviceRevoker,
    code_id: Annotated[str, Path(max_length=100)],
) -> Any:
    del request  # slowapi reads it from the signature to key the limit
    pairing = await push_agents.cancel_pairing_code(session, admin, code_id=code_id)
    await session.commit()
    return pairing


@router.get(
    "/admin/push-agents",
    response_model=PushAgentDeviceListPublic,
    summary="List paired on-site push agents",
    description=(
        "Control plane, needs `organisations.push_agents.read`. Shows each device's "
        "last heartbeat; filter with `organisation_id`. Never returns a token."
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
        "one, 410 for an expired or cancelled one, 403 for a suspended organisation (the code is "
        "not spent)."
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
        session, code=body.code, agent_version=body.agent_version
    )
    await session.commit()
    return PushAgentPaired(
        device_id=device.id,
        organisation_id=device.organisation_id,
        label=device.label,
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
        "A 401 means the device was revoked or expired: stop and wait to be paired "
        "again. Limited to 120 a minute per address, counted before the token is "
        "checked (so bad tokens count too), and 6 a minute per device; 429 past "
        "either."
    ),
    responses={**DEVICE_RESPONSES, **FEATURE_OFF, **RATE_LIMITED},
)
async def push_agent_heartbeat(
    *,
    session: SessionDep,
    device: CurrentDevice,
    body: PushAgentHeartbeatRequest,
) -> Any:
    received_at = await push_agents.record_heartbeat(
        session, device, agent_version=body.agent_version
    )
    await session.commit()
    return PushAgentHeartbeatPublic(
        device_id=device.id,
        organisation_id=device.organisation_id,
        received_at=received_at,
        heartbeat_interval_seconds=push_agents.HEARTBEAT_INTERVAL_SECONDS,
    )
