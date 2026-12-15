"""Stripe adapter, TEST MODE ONLY (ADR-0027), over httpx.

No live card rail can ship through this module:

- the secret key must start with ``sk_test_``; anything else (including a live
  ``sk_live_`` or restricted ``rk_live_`` key) is refused with 503 before any
  request is made;
- the webhook secret must be a ``whsec_`` value or the callback is refused (503);
- the adapter is disabled (503) while ``PAYMENTS_STRIPE_SECRET_KEY`` is unset.

Webhook signatures are verified here (HMAC-SHA256 over ``t.payload``, a tolerance
window, constant-time compare). Card data never reaches Barrels: the payer enters
it on Stripe's hosted Checkout page. Nothing personal is sent to Stripe.
"""

import hashlib
import hmac
import json
import logging
import time
import uuid
from collections.abc import AsyncIterator, Callable, Mapping
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from typing import Any

import httpx

from src import provider_health
from src.payments import return_urls
from src.payments.config import PaymentsConfig, payments_settings
from src.payments.connect.config import connect_settings
from src.payments.exceptions import (
    InvalidCallbackError,
    PaymentsConflictError,
    ProviderRequestError,
    ProviderUnavailableError,
)
from src.payments.models import Intent, IntentStatus, ProviderKey
from src.utils.secret_value import secret_value

from .base import (
    EventKind,
    PaymentStart,
    ProviderEvent,
    ProviderRefund,
    ProviderStatus,
    RefundListing,
    RefundResult,
)

logger = logging.getLogger(__name__)

TEST_KEY_PREFIX = "sk_test_"
WHSEC_PREFIX = "whsec_"  # prefix of a Stripe webhook signing key

# Test seam: an httpx transport (e.g. MockTransport) used instead of the network.
_transport: httpx.AsyncBaseTransport | None = None
#: Longest checkout line-item name we send.
_TITLE_MAX = 120
#: Accounts v2 and Account Links v2 are pinned to the Stripe API versions their
#: reference pages show (2026-11-18); a new version is a deliberate change here.
ACCOUNTS_V2_VERSION = "2026-11-18.endive"
ACCOUNT_LINKS_V2_VERSION = "2026-11-18.preview"
#: Longest display name we send for a connected account.
_DISPLAY_NAME_MAX = 120
#: Refunds per page when listing a payment's refunds (Stripe's maximum).
REFUND_PAGE_SIZE = 100
#: Pages read before a listing is reported incomplete (bounds a runaway loop).
REFUND_MAX_PAGES = 20
# Test seam: the clock used for the webhook tolerance window.
_now: Callable[[], float] = time.time


def require_test_key(secret_key: str | None) -> str:
    """Return the key if it is a Stripe TEST secret key, else refuse with 503."""
    if not secret_key:
        raise ProviderUnavailableError("Stripe is not configured")
    if not secret_key.startswith(TEST_KEY_PREFIX):
        logger.error("Refusing a non-test Stripe key: live payments are disabled")
        raise ProviderUnavailableError("Only Stripe test mode is permitted")
    return secret_key


#: Largest timestamp read from a signature header; a longer number is refused
#: before the tolerance arithmetic (an absurd value must be a 400, not a 500).
_MAX_TIMESTAMP = 10**12


def sign_payload(secret: str, timestamp: int, body: bytes) -> str:
    """The ``v1`` signature Stripe computes: HMAC-SHA256 of ``t.payload``."""
    signed = f"{timestamp}.".encode() + body
    return hmac.new(secret.encode(), signed, hashlib.sha256).hexdigest()


def _header(headers: Mapping[str, str], name: str) -> str | None:
    for key, value in headers.items():
        if key.lower() == name:
            return value
    return None


