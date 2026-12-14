import logging
import threading
import time
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Protocol, cast

import stripe
from stripe import RequestOptions

from src import provider_health
from src.payments.exceptions import InvalidCallbackError
from src.payments.providers.stripe import verify_event
from src.utils.secret_value import secret_value

from .config import BillingConfig, billing_settings

if TYPE_CHECKING:
    from collections.abc import Mapping

    from stripe.params.checkout import SessionCreateParams
from .exceptions import (
    BillingLiveModeRefusedError,
    BillingNotConfiguredError,
    BillingProviderError,
    InvalidStripeWebhookError,
)

#: Stripe's own default signature tolerance, as the SDK's construct_event used.
WEBHOOK_TOLERANCE_SECONDS = 300
LIVE_KEY_REFUSAL = "Live mode is on: only a live Stripe key is accepted"
LIVE_EVENT_REFUSAL = "Live mode is on: only live-mode Stripe events are accepted"

logger = logging.getLogger(__name__)

#: A mid-period seat change is prorated onto the next invoice (owner-visible choice,
#: #2898), stated rather than left to Stripe's default.
PRORATION = "create_prorations"

#: Off (the default): only Stripe TEST keys may call Stripe (ADR-0027).
#: On (BILLING_STRIPE_LIVE_ENABLED, ADR-0065 "Going live"): only LIVE keys may.
TEST_KEY_PREFIX = "sk_test_"
LIVE_KEY_PREFIX = "sk_live_"


#: Marker on the one Customer Portal configuration this code owns (see
#: ``src/billing/AGENTS.md``). Bump the version to roll out a changed configuration.
PORTAL_CONFIG_MARKER = {"barrels_portal": "v1"}

#: Cancel always takes effect at the end of the paid period, with no proration or
#: refund (owner policy, 1 Dec 2026). Update and history match the Studio copy.
PORTAL_CONFIG_FEATURES: dict[str, Any] = {
    "subscription_cancel": {
        "enabled": True,
        "mode": "at_period_end",
        "proration_behavior": "none",
    },
    "payment_method_update": {"enabled": True},
    "invoice_history": {"enabled": True},
}

#: Configuration id per Stripe mode ("test" or "live"), found or created once.
_portal_config_ids: dict[str, str] = {}
_portal_config_lock = threading.Lock()


@dataclass(frozen=True)
class CheckoutSessionResult:
    id: str
    url: str


@dataclass(frozen=True)
class CheckoutSessionState:
    """A Checkout Session as Stripe reports it now: ``open``, ``complete`` or
    ``expired``. ``url`` is set while the session is open."""

    id: str
    status: str
    url: str | None
    #: The Bookings options the session was created with (#2898), read back from its
    #: metadata so a repeat checkout with other options can replace it.
    extra_logins: int = 0
    premium: bool = False


@dataclass(frozen=True)
class WebhookEventResult:
    id: str
    type: str
    object_id: str | None
    #: Stripe ``created`` (Unix seconds); 0 when the caller did not read it.
    created: int = 0
    #: ``data.object`` of the event, as Stripe sent it (no expansion).
    data_object: dict[str, Any] = field(default_factory=dict)
    #: Stripe ``livemode``; ``None`` when the event does not say.
    livemode: bool | None = None


class StripeGateway(Protocol):
    def create_subscription_checkout(
        self, *, customer_email: str, client_reference_id: str
    ) -> CheckoutSessionResult: ...

    def create_app_subscription_checkout(
        self,
        *,
        subscription_id: str,
        organisation_id: str,
        plan_key: str,
        app_key: str,
        price_id: str,
        customer_id: str | None,
        customer_email: str | None,
        trial_period_days: int | None,
        success_url: str,
        cancel_url: str,
        extra_login_price_id: str | None = None,
        extra_login_quantity: int = 0,
        premium_price_id: str | None = None,
    ) -> CheckoutSessionResult: ...

    def get_app_subscription_checkout(
        self, *, session_id: str
    ) -> CheckoutSessionState: ...

    def expire_app_subscription_checkout(self, *, session_id: str) -> None: ...

    def sync_extra_login_quantity(
        self,
        *,
        stripe_subscription_id: str,
        price_id: str,
        quantity: int,
        base_price_id: str,
        base_amount_minor: int,
    ) -> bool: ...

    def create_billing_portal_session(
        self, *, customer_id: str, return_url: str
    ) -> str: ...

    def construct_webhook_event(
        self, *, payload: bytes, signature: str
    ) -> WebhookEventResult: ...


