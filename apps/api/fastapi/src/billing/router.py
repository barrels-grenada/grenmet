from typing import Annotated, Any

from fastapi import APIRouter, Query, Request, Response, status

from src.dependencies import CurrentUser, SessionDep
from src.exceptions import AppValidationError
from src.models import ApiError
from src.openapi_responses import AUTHENTICATED, CONFLICT, NOT_FOUND
from src.rate_limit import limiter

from . import app_subscriptions, bookings_pricing, service
from .dependencies import BillingOrgAdmin, StripeGatewayDep
from .schemas import (
    AppSubscriptionCheckoutCreate,
    AppSubscriptionCheckoutPublic,
    AppSubscriptionListPublic,
    BillingPortalSessionPublic,
    BookingsPriceQuote,
    BookingsPricing,
    CheckoutSessionPublic,
    WebhookReceivedPublic,
)

router = APIRouter(prefix="/billing")

_CACHE_PRICING = "public, max-age=300, s-maxage=3600, stale-while-revalidate=3600"

_APP_SUBSCRIPTION_WRITE_ERRORS = {
    **AUTHENTICATED,
    **NOT_FOUND,
    **CONFLICT,
    422: {"model": ApiError, "description": "This plan has no price in that currency"},
    502: {"description": "Stripe request failed"},
    503: {
        "description": (
            "Billing is not configured, or the Stripe key does not match the billing mode"
        )
    },
}


@router.post(
    "/checkout-sessions",
    response_model=CheckoutSessionPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Create subscription Checkout Session",
    description=(
        "Create a Stripe-hosted Checkout Session for the current user. Test mode only: "
        "refused with 503 while live mode is on (ADR-0065). Not an app subscription; "
        "use POST /billing/org/subscriptions/checkout."
    ),
    tags=["billing"],
    responses={
        status.HTTP_201_CREATED: {"description": "Checkout Session created"},
        status.HTTP_401_UNAUTHORIZED: {
            "model": ApiError,
            "description": "Authentication required",
        },
        status.HTTP_502_BAD_GATEWAY: {"description": "Stripe request failed"},
        status.HTTP_503_SERVICE_UNAVAILABLE: {
            "description": "Billing is not configured, or live mode is on"
        },
    },
)
def create_subscription_checkout(
    *, current_user: CurrentUser, gateway: StripeGatewayDep
) -> Any:
    return service.create_subscription_checkout(
        current_user=current_user,
        gateway=gateway,
    )


@router.get(
    "/public/plans/bookings",
    response_model=BookingsPricing,
    status_code=status.HTTP_200_OK,
    summary="The Bookings price list",
    description=(
        "The one source of the Bookings price in XCD minor units (#2898, ADR-0065 "
        "amendment): the base plan, each staff login beyond the first, and the flat "
        "Premium add-on with its included messages. Public. Give `staff_logins` (1 to "
        "100) to get a worked monthly `quote`, with `premium` to include the add-on; `premium` without `staff_logins` is 422. Cacheable."
    ),
    operation_id="billingGetBookingsPricing",
    tags=["billing"],
)
@limiter.limit("60/minute")
async def get_bookings_pricing(
    *,
    request: Request,
    response: Response,
    staff_logins: Annotated[int | None, Query(ge=1, le=100)] = None,
    premium: bool = False,
) -> Any:
    _ = request
    if premium and staff_logins is None:
        raise AppValidationError("premium needs staff_logins")
    response.headers["Cache-Control"] = _CACHE_PRICING
    quote = None
    if staff_logins is not None:
        quote = BookingsPriceQuote.model_validate(
            bookings_pricing.quote(staff_logins=staff_logins, premium=premium),
            from_attributes=True,
        )
    return BookingsPricing(
        currency="XCD",
        base_monthly_minor=bookings_pricing.BASE_MONTHLY_MINOR,
        extra_login_monthly_minor=bookings_pricing.EXTRA_LOGIN_MONTHLY_MINOR,
        premium_monthly_minor=bookings_pricing.PREMIUM_MONTHLY_MINOR,
        premium_messages_included=bookings_pricing.PREMIUM_MESSAGES_INCLUDED,
        premium_features=list(bookings_pricing.PREMIUM_FEATURES),
        premium_features_available=list(bookings_pricing.PREMIUM_FEATURES_AVAILABLE),
        quote=quote,
    )


