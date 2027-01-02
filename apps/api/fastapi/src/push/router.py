from fastapi import APIRouter, Request, status
from sqlalchemy import delete, update

from src.dependencies import (
    CurrentUser,
    SessionDep,
    TokenDep,
    require_live_token_session,
)
from src.exceptions import AppException
from src.openapi_responses import BAD_REQUEST
from src.rate_limit import limiter

from . import service, staff
from .config import push_settings
from .models import StaffDevice
from .schemas import (
    DeviceEndpoint,
    DeviceStatus,
    DeviceSubscription,
    PushAccepted,
    PushSubscribeRequest,
    PushUnsubscribeRequest,
    VapidPublicKey,
)

router = APIRouter(prefix="/push", tags=["push"])


@router.get(
    "/vapid-public-key",
    response_model=VapidPublicKey,
    summary="Get the Web Push public key",
    description=(
        "Returns the VAPID public key a browser needs to subscribe, or "
        "`enabled: false` when browser notifications are not configured."
    ),
)
@limiter.limit("60/minute")
async def vapid_public_key(*, request: Request) -> VapidPublicKey:
    _ = request
    if not push_settings.enabled:
        return VapidPublicKey(enabled=False)
    return VapidPublicKey(
        enabled=True, public_key=push_settings.WEBPUSH_VAPID_PUBLIC_KEY
    )


@router.post(
    "/subscriptions",
    response_model=PushAccepted,
    status_code=status.HTTP_201_CREATED,
    summary="Subscribe a browser to push alerts",
    description=(
        "Stores a browser PushSubscription for the list. Public and "
        "browser-origin only; the endpoint must belong to a known push service."
    ),
    responses={**BAD_REQUEST, 503: {"description": "Browser push is not configured"}},
)
@limiter.limit("10/minute")
async def subscribe(
    *, request: Request, session: SessionDep, body: PushSubscribeRequest
) -> PushAccepted:
    _ = request
    await service.subscribe(session=session, body=body)
    return PushAccepted(message=service.SUBSCRIBED_MESSAGE)


@router.delete(
    "/subscriptions",
    response_model=PushAccepted,
    summary="Unsubscribe a browser from push alerts",
    description="Removes the browser's subscription by endpoint. Unknown endpoints succeed.",
    responses={**BAD_REQUEST},
)
@limiter.limit("10/minute")
async def unsubscribe(
    *, request: Request, session: SessionDep, body: PushUnsubscribeRequest
) -> PushAccepted:
    _ = request
    await service.unsubscribe(session=session, endpoint=body.endpoint)
    return PushAccepted(message=service.UNSUBSCRIBED_MESSAGE)


@router.post(
    "/me/subscriptions", status_code=201, summary="Turn on alerts on this browser"
)
@limiter.limit("10/minute")
async def subscribe_staff_device(
    *,
    request: Request,
    session: SessionDep,
    current_user: CurrentUser,
    token: TokenDep,
    body: DeviceSubscription,
) -> PushAccepted:
    _ = request
    login = await require_live_token_session(session, token)
    if login is None or login.browser_id is None:
        raise AppException("Sign in again to turn on alerts.", 401)
    await staff.subscribe(session, current_user.id, login.browser_id, body)
    return PushAccepted(message=service.SUBSCRIBED_MESSAGE)


@router.post("/me/subscriptions/status", summary="Check this browser's alerts")
@limiter.limit("10/minute")
async def staff_device_status(
    *,
    request: Request,
    session: SessionDep,
    current_user: CurrentUser,
    token: TokenDep,
    body: DeviceEndpoint,
) -> DeviceStatus:
    """Carry this account's existing choice for the endpoint over to its current
    browser sign-in. An endpoint belonging to anyone else is left alone and
    answers off, just like an unknown endpoint."""
    _ = request
    login = await require_live_token_session(session, token)
    if login is None or login.browser_id is None or not push_settings.enabled:
        return DeviceStatus(enabled=False)
    device = await session.scalar(
        update(StaffDevice)
        .where(
            StaffDevice.user_id == current_user.id,
            StaffDevice.endpoint == body.endpoint,
        )
        .values(browser_id=login.browser_id)
        .returning(StaffDevice.id)
    )
    await session.commit()
    return DeviceStatus(enabled=device is not None)


@router.delete("/me/subscriptions", summary="Turn off alerts on this browser")
@limiter.limit("10/minute")
async def unsubscribe_staff_device(
    *,
    request: Request,
    session: SessionDep,
    current_user: CurrentUser,
    body: DeviceEndpoint,
) -> PushAccepted:
    _ = request
    await session.execute(
        delete(StaffDevice).where(
            StaffDevice.user_id == current_user.id,
            StaffDevice.endpoint == body.endpoint,
        )
    )
    await session.commit()
    return PushAccepted(message=service.UNSUBSCRIBED_MESSAGE)
