"""Signed delivery of webhook events and the ``webhook.deliver`` outbox handler.

Request: ``POST`` JSON ``{id, type, created_at, organisation_id, data}`` with
``Barrels-Signature: t=<unix>,v1=<hmac-sha256 of "t.body">``, ``Barrels-Event-Id``
and ``Barrels-Event-Type``; 10 second timeout; redirects are never followed.
Every attempt resolves the host again, requires public addresses only and connects
to the address it validated (the hostname still travels as ``Host`` and TLS server
name), so DNS rebinding cannot steer a delivery to an internal address.

Outcomes: 2xx succeeds. 410 disables the endpoint. Anything else is a failed
attempt: the handler records it and raises ``WebhookDeliveryError`` so the outbox
backs off (60 s doubling to 1 h, dead after ``outbox.MAX_ATTEMPTS``). After
``service.AUTO_DISABLE_AFTER`` failed attempts in a row across deliveries the
endpoint is disabled and its owners and admins are emailed.

Failure bookkeeping is committed before raising, because the outbox rolls the
handler's transaction back on an exception. Neither logs nor ``last_error`` hold
response bodies, payloads or secrets.
"""

import json
import logging
import time
from dataclasses import dataclass
from datetime import timedelta

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox, recipients
from src.utils import secret_box
from src.utils.datetime import utc_now
from src.utils.retry_state import RetryTable, is_exhausted
from src.utils.signing import sign_timestamped
from src.webhooks_out import pinned_post

from . import events, service, ssrf
from .exceptions import WebhookDeliveryError
from .models import DeliveryStatus, EndpointStatus, WebhookDelivery, WebhookEndpoint

logger = logging.getLogger(__name__)

# A delivery is pending until its first attempt, then failed while retries remain.
# Succeeded and dead are final. Disabling an endpoint kills a waiting delivery.
STATUS_MOVES: RetryTable[DeliveryStatus] = RetryTable(
    {
        DeliveryStatus.PENDING: frozenset(
            {DeliveryStatus.SUCCEEDED, DeliveryStatus.FAILED, DeliveryStatus.DEAD}
        ),
        DeliveryStatus.FAILED: frozenset(
            {DeliveryStatus.SUCCEEDED, DeliveryStatus.FAILED, DeliveryStatus.DEAD}
        ),
        DeliveryStatus.SUCCEEDED: frozenset(),
        DeliveryStatus.DEAD: frozenset(),
    }
)


def _set_status(delivery: WebhookDelivery, status: DeliveryStatus) -> None:
    STATUS_MOVES.require(delivery.status, status)
    delivery.status = status.value


TIMEOUT_SECONDS = pinned_post.TIMEOUT_SECONDS
USER_AGENT = "Barrels-Webhooks/1"
_ERROR_LENGTH = 300


@dataclass(frozen=True)
class SendResult:
    response_status: int | None = None
    error: str | None = None

    @property
    def ok(self) -> bool:
        return self.response_status is not None and 200 <= self.response_status < 300


def build_body(
    *,
    event_id: str,
    event_type: str,
    created_at: str,
    organisation_id: str,
    data: dict[str, object],
) -> bytes:
    return json.dumps(
        {
            "id": event_id,
            "type": event_type,
            "created_at": created_at,
            "organisation_id": organisation_id,
            "data": data,
        },
        separators=(",", ":"),
        sort_keys=True,
    ).encode()


#: Client-level timeout (AGENTS.md: 10 s); ``pinned_post`` also sets it per request.
DELIVERY_TIMEOUT = httpx.Timeout(connect=5.0, read=10.0, write=10.0, pool=5.0)


def _client() -> httpx.AsyncClient:
    """One client per delivery; tests replace this to inject a mock transport."""
    return httpx.AsyncClient(
        follow_redirects=False, trust_env=False, timeout=DELIVERY_TIMEOUT
    )


async def send(
    *,
    url: str,
    secret: str,
    body: bytes,
    event_id: str,
    event_type: str,
) -> SendResult:
    """One signed POST. Never raises for network or guard failures."""
    if recipients.held("webhook"):
        return SendResult(error=recipients.HELD)
    try:
        parts = ssrf.parse_url(url)
        assert parts.hostname is not None
        addresses = await ssrf.public_addresses(parts.hostname)
    except ssrf.UnsafeTargetError as exc:
        return SendResult(error=f"blocked: {exc}"[:_ERROR_LENGTH])
    headers = {
        "Content-Type": "application/json",
        "User-Agent": USER_AGENT,
        "Barrels-Signature": sign_timestamped(secret, body, int(time.time())),
        "Barrels-Event-Id": event_id,
        "Barrels-Event-Type": event_type,
    }
    try:
        async with _client() as client:
            response = await pinned_post.post_pinned(
                client,
                url=url,
                address=addresses[0],
                body=body,
                headers=headers,
            )
    except httpx.TimeoutException:
        return SendResult(error="timeout")
    except httpx.HTTPError as exc:
        return SendResult(error=type(exc).__name__)
    error = None
    if not response.is_success:
        error = (
            "redirect not followed"
            if response.is_redirect
            else f"HTTP {response.status_code}"
        )
    return SendResult(response_status=response.status_code, error=error)