@router.get(
    "/org/subscriptions",
    response_model=AppSubscriptionListPublic,
    status_code=status.HTTP_200_OK,
    summary="List the organisation's app subscriptions",
    description=(
        "Barrels app subscriptions of the organisation the request acts for, newest "
        "first, with each plan's amount in XCD minor units (ADR-0065). Organisation "
        "admins and owners only, signed in with an account or the bookings studio "
        "session. Needs no app entitlement: the plan screen is how it is bought. "
        "`purchasable` lists the plans a checkout can start for now."
    ),
    operation_id="billingListAppSubscriptions",
    tags=["billing"],
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def list_app_subscriptions(*, session: SessionDep, org: BillingOrgAdmin) -> Any:
    data = await app_subscriptions.list_subscriptions(
        session, organisation_id=org.organisation_id
    )
    return AppSubscriptionListPublic(
        data=data, purchasable=app_subscriptions.purchasable_prices()
    )


@router.post(
    "/org/subscriptions/checkout",
    response_model=AppSubscriptionCheckoutPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Start an app subscription checkout",
    description=(
        "Create a pending subscription for one plan and return the hosted Stripe "
        "Checkout URL. A repeat call while that Checkout is still open returns the "
        "same id and URL (201), so an abandoned checkout does not block the customer; "
        "once it has expired, a fresh Checkout replaces it. 409 when the organisation "
        "already has a live subscription to the app, or when the first checkout is paid "
        "and Stripe has not reported it yet. Test mode only: a live Stripe key is "
        "refused with 503 before anything is sent. Organisation admins and owners only, "
        "signed in with an account or the bookings studio session. Stripe returns the "
        "customer to the organisation's studio plan page."
    ),
    operation_id="billingCreateAppSubscriptionCheckout",
    tags=["billing"],
    responses=_APP_SUBSCRIPTION_WRITE_ERRORS,
)
async def create_app_subscription_checkout(
    *,
    session: SessionDep,
    org: BillingOrgAdmin,
    gateway: StripeGatewayDep,
    payload: AppSubscriptionCheckoutCreate,
) -> Any:
    result = await app_subscriptions.start_checkout(
        session,
        gateway=gateway,
        organisation_id=org.organisation_id,
        organisation_slug=org.organisation.slug,
        user=org.user,
        payload=payload,
    )
    await session.commit()
    return result


@router.post(
    "/org/portal-session",
    response_model=BillingPortalSessionPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Open the Stripe Customer Portal",
    description=(
        "Create a Stripe Customer Portal session for the organisation's own Stripe "
        "customer, so its admin or owner can cancel the plan, update the card and see "
        "invoices. Returns the Stripe URL; Stripe returns the customer to the "
        "organisation's studio plan page. Cancelling stops at the end of the paid "
        "period. 409 when the organisation has no billing account yet; 502 when the "
        "Stripe call fails (when Stripe rejects the portal configuration, the "
        "gateway finds or creates it and retries once; no other gateway retry "
        "exists, though the Stripe client itself retries connection errors and "
        "retryable server errors); 503 when billing is not configured or the Stripe "
        "key does not match the billing mode. Organisation "
        "admins and owners only, signed in with an account or the bookings studio "
        "session."
    ),
    operation_id="billingCreateOrgPortalSession",
    tags=["billing"],
    responses={
        **AUTHENTICATED,
        **NOT_FOUND,
        **CONFLICT,
        502: {
            "description": (
                "Stripe call failed: Stripe refused the request, could not be reached "
                "(connection failure), or returned a session without a URL"
            )
        },
        503: {
            "description": (
                "Billing is not configured (no Stripe key or studio return address), "
                "or the Stripe key does not match the billing mode"
            )
        },
    },
)
async def create_org_portal_session(
    *, session: SessionDep, org: BillingOrgAdmin, gateway: StripeGatewayDep
) -> Any:
    url = await app_subscriptions.create_billing_portal_session(
        session,
        gateway=gateway,
        organisation_id=org.organisation_id,
        organisation_slug=org.organisation.slug,
    )
    return BillingPortalSessionPublic(url=url)


@router.post(
    "/webhooks/stripe",
    response_model=WebhookReceivedPublic,
    status_code=status.HTTP_200_OK,
    summary="Receive Stripe webhook",
    description="Verify and receive Stripe subscription events.",
    tags=["billing"],
    responses={
        status.HTTP_200_OK: {"description": "Webhook received"},
        status.HTTP_400_BAD_REQUEST: {
            "model": ApiError,
            "description": "Invalid webhook",
        },
        status.HTTP_503_SERVICE_UNAVAILABLE: {
            "description": (
                "Billing is not configured, an event does not match the billing mode "
                "(live mode on: only live events; off: no live events), or the "
                "subscription row is not written yet (Stripe sends the event again)"
            )
        },
    },
    include_in_schema=False,
)
async def receive_stripe_webhook(
    *, request: Request, session: SessionDep, gateway: StripeGatewayDep
) -> Any:
    payload = await request.body()
    signature = request.headers.get("stripe-signature", "")
    await service.handle_stripe_webhook(
        session=session,
        payload=payload,
        signature=signature,
        gateway=gateway,
    )
    await session.commit()
    return WebhookReceivedPublic(received=True)
