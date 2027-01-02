"""Web Push subscriptions: store, remove, and send to one browser."""

import json
import logging
import uuid
from dataclasses import dataclass
from typing import Any, Literal

import requests
from fastapi.concurrency import run_in_threadpool
from pywebpush import WebPushException, webpush
from sqlalchemy import delete, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from src import recipients
from src.exceptions import AppException
from src.utils.datetime import utc_now

from .config import push_settings
from .models import PushSubscription, StaffDevice
from .schemas import PushSubscribeRequest, endpoint_is_allowed

logger = logging.getLogger(__name__)

SUBSCRIBED_MESSAGE = "Browser notifications are on for this device."
UNSUBSCRIBED_MESSAGE = "Browser notifications are off for this device."
_GONE = frozenset({404, 410})
#: Says nothing about the browser, like a 5xx: our keys are refused, or the service
#: is busy.
_NOT_THE_BROWSER = frozenset({401, 403, 408, 429})
_SEND_TIMEOUT_SECONDS = 10
#: The most one browser can take: connecting and the answer each time out.
SEND_BUDGET_SECONDS = 2 * _SEND_TIMEOUT_SECONDS
_TTL_SECONDS = 3600


class PushDisabledError(AppException):
    def __init__(self) -> None:
        super().__init__("Browser notifications are not available.", 503)


async def subscribe(*, session: AsyncSession, body: PushSubscribeRequest) -> None:
    if not push_settings.enabled:
        raise PushDisabledError()
    values = {
        "p256dh": body.keys.p256dh,
        "auth": body.keys.auth,
        "failure_count": 0,
    }
    await session.execute(
        pg_insert(PushSubscription)
        .values(
            id=uuid.uuid4(),
            list_key=body.list_key,
            endpoint=body.endpoint,
            created_at=utc_now(),
            **values,
        )
        .on_conflict_do_update(
            constraint="push_subscription_list_key_endpoint_key", set_=values
        )
    )
    await session.commit()


async def unsubscribe(*, session: AsyncSession, endpoint: str) -> None:
    """Remove the browser everywhere; unknown endpoints are not an error."""
    await session.execute(
        delete(PushSubscription).where(PushSubscription.endpoint == endpoint)
    )
    await session.commit()


@dataclass(frozen=True, repr=False)
class PushTarget:
    """One browser as plain values, so a send needs no open transaction. Without a
    ``repr``, because it holds the endpoint and the keys."""

    id: uuid.UUID
    endpoint: str
    p256dh: str
    auth: str


async def list_subscription_ids(
    *, session: AsyncSession, list_key: str
) -> list[uuid.UUID]:
    ids = await session.scalars(
        select(PushSubscription.id)
        .where(PushSubscription.list_key == list_key)
        .order_by(PushSubscription.created_at, PushSubscription.id)
    )
    return list(ids)


async def get_target(
    *, session: AsyncSession, subscription_id: uuid.UUID
) -> PushTarget | None:
    """The browser as it is now, or None when it ended its subscription."""
    result = await session.execute(
        select(
            PushSubscription.id,
            PushSubscription.endpoint,
            PushSubscription.p256dh,
            PushSubscription.auth,
        ).where(PushSubscription.id == subscription_id)
    )
    row = result.one_or_none()
    return PushTarget(*row) if row else None


@dataclass(frozen=True)
class SendOutcome:
    ok: bool
    gone: bool = False
    #: The failure counts against this browser. False when it says nothing about it:
    #: the push service was slow, busy or down, or refused our keys.
    counts: bool = False
    #: No answer came: counted only against a browser that never had a message.
    unreached: bool = False
    error: str | None = None
    held: bool = False


class NoRedirectSession(requests.Session):
    """A requests session that never follows a redirect (#2389).

    pywebpush posts with ``requests``, which follows 3xx answers by default. A
    push service answers a send directly, and a redirect could point the worker
    at any host (server-side request forgery), so the 3xx answer is returned
    as it is and pywebpush reports it as a failed send."""

    def request(
        self, method: str, url: str | bytes, *args: Any, **kwargs: Any
    ) -> requests.Response:
        kwargs["allow_redirects"] = False
        return super().request(method, url, *args, **kwargs)