async def send_ping(
    endpoint: WebhookEndpoint, *, secret: str
) -> tuple[SendResult, int]:
    """Synchronous test delivery through the same signer. Returns the result and
    the elapsed milliseconds. Does not touch failure counters."""
    event_id = "evt_ping"
    body = build_body(
        event_id=event_id,
        event_type=events.PING,
        created_at=utc_now().isoformat(timespec="seconds") + "Z",
        organisation_id=endpoint.organisation_id,
        data=events.validated_data(events.PING, {}),
    )
    started = time.monotonic()
    result = await send(
        url=endpoint.url,
        secret=secret,
        body=body,
        event_id=event_id,
        event_type=events.PING,
    )
    return result, int((time.monotonic() - started) * 1000)


@outbox.handler(service.DELIVER_TOPIC)
async def deliver(session: AsyncSession, message: outbox.OutboxMessage) -> None:
    payload = message.payload
    delivery = await session.scalar(
        select(WebhookDelivery).where(WebhookDelivery.id == payload["delivery_id"])
    )
    endpoint = await session.scalar(
        select(WebhookEndpoint)
        .where(WebhookEndpoint.id == payload["endpoint_id"])
        .with_for_update()
    )
    if delivery is None or endpoint is None:
        return  # endpoint deleted since the event was queued
    if recipients.held("webhook"):
        # The delivery table's only terminal unsent state is DEAD.
        _set_status(delivery, DeliveryStatus.DEAD)
        delivery.last_error = recipients.HELD
        delivery.next_attempt_at = None
        return
    now = utc_now()
    if endpoint.status != EndpointStatus.ACTIVE.value:
        _set_status(delivery, DeliveryStatus.DEAD)
        delivery.last_error = "endpoint disabled"
        delivery.next_attempt_at = None
        return
    try:
        secret = service.decrypt_secret(endpoint)
    except secret_box.SecretBoxError:
        result = SendResult(error="signing secret cannot be decrypted")
    else:
        body = build_body(
            event_id=payload["event_id"],
            event_type=payload["event_type"],
            created_at=payload["created_at"],
            organisation_id=endpoint.organisation_id,
            data=payload["data"],
        )
        result = await send(
            url=endpoint.url,
            secret=secret,
            body=body,
            event_id=payload["event_id"],
            event_type=payload["event_type"],
        )

    delivery.attempts += 1
    delivery.response_status = result.response_status
    if result.ok:
        _set_status(delivery, DeliveryStatus.SUCCEEDED)
        delivery.last_error = None
        delivery.next_attempt_at = None
        endpoint.consecutive_failures = 0
        return
    delivery.last_error = (result.error or "failed")[:_ERROR_LENGTH]
    if result.response_status == 410:
        _set_status(delivery, DeliveryStatus.DEAD)
        delivery.next_attempt_at = None
        await service.disable_endpoint(
            session, endpoint, reason="The receiver answered 410 Gone"
        )
        return

    endpoint.consecutive_failures += 1
    if endpoint.consecutive_failures >= service.AUTO_DISABLE_AFTER:
        _set_status(delivery, DeliveryStatus.DEAD)
        delivery.next_attempt_at = None
        await service.disable_endpoint(
            session,
            endpoint,
            reason=(
                f"Disabled after {service.AUTO_DISABLE_AFTER} failed deliveries "
                "in a row"
            ),
        )
        return  # finished: nothing more to retry for a disabled endpoint
    error = delivery.last_error
    if is_exhausted(message.attempts + 1, outbox.MAX_ATTEMPTS):
        _set_status(delivery, DeliveryStatus.DEAD)
        delivery.next_attempt_at = None
    else:
        _set_status(delivery, DeliveryStatus.FAILED)
        delivery.next_attempt_at = now + timedelta(
            seconds=outbox.retry_delay_seconds(message.attempts + 1)
        )
    # The outbox rolls back on an exception; keep the failure record.
    await session.commit()
    raise WebhookDeliveryError(error)