class StripeSdkGateway:
    """Adapter from the billing seam to Stripe's official Python SDK."""

    def __init__(self, config: BillingConfig | None = None) -> None:
        self._config = config or billing_settings

    def create_subscription_checkout(
        self, *, customer_email: str, client_reference_id: str
    ) -> CheckoutSessionResult:
        # The invoicing-era route creates no app subscription row, so it stays
        # test-only whatever the live switch says (ADR-0065: removed or moved before
        # live mode). Refused before any request.
        if self._config.STRIPE_LIVE_ENABLED:
            logger.error("Legacy billing checkout refused: live mode is on")
            raise BillingLiveModeRefusedError(
                "Live mode is on: this checkout route is test-only"
            )
        secret_key = self._stripe_key()
        price_id = self._config.STRIPE_PRICE_ID
        if not price_id:
            raise BillingNotConfiguredError()

        try:
            client = stripe.StripeClient(secret_key, max_network_retries=2)
            # Only Stripe's own trouble counts as a provider failure; a request it
            # rejects (for example a bad email) is not an outage.
            with provider_health.watch(
                "stripe",
                "checkout",
                errors=(stripe.APIConnectionError, stripe.APIError),
            ):
                session = client.v1.checkout.sessions.create(
                    {
                        "cancel_url": str(self._config.CHECKOUT_CANCEL_URL),
                        "client_reference_id": client_reference_id,
                        "customer_email": customer_email,
                        "line_items": [{"price": price_id, "quantity": 1}],
                        "metadata": {"user_id": client_reference_id},
                        "mode": "subscription",
                        "subscription_data": {
                            "metadata": {"user_id": client_reference_id}
                        },
                        "success_url": str(self._config.CHECKOUT_SUCCESS_URL),
                    }
                )
        except stripe.StripeError as exc:
            raise BillingProviderError("Stripe Checkout request failed") from exc
        if not session.url:
            raise BillingProviderError("Stripe did not return a Checkout URL")
        return CheckoutSessionResult(id=session.id, url=session.url)

    def create_app_subscription_checkout(
        self,
        *,
        subscription_id: str,
        organisation_id: str,
        plan_key: str,
        app_key: str,
        price_id: str,
        customer_id: str | None,
        customer_email: str | None,
        trial_period_days: int | None,
        success_url: str,
        cancel_url: str,
        extra_login_price_id: str | None = None,
        extra_login_quantity: int = 0,
        premium_price_id: str | None = None,
    ) -> CheckoutSessionResult:
        """A subscription Checkout Session for one Barrels app plan (test mode only).

        Bookings (#2898) adds optional items: the per-login price with the number of
        extra logins as its quantity (left out at 0, which Stripe refuses), and the
        flat Premium price at quantity 1.

        The return URLs are chosen by the service per organisation; this adapter never
        reads a global return URL for app subscriptions.

        The key guard runs before the client exists, so a key of the wrong mode sends
        nothing."""
        secret_key = self._stripe_key()

        metadata = {
            "organisation_id": organisation_id,
            "app_subscription_id": subscription_id,
            "plan_key": plan_key,
            "app_key": app_key,
        }
        if extra_login_quantity > 0:
            metadata["extra_logins"] = str(extra_login_quantity)
        if premium_price_id:
            metadata["premium"] = "true"
        subscription_data: dict[str, Any] = {"metadata": metadata}
        if trial_period_days:
            subscription_data["trial_period_days"] = trial_period_days
        line_items: list[dict[str, Any]] = [{"price": price_id, "quantity": 1}]
        if extra_login_price_id and extra_login_quantity > 0:
            line_items.append(
                {"price": extra_login_price_id, "quantity": extra_login_quantity}
            )
        if premium_price_id:
            line_items.append({"price": premium_price_id, "quantity": 1})
        params: dict[str, Any] = {
            "cancel_url": cancel_url,
            "client_reference_id": subscription_id,
            "line_items": line_items,
            "metadata": metadata,
            "mode": "subscription",
            "subscription_data": subscription_data,
            "success_url": success_url,
        }
        if customer_id:
            params["customer"] = customer_id
        elif customer_email:
            params["customer_email"] = customer_email

        # One Checkout Session per subscription row: an SDK retry replays this key.
        options: RequestOptions = {
            "idempotency_key": f"app-subscription-checkout-{subscription_id}"
        }
        try:
            client = stripe.StripeClient(secret_key, max_network_retries=2)
            session = client.v1.checkout.sessions.create(
                cast("SessionCreateParams", params), options
            )
        except stripe.StripeError as exc:
            raise BillingProviderError("Stripe Checkout request failed") from exc
        if not session.url:
            raise BillingProviderError("Stripe did not return a Checkout URL")
        return CheckoutSessionResult(id=session.id, url=session.url)

    def get_app_subscription_checkout(self, *, session_id: str) -> CheckoutSessionState:
        """Read a Checkout Session back from Stripe, with the key for the billing mode."""
        secret_key = self._stripe_key()
        try:
            client = stripe.StripeClient(secret_key, max_network_retries=2)
            session = client.v1.checkout.sessions.retrieve(session_id)
        except stripe.StripeError as exc:
            raise BillingProviderError("Stripe Checkout request failed") from exc
        metadata = cast("Mapping[str, str]", session.metadata or {})
        extra = metadata.get("extra_logins", "0")
        return CheckoutSessionState(
            id=session.id,
            status=session.status or "",
            url=session.url if session.status == "open" else None,
            extra_logins=int(extra) if extra.isdigit() else 0,
            premium=metadata.get("premium") == "true",
        )

    def expire_app_subscription_checkout(self, *, session_id: str) -> None:
        """Expire an open Checkout Session, so a replacement can take its place."""
        secret_key = self._stripe_key()
        try:
            client = stripe.StripeClient(secret_key, max_network_retries=2)
            client.v1.checkout.sessions.expire(session_id)
        except stripe.StripeError as exc:
            raise BillingProviderError("Stripe Checkout request failed") from exc

    def sync_extra_login_quantity(
        self,
        *,
        stripe_subscription_id: str,
        price_id: str,
        quantity: int,
        base_price_id: str,
        base_amount_minor: int,
    ) -> bool:
        """Make the subscription's extra-login item quantity ``quantity`` (#2898).

        Reads the subscription, finds the item with ``price_id`` and: does nothing when
        it already has that quantity (returns False), deletes it for 0 (Stripe refuses
        a zero quantity at checkout, so the item is absent then), creates it when
        missing, otherwise updates it. Every write states
        ``proration_behavior=create_prorations``. The
        idempotency key names the subscription, the quantity before and after and a
        10-minute window, so an SDK retry of one write is replayed, while the same
        change made again later (seats going 1, 2, 1, 2) is applied afresh. Test mode
        or live follows the configured key, as for every other call here.

        Only a subscription on the NEW pricing is written: it must carry an item with
        ``base_price_id`` whose ``unit_amount`` is ``base_amount_minor``. An old
        flat-price subscription is never touched (returns False, logged)."""
        secret_key = self._stripe_key()
        try:
            client = stripe.StripeClient(secret_key, max_network_retries=2)
            subscription = client.v1.subscriptions.retrieve(stripe_subscription_id)
            item = next(
                (
                    candidate
                    for candidate in subscription["items"]["data"]
                    if candidate["price"]["id"] == price_id
                ),
                None,
            )
            on_new_pricing = any(
                candidate["price"]["id"] == base_price_id
                and _unit_amount(candidate["price"]) == base_amount_minor
                for candidate in subscription["items"]["data"]
            )
            if not on_new_pricing:
                logger.warning(
                    "Seat sync skipped: subscription is not on the new pricing",
                    extra={"target_id": stripe_subscription_id},
                )
                return False
            current = int(item["quantity"] or 0) if item is not None else 0
            if current == quantity:
                return False
            window = int(time.time() // 600)
            options: RequestOptions = {
                "idempotency_key": (
                    f"app-seats-{stripe_subscription_id}-{current}-{quantity}-{window}"
                )
            }
            if item is not None and quantity == 0:
                client.v1.subscription_items.delete(
                    item["id"], {"proration_behavior": PRORATION}, options
                )
            elif item is not None:
                client.v1.subscription_items.update(
                    item["id"],
                    {"quantity": quantity, "proration_behavior": PRORATION},
                    options,
                )
            else:
                client.v1.subscription_items.create(
                    {
                        "subscription": stripe_subscription_id,
                        "price": price_id,
                        "quantity": quantity,
                        "proration_behavior": PRORATION,
                    },
                    options,
                )
        except stripe.StripeError as exc:
            raise BillingProviderError("Stripe subscription request failed") from exc
        return True

    def create_billing_portal_session(
        self, *, customer_id: str, return_url: str
    ) -> str:
        """A Stripe Customer Portal session for one customer, returning to ``return_url``
        (the studio plan page). The key guard runs first, so a wrong-mode key sends
        nothing. A portal with no saved configuration is reported as not set up."""
        secret_key = self._stripe_key()
        try:
            client = stripe.StripeClient(secret_key, max_network_retries=2)
            with provider_health.watch(
                "stripe",
                "billing-portal",
                errors=(stripe.APIConnectionError, stripe.APIError),
            ):
                try:
                    session = self._create_portal_session(
                        client, secret_key, customer_id, return_url
                    )
                except stripe.InvalidRequestError as exc:
                    if not _portal_configuration_gone(exc):
                        raise
                    # The pinned configuration was deleted or deactivated in the
                    # dashboard: forget it, find or create it again, retry once.
                    logger.warning("Stripe portal configuration is gone; re-resolving")
                    self._forget_portal_configuration(secret_key)
                    session = self._create_portal_session(
                        client, secret_key, customer_id, return_url
                    )
        except stripe.StripeError as exc:
            raise BillingProviderError("Stripe billing portal request failed") from exc
        if not session.url:
            raise BillingProviderError("Stripe did not return a billing portal URL")
        return str(session.url)

    def _create_portal_session(
        self, client: Any, secret_key: str, customer_id: str, return_url: str
    ) -> Any:
        return client.v1.billing_portal.sessions.create(
            {
                "configuration": self._portal_configuration_id(client, secret_key),
                "customer": customer_id,
                "return_url": return_url,
            }
        )

    @staticmethod
    def _portal_mode(secret_key: str) -> str:
        return "live" if secret_key.startswith(LIVE_KEY_PREFIX) else "test"

    def _forget_portal_configuration(self, secret_key: str) -> None:
        with _portal_config_lock:
            _portal_config_ids.pop(self._portal_mode(secret_key), None)

    def _portal_configuration_id(self, client: Any, secret_key: str) -> str:
        """The pinned portal configuration: found by its metadata marker, created once
        when missing, and cached per Stripe mode for the life of the process."""
        mode = self._portal_mode(secret_key)
        with _portal_config_lock:
            cached = _portal_config_ids.get(mode)
            if cached:
                return cached
            configurations = client.v1.billing_portal.configurations
            found = [
                c
                for c in configurations.list(
                    {"active": True, "limit": 100}
                ).auto_paging_iter()
                if (c.metadata or {}).get("barrels_portal")
                == PORTAL_CONFIG_MARKER["barrels_portal"]
            ]
            if found:
                # Oldest wins, so two racing processes converge on one configuration.
                config_id = str(min(found, key=lambda c: c.created).id)
            else:
                created = configurations.create(
                    {
                        "features": PORTAL_CONFIG_FEATURES,
                        "metadata": PORTAL_CONFIG_MARKER,
                    }
                )
                config_id = str(created.id)
            _portal_config_ids[mode] = config_id
            return config_id

    def _stripe_key(self) -> str:
        return _require_stripe_key(
            secret_value(self._config.STRIPE_SECRET_KEY),
            live_enabled=self._config.STRIPE_LIVE_ENABLED,
        )

    def construct_webhook_event(
        self, *, payload: bytes, signature: str
    ) -> WebhookEventResult:
        webhook_secret = secret_value(self._config.STRIPE_WEBHOOK_SECRET)
        if not webhook_secret:
            raise BillingNotConfiguredError()

        try:
            event_data = verify_event(
                {"stripe-signature": signature},
                payload,
                webhook_secret,
                tolerance_seconds=WEBHOOK_TOLERANCE_SECONDS,
                now=time.time(),
            )
        except InvalidCallbackError as exc:
            raise InvalidStripeWebhookError() from exc
        data = event_data.get("data", {})
        data_object = data.get("object", {}) if isinstance(data, dict) else {}
        object_id = data_object.get("id") if isinstance(data_object, dict) else None
        created = event_data.get("created")
        event_id = event_data.get("id")
        event_type = event_data.get("type")
        if not isinstance(event_id, str) or not isinstance(event_type, str):
            raise InvalidStripeWebhookError()
        livemode = event_data.get("livemode")
        # Checked after the signature, before anything is written: a test event is
        # refused in live mode and a live event is refused in test mode (ADR-0065).
        live_event = livemode if isinstance(livemode, bool) else None
        if not _event_mode_allowed(
            live_event, live_enabled=self._config.STRIPE_LIVE_ENABLED
        ):
            logger.warning(
                "Stripe event refused: its mode does not match the billing mode",
                extra={
                    "stripe_event_type": event_type,
                    "live_enabled": self._config.STRIPE_LIVE_ENABLED,
                },
            )
            raise BillingLiveModeRefusedError(
                LIVE_EVENT_REFUSAL
                if self._config.STRIPE_LIVE_ENABLED
                else "Only Stripe test mode is permitted"
            )
        return WebhookEventResult(
            id=event_id,
            type=event_type,
            object_id=object_id if isinstance(object_id, str) else None,
            created=created if isinstance(created, int) else 0,
            data_object=data_object if isinstance(data_object, dict) else {},
            livemode=livemode if isinstance(livemode, bool) else None,
        )


def _unit_amount(price: Any) -> int | None:
    """A Stripe price's ``unit_amount``; None when absent (tiered or metered prices).
    Item access: a ``StripeObject`` has no ``.get`` (stripe 16)."""
    try:
        amount = price["unit_amount"]
    except KeyError:
        return None
    return int(amount) if amount is not None else None


def _portal_configuration_gone(exc: stripe.InvalidRequestError) -> bool:
    """Whether Stripe refused a portal session because the pinned configuration no
    longer exists or is inactive (as opposed to, say, an unknown customer)."""
    if getattr(exc, "param", None) == "configuration":
        return True
    message = str(exc).lower()
    return "configuration" in message and (
        "no such" in message or "inactive" in message or "not active" in message
    )


def _require_stripe_key(secret_key: str | None, *, live_enabled: bool) -> str:
    """Return the key if it is the Stripe secret key for the billing mode; refuse
    anything else before a request. A test key with live mode on, or a live key with
    it off, is a mixed state and fails closed (ADR-0065)."""
    if not secret_key:
        raise BillingNotConfiguredError()
    prefix = LIVE_KEY_PREFIX if live_enabled else TEST_KEY_PREFIX
    if not secret_key.startswith(prefix):
        logger.error(
            "Refusing a Stripe key that does not match the billing mode",
            extra={"live_enabled": live_enabled},
        )
        raise BillingLiveModeRefusedError(
            LIVE_KEY_REFUSAL if live_enabled else "Only Stripe test mode is permitted"
        )
    return secret_key


def _event_mode_allowed(livemode: bool | None, *, live_enabled: bool) -> bool:
    """Live mode on: only ``livemode: true`` events. Off: every event that is not
    ``livemode: true``, as before the switch existed. An event that does not say its
    mode counts as test while the switch is off, and is refused while it is on."""
    if live_enabled:
        return livemode is True
    return livemode is not True


stripe_gateway = StripeSdkGateway()