def _send_blocking(
    subscription: PushTarget | PushSubscription, payload: dict[str, str]
) -> SendOutcome:
    private = push_settings.WEBPUSH_VAPID_PRIVATE_KEY
    if not (push_settings.enabled and private):
        return SendOutcome(ok=False, error="web push not configured")
    if not endpoint_is_allowed(subscription.endpoint):
        # Rows are checked when saved through the API schema; this guards rows
        # written any other way (a script, a migration, a future endpoint).
        # "gone" makes record_outcome delete the row. Never log the endpoint.
        logger.warning(
            "Push subscription %s is not on a known push service; removing it",
            subscription.id,
        )
        return SendOutcome(
            ok=False, gone=True, error="endpoint not on the push service allowlist"
        )
    try:
        with NoRedirectSession() as http:
            webpush(
                subscription_info={
                    "endpoint": subscription.endpoint,
                    "keys": {"p256dh": subscription.p256dh, "auth": subscription.auth},
                },
                data=json.dumps(payload),
                vapid_private_key=private.get_secret_value(),
                # webpush() adds the audience to this dict, so never share one.
                vapid_claims={"sub": push_settings.WEBPUSH_CONTACT},
                ttl=_TTL_SECONDS,
                timeout=_SEND_TIMEOUT_SECONDS,
                requests_session=http,
            )
    except WebPushException as exc:
        status = getattr(exc.response, "status_code", None)
        if status in _GONE:
            return SendOutcome(ok=False, gone=True, error=f"HTTP {status}")
        passing = status is not None and (status in _NOT_THE_BROWSER or status >= 500)
        return SendOutcome(
            ok=False,
            counts=not passing,
            error=f"HTTP {status}" if status else "failed",
        )
    except (requests.Timeout, TimeoutError) as exc:
        return SendOutcome(ok=False, error=type(exc).__name__)
    except OSError as exc:
        # Refused, dropped, no name or broken off. Made-up addresses end here too.
        return SendOutcome(
            ok=False, counts=True, unreached=True, error=type(exc).__name__
        )
    except (ValueError, TypeError, KeyError) as exc:
        # Keys that cannot be used.
        return SendOutcome(ok=False, counts=True, error=type(exc).__name__)
    return SendOutcome(ok=True)


async def send(
    subscription: PushTarget | PushSubscription, payload: dict[str, str]
) -> SendOutcome:
    """Send one notification; the outcome says what happened."""
    if recipients.held("push"):
        return SendOutcome(ok=False, held=True, error=recipients.HELD)
    return await run_in_threadpool(_send_blocking, subscription, payload)


async def record_outcome(
    *,
    session: AsyncSession,
    subscription: PushTarget,
    outcome: SendOutcome,
    table: type[PushSubscription] | type[StaffDevice] = PushSubscription,
) -> Literal["sent", "removed", "failed", "held"]:
    """Update delivery state, only while the browser still has the keys the send
    used. A browser that renewed them during the send counts as failed, so the retry
    reaches it with the new keys; one that ended its subscription counts as removed.
    A failure that does not count never removes a browser. A held send changes
    nothing. The caller commits."""
    if outcome.held:
        return "held"
    target = (
        table.id == subscription.id,
        table.p256dh == subscription.p256dh,
        table.auth == subscription.auth,
    )
    if outcome.ok:
        reached = await session.scalar(
            update(table)
            .where(*target)
            .values(last_success_at=utc_now(), failure_count=0)
            .returning(table.id)
        )
        if reached is not None:
            return "sent"
        return await _changed_during_the_send(session, subscription.id, table)
    if not outcome.gone:
        counts = outcome.counts
        if counts and outcome.unreached:
            # A browser that has had a message is real: the network is not its fault.
            had_one = select(table.last_success_at).where(*target)
            counts = await session.scalar(had_one) is None
        count = await session.scalar(
            update(table)
            .where(*target)
            .values(failure_count=table.failure_count + int(counts))
            .returning(table.failure_count)
        )
        if count is None:
            return await _changed_during_the_send(session, subscription.id, table)
        if not counts or count < push_settings.WEBPUSH_MAX_FAILURES:
            return "failed"
    removed = await session.scalar(delete(table).where(*target).returning(table.id))
    if removed is not None:
        return "removed"
    return await _changed_during_the_send(session, subscription.id, table)


async def _changed_during_the_send(
    session: AsyncSession,
    subscription_id: uuid.UUID,
    table: type[PushSubscription] | type[StaffDevice],
) -> Literal["removed", "failed"]:
    """No row has the keys the send used: were they renewed, or is the browser gone?"""
    found = await session.scalar(select(table.id).where(table.id == subscription_id))
    return "removed" if found is None else "failed"