def verify_signature(
    header: str | None,
    body: bytes,
    secret: str,
    *,
    tolerance_seconds: int,
    now: float,
) -> None:
    """Raise ``InvalidCallbackError`` unless ``header`` is a fresh, valid signature."""
    if not header:
        raise InvalidCallbackError()
    timestamp: int | None = None
    candidates: list[str] = []
    for part in header.split(","):
        name, _, value = part.strip().partition("=")
        if name == "t":
            try:
                timestamp = int(value)
            except ValueError:
                raise InvalidCallbackError() from None
            if abs(timestamp) > _MAX_TIMESTAMP:
                raise InvalidCallbackError()
        elif name == "v1":
            candidates.append(value)
    if timestamp is None or not candidates:
        raise InvalidCallbackError()
    if abs(now - timestamp) > tolerance_seconds:
        raise InvalidCallbackError()
    expected = sign_payload(secret, timestamp, body)
    expected_bytes = expected.encode()
    if not any(
        hmac.compare_digest(expected_bytes, candidate.encode())
        for candidate in candidates
    ):
        raise InvalidCallbackError()


def verify_event(
    headers: Mapping[str, str],
    body: bytes,
    secret: str,
    *,
    tolerance_seconds: int,
    now: float,
) -> dict[str, Any]:
    """The one Stripe webhook check: signature, tolerance window, then the JSON object.

    Every Stripe endpoint (platform, Connect, and billing's once it moves, #3800)
    verifies through here; the caller supplies its own endpoint secret and decides
    what the event means. Raises ``InvalidCallbackError`` for a bad or stale
    signature or a body that is not a JSON object.
    """
    verify_signature(
        _header(headers, "stripe-signature"),
        body,
        secret,
        tolerance_seconds=tolerance_seconds,
        now=now,
    )
    try:
        event = json.loads(body)
    except ValueError:
        raise InvalidCallbackError() from None
    if not isinstance(event, dict):
        raise InvalidCallbackError()
    return event


def _intent_uuid(value: object) -> uuid.UUID | None:
    if not isinstance(value, str):
        return None
    try:
        return uuid.UUID(value)
    except ValueError:
        return None


def _str(value: object) -> str | None:
    return value if isinstance(value, str) and value else None


def _int(value: object) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def _currency(value: object) -> str | None:
    return value.upper() if isinstance(value, str) and len(value) == 3 else None


def _refund_object(item: object) -> ProviderRefund | None:
    """One Stripe Refund object in the core's vocabulary, or None if unusable."""
    if not isinstance(item, dict):
        return None
    amount = _int(item.get("amount"))
    status = _str(item.get("status"))
    if amount is None or status is None:
        return None
    metadata = item.get("metadata")
    metadata = metadata if isinstance(metadata, dict) else {}
    return ProviderRefund(
        provider_ref=_str(item.get("id")),
        amount_minor=amount,
        status=status,
        refund_id=_intent_uuid(metadata.get("refund_id")),
        requested_full_balance=metadata.get("requested_full_balance") == "true",
    )


#: The refund events a webhook endpoint must subscribe to (with ``charge.refunded``).
REFUND_EVENT_TYPES = frozenset({"refund.created", "refund.updated", "refund.failed"})


def _listed_refunds(listing: object) -> tuple[tuple[ProviderRefund, ...], bool]:
    """The refunds a ``charge.refunded`` event lists, and whether that list is
    complete. Stripe lists refunds on a charge only when they are expanded, and
    webhook payloads are not expanded, so a missing list is incomplete: the core
    must not infer the refunds from the total. ``has_more`` marks a partial list."""
    if not isinstance(listing, dict) or not isinstance(listing.get("data"), list):
        return (), False
    refunds = tuple(
        refund
        for refund in (_refund_object(item) for item in listing["data"])
        if refund is not None
    )
    return refunds, listing.get("has_more") is not True


def _echoes(intent: Intent, item: object) -> bool:
    """True when a listed refund is about this payment: its ``payment_intent`` is the
    intent's provider payment and its currency the intent's. Anything else is
    logged and left out of the listing, so it is never reconciled onto this payment."""
    if not isinstance(item, dict):
        return False
    payment = item.get("payment_intent")
    if isinstance(payment, dict):
        payment = payment.get("id")
    same_payment = payment == intent.provider_payment_ref
    same_currency = _currency(item.get("currency")) == intent.currency.upper()
    if same_payment and same_currency:
        return True
    logger.warning(
        "Stripe listed a refund for another payment or currency; skipped",
        extra={
            "intent_id": str(intent.id),
            "refund_ref": _str(item.get("id")),
            "payment_matches": same_payment,
            "currency_matches": same_currency,
        },
    )
    return False


