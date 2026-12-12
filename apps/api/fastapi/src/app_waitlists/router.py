"""Notify-me and "now open" routes, moved out of subscriptions (#2998).

The URL prefix and the OpenAPI tag stay ``subscriptions``.
"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Path, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.auth.models import User
from src.dependencies import SessionDep, require_global_permission_step_up
from src.openapi_responses import AUTHENTICATED, BAD_REQUEST, CONFLICT, NOT_FOUND
from src.organisations import sites
from src.rate_limit import limiter
from src.subscriptions import service as subscriptions_service
from src.subscriptions.schemas import SiteSubscribeRequest, SubscribeAccepted
from src.turnstile import require_turnstile

from . import app_open, app_waitlist, service
from .exceptions import AppOpenAlreadyQueuedError, AppOpenNotLaunchedError
from .schemas import AppOpenRequest, AppOpenResult

router = APIRouter(prefix="/subscriptions", tags=["subscriptions"])


@router.post(
    "/public/apps/{app_id}/notify",
    response_model=SubscribeAccepted,
    status_code=status.HTTP_202_ACCEPTED,
    summary="Notify me when a coming-soon app opens",
    description=(
        "Starts a double opt-in sign-up to the notify list of one coming-soon Barrels "
        "app and emails a confirmation link. Only apps the catalogue marks coming soon "
        "are accepted: a live, hidden or unknown `app_id` gets 404. Applies the "
        "store's Turnstile policy. The reply is identical whether or not the address "
        "is already known, suppressed or over its sign-up cap."
    ),
    responses={**BAD_REQUEST, **NOT_FOUND},
)
@limiter.limit("10/minute")
async def notify_when_app_opens(
    *,
    request: Request,
    session: SessionDep,
    app_id: Annotated[str, Path(max_length=40)],
    body: SiteSubscribeRequest,
) -> SubscribeAccepted:
    store = await sites.require_public_site(session, app_waitlist.STORE_SITE_KEY)
    await require_turnstile(
        request, body.turnstile_token, store.turnstile, session=session
    )
    await service.subscribe_to_app_notice(
        session=session, app_id=app_id, email=str(body.email)
    )
    return SubscribeAccepted(message=subscriptions_service.ACCEPTED_MESSAGE)


@router.post(
    "/admin/app-open/{app_id}",
    response_model=AppOpenResult,
    summary="Send the now-open mail for a launched app",
    description=(
        "Needs `app_waitlists.app_open.send` (superusers hold it) and a fresh step-up (ADR-0070). For an app moved to the "
        "launched list, mails each **confirmed** address on its notify list once: "
        "pending, unsubscribed and suppressed addresses are never mailed, and a row "
        "already mailed is never mailed again. `dry_run` (the default) only reports "
        "the counts. Otherwise the run is queued on the outbox and the worker sends it "
        "in paced batches. Every call is audited. 409 when the app is not in the "
        "launched list, or a send for it is still queued."
    ),
    tags=["subscriptions"],
    responses={**AUTHENTICATED, **CONFLICT},
)
async def send_app_open(
    *,
    session: SessionDep,
    admin: Annotated[
        User, Depends(require_global_permission_step_up("app_waitlists.app_open.send"))
    ],
    app_id: Annotated[str, Path(max_length=40)],
    body: AppOpenRequest,
) -> AppOpenResult:
    if app_waitlist.launched_app(app_id) is None:
        raise AppOpenNotLaunchedError()
    counts = await app_open.counts(session, app_id)
    queued = False
    action = "dry_run"
    if not body.dry_run:
        action = "skipped"
        try:
            if counts.to_send:
                await app_open.request_send(
                    session, app_id=app_id, requested_by=admin.id
                )
                queued = True
                action = "queued"
        except AppOpenAlreadyQueuedError:
            action = "refused"
            await _audit_app_open(session, admin.id, app_id, counts, action, body)
            await session.commit()
            raise
    await _audit_app_open(session, admin.id, app_id, counts, action, body)
    await session.commit()
    return AppOpenResult(
        app_id=app_id,
        dry_run=body.dry_run,
        to_send=counts.to_send,
        already_sent=counts.already_sent,
        suppressed=counts.suppressed,
        queued=queued,
    )


async def _audit_app_open(
    session: AsyncSession,
    admin_id: uuid.UUID,
    app_id: str,
    counts: app_open.AppOpenCounts,
    action: str,
    body: AppOpenRequest,
) -> None:
    """Audit entry for every call of the admin action: who, which app, the counts
    and whether it was a dry run. No address is recorded."""
    audit_service.set_actor(session, admin_id)
    await audit_service.record_change(
        session,
        entity_type="subscriptions",
        entity_id=app_id,
        record_type="app_open_send",
        record_id=app_id,
        action=action,
        changes={
            "dry_run": (None, body.dry_run),
            "to_send": (None, counts.to_send),
            "already_sent": (None, counts.already_sent),
            "suppressed": (None, counts.suppressed),
            "set_aside_suppressed": (None, counts.set_aside_suppressed),
            "set_aside_deduped": (None, counts.set_aside_deduped),
        },
    )