def normalise_event(event: dict[str, Any]) -> ProviderEvent:
    """Map a verified Stripe event to the core's vocabulary."""
    event_id = _str(event.get("id"))
    event_type = _str(event.get("type"))
    data = event.get("data")
    obj = data.get("object") if isinstance(data, dict) else None
    if event_id is None or event_type is None or not isinstance(obj, dict):
        raise InvalidCallbackError()
    metadata = obj.get("metadata")
    metadata = metadata if isinstance(metadata, dict) else {}
    key = ProviderKey.STRIPE.value

    if event_type == "checkout.session.completed":
        if obj.get("payment_status") != "paid":
            return ProviderEvent(
                provider=key, event_id=event_id, kind=EventKind.IGNORED
            )
        return ProviderEvent(
            provider=key,
            event_id=event_id,
            kind=EventKind.PAYMENT_SUCCEEDED,
            intent_id=_intent_uuid(
                metadata.get("intent_id") or obj.get("client_reference_id")
            ),
            provider_ref=_str(obj.get("id")),
            payment_ref=_str(obj.get("payment_intent")),
            amount_minor=_int(obj.get("amount_total")),
            currency=_currency(obj.get("currency")),
        )
    if event_type == "payment_intent.payment_failed":
        error = obj.get("last_payment_error")
        code = _str(error.get("code")) if isinstance(error, dict) else None
        return ProviderEvent(
            provider=key,
            event_id=event_id,
            kind=EventKind.PAYMENT_FAILED,
            intent_id=_intent_uuid(metadata.get("intent_id")),
            payment_ref=_str(obj.get("id")),
            failure_code=code,
        )
    if event_type in REFUND_EVENT_TYPES:
        # The event's object is the refund itself, with our refund id in metadata.
        listed = _refund_object(obj)
        return ProviderEvent(
            provider=key,
            event_id=event_id,
            kind=EventKind.REFUND_REPORTED,
            intent_id=_intent_uuid(metadata.get("intent_id")),
            payment_ref=_str(obj.get("payment_intent")),
            refunds=(listed,) if listed is not None else (),
        )
    if event_type == "charge.refunded":
        refunds, complete = _listed_refunds(obj.get("refunds"))
        return ProviderEvent(
            provider=key,
            event_id=event_id,
            kind=EventKind.REFUNDED,
            intent_id=_intent_uuid(metadata.get("intent_id")),
            payment_ref=_str(obj.get("payment_intent")),
            amount_minor=_int(obj.get("amount")),
            currency=_currency(obj.get("currency")),
            refunded_total_minor=_int(obj.get("amount_refunded")),
            refunds=refunds,
            refunds_complete=complete,
            refunds_listed=isinstance(obj.get("refunds"), dict)
            and isinstance(obj["refunds"].get("data"), list),
        )
    return ProviderEvent(provider=key, event_id=event_id, kind=EventKind.IGNORED)


def _is_idempotency_error(response: httpx.Response) -> bool:
    try:
        body = response.json()
    except ValueError:
        return False
    error = body.get("error") if isinstance(body, dict) else None
    return isinstance(error, dict) and error.get("type") == "idempotency_error"


class StripeProvider:
    key = ProviderKey.STRIPE.value
    refund_api = True

    def __init__(self, config: PaymentsConfig | None = None) -> None:
        self._config = config or payments_settings
        # Refuses a missing or non-test key before anything can be sent.
        self._secret_key = require_test_key(
            secret_value(self._config.STRIPE_SECRET_KEY)
        )
        #: Set inside ``batch()``: one HTTP client for every request in the block.
        self._client: httpx.AsyncClient | None = None

    # --- HTTP ------------------------------------------------------------------

    async def _request(
        self,
        method: str,
        path: str,
        *,
        data: dict[str, str] | None = None,
        params: dict[str, str] | None = None,
        idempotency_key: str | None = None,
        account: str | None = None,
        json_body: dict[str, Any] | None = None,
        api_version: str | None = None,
    ) -> dict[str, Any]:
        """One Stripe call. ``account`` sends ``Stripe-Account`` (a direct charge or
        a read on a connected account); ``json_body`` sends a JSON body (Accounts v2
        and Account Links v2); ``api_version`` pins a ``Stripe-Version``."""
        headers = {"Authorization": f"Bearer {self._secret_key}"}
        if idempotency_key:
            headers["Idempotency-Key"] = idempotency_key
        if account:
            headers["Stripe-Account"] = account
        if api_version:
            headers["Stripe-Version"] = api_version
        try:
            if self._client is not None:
                response = await self._client.request(
                    method,
                    path,
                    data=data,
                    params=params,
                    json=json_body,
                    headers=headers,
                )
            else:
                async with self._new_client() as client:
                    response = await client.request(
                        method,
                        path,
                        data=data,
                        params=params,
                        json=json_body,
                        headers=headers,
                    )
        except httpx.HTTPError as exc:
            provider_health.record_failure("stripe", "request", exc)
            raise ProviderRequestError() from None
        if response.status_code >= 400:
            # 5xx and 429 are provider trouble; other 4xx are our request's fault.
            if response.status_code >= 500 or response.status_code == 429:
                provider_health.record_failure(
                    "stripe", "request", f"HTTP_{response.status_code}"
                )
            else:
                logger.warning(
                    "Stripe rejected a request",
                    extra={"path": path, "status_code": response.status_code},
                )
                if _is_idempotency_error(response):
                    # The key was used before with other parameters (#2293).
                    raise PaymentsConflictError(
                        "This request was already sent with different details; "
                        "start again with a new Idempotency-Key"
                    )
            raise ProviderRequestError()
        try:
            body = response.json()
        except ValueError:
            provider_health.record_failure("stripe", "request", "InvalidJSON")
            raise ProviderRequestError() from None
        if not isinstance(body, dict):
            provider_health.record_failure("stripe", "request", "UnexpectedBody")
            raise ProviderRequestError()
        provider_health.record_success("stripe", "request")
        return body

    def _new_client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            base_url=self._config.STRIPE_API_BASE,
            timeout=self._config.REQUEST_TIMEOUT_SECONDS,
            transport=_transport,
        )

    @asynccontextmanager
    async def batch(self) -> AsyncIterator[None]:
        """Send every request made inside the block over one HTTP client (one
        connection pool), as a batch job does. Outside it each request opens its own."""
        async with self._new_client() as client:
            self._client = client
            try:
                yield
            finally:
                self._client = None

    # --- PaymentProvider -------------------------------------------------------

    async def create_payment(
        self,
        intent: Intent,
        /,
        *,
        title: str | None = None,
        expires_at: datetime | None = None,
    ) -> PaymentStart:
        address = return_urls.resolve(
            intent.source_type, intent.source_id, self._config
        )
        if address is None:
            raise ProviderUnavailableError("Stripe return URLs are not configured")
        intent_id = str(intent.id)
        data = {
            "mode": "payment",
            "client_reference_id": intent_id,
            "success_url": address.success_url,
            "cancel_url": address.cancel_url,
            "metadata[intent_id]": intent_id,
            "payment_intent_data[metadata][intent_id]": intent_id,
            "line_items[0][quantity]": "1",
            "line_items[0][price_data][currency]": intent.currency.lower(),
            "line_items[0][price_data][unit_amount]": str(intent.amount_minor),
            "line_items[0][price_data][product_data][name]": (title or "").strip()[
                :_TITLE_MAX
            ]
            or intent.source_type,
        }
        if expires_at is not None:
            # A checkout the customer cannot pay after the booking's hold ends. Stripe
            # takes Unix seconds, at least 30 minutes and at most 24 hours ahead.
            data["expires_at"] = str(int(expires_at.replace(tzinfo=UTC).timestamp()))
        if intent.connected_account_id:
            # Direct charge (ADR-0027, Connect): the Checkout Session lives on the
            # business's account, and the platform fee is taken from that charge.
            fee = intent.application_fee_minor or 0
            if fee > 0:
                data["payment_intent_data[application_fee_amount]"] = str(fee)
        body = await self._request(
            "POST",
            "/v1/checkout/sessions",
            data=data,
            idempotency_key=f"intent-{intent_id}",
            account=intent.connected_account_id,
        )
        session_id = _str(body.get("id"))
        url = _str(body.get("url"))
        if session_id is None or url is None:
            raise ProviderRequestError()
        return PaymentStart(provider_ref=session_id, checkout_url=url)

    def verify_callback(self, headers: Mapping[str, str], body: bytes) -> ProviderEvent:
        secret = secret_value(self._config.STRIPE_WEBHOOK_SECRET)
        if not secret or not secret.startswith(WHSEC_PREFIX):
            logger.error("Stripe webhook secret is missing or malformed")
            raise ProviderUnavailableError("Stripe webhooks are not configured")
        event = verify_event(
            headers,
            body,
            secret,
            tolerance_seconds=self._config.WEBHOOK_TOLERANCE_SECONDS,
            now=_now(),
        )
        return normalise_event(event)

    async def refund(
        self,
        intent: Intent,
        amount_minor: int,
        refund_id: uuid.UUID,
        *,
        requested_full_balance: bool = False,
    ) -> RefundResult:
        if not intent.provider_payment_ref:
            raise ProviderRequestError("The payment has not been captured")
        data = {
            "payment_intent": intent.provider_payment_ref,
            "amount": str(amount_minor),
            "metadata[refund_id]": str(refund_id),
            "metadata[intent_id]": str(intent.id),
            # Always sent, true or false: the exact request shape release v1.17.0
            # sends, so a replay of one of its refunds under `refund-<id>` carries
            # identical parameters (#2293).
            "metadata[requested_full_balance]": (
                "true" if requested_full_balance else "false"
            ),
        }
        if intent.connected_account_id:
            # The refund belongs to the business's account; the platform fee is
            # refunded only when the owner's setting says so (default: kept).
            data["refund_application_fee"] = (
                "true" if connect_settings.CONNECT_REFUND_APPLICATION_FEE else "false"
            )
        body = await self._request(
            "POST",
            "/v1/refunds",
            data=data,
            idempotency_key=f"refund-{refund_id}",
            account=intent.connected_account_id,
        )
        status = _str(body.get("status"))
        if status in {"failed", "canceled"}:
            raise ProviderRequestError("The provider could not refund this payment")
        return RefundResult(
            provider_ref=_str(body.get("id")),
            status="succeeded" if status == "succeeded" else "pending",
        )

    async def fetch_status(self, intent: Intent) -> ProviderStatus:
        if not intent.provider_ref:
            return ProviderStatus(status=intent.status)
        body = await self._request(
            "GET",
            f"/v1/checkout/sessions/{intent.provider_ref}",
            account=intent.connected_account_id,
        )
        if body.get("payment_status") == "paid":
            return ProviderStatus(status=IntentStatus.SUCCEEDED.value)
        if body.get("status") == "expired":
            return ProviderStatus(status=IntentStatus.CANCELLED.value)
        return ProviderStatus(status=IntentStatus.REQUIRES_PAYMENT.value)

    async def list_refunds(
        self, intent: Intent, *, stop: Callable[[], bool] | None = None
    ) -> RefundListing:
        """Every refund Stripe holds for the payment, newest first, following
        ``has_more`` page by page. A refund of this payment that cannot be read (no
        amount or status) marks the listing incomplete: it may be ours, so a caller must
        not conclude that it is absent. Stops after ``REFUND_MAX_PAGES`` pages, or when
        ``stop()`` is true before a further page (a caller's time budget), and reports
        the listing incomplete."""
        if not intent.provider_payment_ref:
            return RefundListing(refunds=())
        refunds: list[ProviderRefund] = []
        complete = True
        params = {
            "payment_intent": intent.provider_payment_ref,
            "limit": str(REFUND_PAGE_SIZE),
        }
        for _ in range(REFUND_MAX_PAGES):
            body = await self._request(
                "GET",
                "/v1/refunds",
                params=params,
                account=intent.connected_account_id,
            )
            data = body.get("data")
            if not isinstance(data, list):
                raise ProviderRequestError()
            for item in data:
                if not _echoes(intent, item):
                    continue
                refund = _refund_object(item)
                if refund is None:
                    complete = False
                    logger.error(
                        "Stripe listed an unreadable refund of this payment",
                        extra={"intent_id": str(intent.id)},
                    )
                else:
                    refunds.append(refund)
            if body.get("has_more") is not True:
                return RefundListing(refunds=tuple(refunds), complete=complete)
            last = data[-1] if data else None
            cursor = _str(last.get("id")) if isinstance(last, dict) else None
            if cursor is None:
                # More pages but no cursor to ask for them: never loop on page one.
                raise ProviderRequestError()
            params = {**params, "starting_after": cursor}
            if stop is not None and stop():
                logger.warning(
                    "Stripe refund listing stopped early for the time budget",
                    extra={"intent_id": str(intent.id), "listed": len(refunds)},
                )
                return RefundListing(refunds=tuple(refunds), complete=False)
        logger.error(
            "Stripe refund listing stopped at the page limit",
            extra={"intent_id": str(intent.id), "pages": REFUND_MAX_PAGES},
        )
        return RefundListing(refunds=tuple(refunds), complete=False)

    # --- Stripe Connect (ADR-0027, New Zealand, test mode) ----------------------

    async def create_connected_account(
        self, *, display_name: str, organisation_id: str
    ) -> str:
        """Create the business's connected account (Accounts v2) as the seller. Stripe
        collects payment fees and negative balances from that account, and the
        business gets the full Stripe Dashboard. Keyed by organisation, so a retry
        returns the same account. Sends no personal data: no contact email."""
        body = await self._request(
            "POST",
            "/v2/core/accounts",
            json_body={
                "display_name": display_name.strip()[:_DISPLAY_NAME_MAX] or "Business",
                "identity": {"country": "nz"},
                "configuration": {
                    "merchant": {"capabilities": {"card_payments": {"requested": True}}}
                },
                "defaults": {
                    "responsibilities": {
                        "fees_collector": "stripe",
                        "losses_collector": "stripe",
                    }
                },
                "dashboard": "full",
                "include": ["configuration.merchant", "identity", "defaults"],
                "metadata": {"organisation_id": organisation_id},
            },
            idempotency_key=f"connect-account-{organisation_id}",
            api_version=ACCOUNTS_V2_VERSION,
        )
        account_id = _str(body.get("id"))
        if account_id is None:
            raise ProviderRequestError()
        return account_id

    async def create_account_link(self, account_id: str, *, return_url: str) -> str:
        """A hosted onboarding page for the account. Stripe returns the business to
        ``return_url`` when it finishes, or when the link has expired."""
        body = await self._request(
            "POST",
            "/v2/core/account_links",
            json_body={
                "account": account_id,
                "use_case": {
                    "type": "account_onboarding",
                    "account_onboarding": {
                        "collection_options": {"fields": "eventually_due"},
                        "return_url": return_url,
                        "refresh_url": return_url,
                    },
                },
            },
            api_version=ACCOUNT_LINKS_V2_VERSION,
        )
        url = _str(body.get("url"))
        if url is None:
            raise ProviderRequestError()
        return url

    async def retrieve_connected_account(self, account_id: str) -> dict[str, Any]:
        """The account's state as an Accounts v1 object. Stripe answers a v2 account
        with the v1 shape on the v1 endpoint, so one reader covers both."""
        return await self._request("GET", f"/v1/accounts/{account_id}")
