"""Payments routes (ADR-0027, ADR-0025 zones).

- ``org``: organisation admins with the ``payments`` entitlement create intents,
  record manual payments and refund. Other organisations' payments answer 404.
- ``public``: provider callbacks, authenticated by signature, never by session.
- ``admin``: superusers reconcile, pay out and see everything.

Routers commit; service functions flush.
"""

import uuid
from datetime import date
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Query, Request, Response, status
from fastapi.responses import HTMLResponse, RedirectResponse

from src import idempotency
from src.auth.models import User
from src.auth.policy import require_permission
from src.dependencies import (
    CurrentUser,
    SessionDep,
    StepUpAdminUser,
    TokenDep,
    require_global_permission,
    require_global_permission_step_up,
)
from src.feature_flags.dependencies import require_org_flag
from src.feature_flags.keys import PAYMENTS_STRIPE_CONNECT
from src.models import ApiError
from src.openapi_responses import (
    AUTHENTICATED,
    BAD_REQUEST,
    CONFLICT,
    NOT_FOUND,
    RateLimitedBody,
    ResponseMap,
)
from src.organisations.dependencies import (
    OrgContext,
    require_org_permission,
)
from src.pagination import PaginationDep
from src.rate_limit import account_address, limiter, remember_account

from . import confirmation, merchant_accounts, schemas, service
from .connect import accounts as connect_accounts
from .connect import disputes as connect_disputes
from .connect import webhook as connect_webhook
from .exceptions import PaymentsValidationError, ProviderUnavailableError
from .models import IntentStatus, LedgerKind, ProviderKey

#: The online providers a business sets up for itself (the rest are platform rails).
MerchantProvider = Literal["wipay"]

router = APIRouter(prefix="/payments", tags=["payments"])

# Organisation routes require the "payments" entitlement and one key per action
# (#3424). Owners and admins hold every organisation key through the role rule, so
# today's admins keep their access; an organisation can grant a single key to a
# member. The ``payments.read`` / ``payments.write`` API-key scopes are not these keys.
PaymentsIntentCreator = Annotated[
    OrgContext, Depends(require_org_permission("payments.intents.create"))
]
PaymentsIntentReader = Annotated[
    OrgContext, Depends(require_org_permission("payments.intents.read"))
]
PaymentsBalanceReader = Annotated[
    OrgContext, Depends(require_org_permission("payments.balance.read"))
]
PaymentsManualRecorder = Annotated[
    OrgContext, Depends(require_org_permission("payments.manual.record"))
]
PaymentsRefunder = Annotated[
    OrgContext, Depends(require_org_permission("payments.refunds.create"))
]
# The business's WiPay account, read and set from Bookings Studio: the bookings app's
# own session is accepted too (same payments entitlement).
PaymentsMerchantReader = Annotated[
    OrgContext,
    Depends(require_org_permission("payments.merchant.read", session_app="bookings")),
]
PaymentsMerchantManager = Annotated[
    OrgContext,
    Depends(require_org_permission("payments.merchant.manage", session_app="bookings")),
]
PaymentsMerchantTester = Annotated[
    OrgContext,
    Depends(
        require_org_permission(
            "payments.merchant.test_checkout", session_app="bookings"
        )
    ),
]
# Recording a refund made in WiPay's dashboard: the org-bound key (owners and admins hold
# it), from Bookings Studio (its session) or the payments app.
WiPayRefundOrgManager = Annotated[
    OrgContext,
    Depends(require_org_permission("payments.refund", session_app="bookings")),
]
# Stripe Connect set-up for the business: owners and admins hold the key by default.
ConnectOrgManager = Annotated[
    OrgContext, Depends(require_org_permission("payments.connect.manage"))
]


# Platform-wide routes: one global key each; a superuser holds every global key (#3424).
PaymentsAdminReader = Annotated[
    User, Depends(require_global_permission("payments.admin.read"))
]
PaymentsPayoutCreator = Annotated[
    User, Depends(require_global_permission_step_up("payments.payouts.create"))
]


async def _limit_connect_account(
    request: Request, org: ConnectOrgManager
) -> OrgContext:
    """Key the Connect routes' rate limit on the signed-in member, not the shared
    web-host address (``rate_limit.account_address``)."""
    remember_account(request, org.user.id)
    return org


ConnectRateLimitedOrgManager = Annotated[OrgContext, Depends(_limit_connect_account)]

# Stripe Connect routes are gated by the ``payments-stripe-connect`` flag (story 5.5):
# 404 while it is off, so a switched-off feature looks like it does not exist.
_CONNECT_FLAG = require_org_flag(PAYMENTS_STRIPE_CONNECT)
_CONNECT_RATE_LIMITED: ResponseMap = {
    429: {"model": RateLimitedBody, "description": "Too many requests"}
}

WRITE_ERRORS: ResponseMap = {**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND, **CONFLICT}
_UNAVAILABLE: ResponseMap = {
    503: {"description": "The payment provider is not available"}
}
_BAD_GATEWAY: ResponseMap = {
    502: {"description": "The payment provider failed the request"}
}


# --- organisation ---------------------------------------------------------------------


@router.post(
    "/org/intents",
    response_model=schemas.PaymentCheckoutPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Create a payment",
    description=(
        "Ask to collect money for something the organisation sells. Idempotent per "
        "`idempotency_key`. Online rails return a hosted checkout URL; the manual "
        "rail is completed by staff recording the payment. `source_type` values owned "
        "by another domain (`bookings.deposit`, `events.order`) are refused with 422."
    ),
    operation_id="paymentsCreateIntent",
    responses={**WRITE_ERRORS, **_UNAVAILABLE, **_BAD_GATEWAY},
)
async def create_intent(
    *,
    session: SessionDep,
    org: PaymentsIntentCreator,
    payload: schemas.PaymentIntentCreate,
) -> Any:
    service.reject_reserved_source(payload.source_type)
    if payload.provider is ProviderKey.WIPAY:
        # WiPay checkouts start from the booking flow or the test checkout only.
        raise PaymentsValidationError(
            "WiPay checkouts are started by the booking flow, not by this route"
        )
    result = await service.create_intent(
        session, organisation_id=org.organisation_id, actor=org.user, payload=payload
    )
    await session.commit()
    return result


@router.get(
    "/org/intents",
    response_model=schemas.PaymentIntentListPublic,
    summary="List the organisation's payments",
    description="Newest first, with optional status and source filters.",
    operation_id="paymentsListIntents",
    responses={**AUTHENTICATED},
)
async def list_intents(
    *,
    session: SessionDep,
    org: PaymentsIntentReader,
    pagination: PaginationDep,
    status_filter: Annotated[IntentStatus | None, Query(alias="status")] = None,
    source_type: Annotated[str | None, Query(max_length=60)] = None,
    source_id: Annotated[str | None, Query(max_length=120)] = None,
) -> Any:
    rows, total = await service.list_intents(
        session,
        organisation_id=org.organisation_id,
        status=status_filter,
        source_type=source_type,
        source_id=source_id,
        skip=pagination.skip,
        limit=pagination.limit,
    )
    return schemas.PaymentIntentListPublic(
        data=rows, count=total, page=pagination.page, size=pagination.size
    )


@router.get(
    "/org/balance",
    response_model=schemas.PaymentBalanceListPublic,
    summary="What Barrels holds for the organisation",
    description="The ledger balance per currency: charges less refunds, fees and payouts.",
    operation_id="paymentsGetBalance",
    responses={**AUTHENTICATED},
)
async def get_balance(*, session: SessionDep, org: PaymentsBalanceReader) -> Any:
    return schemas.PaymentBalanceListPublic(
        data=await service.balances(session, org.organisation_id)
    )


@router.post(
    "/org/intents/{intent_id}/wipay-refunds",
    response_model=schemas.PaymentRefundPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Record a WiPay refund made in the WiPay dashboard",
    description=(
        "WiPay has no refund API: the business refunds in its WiPay dashboard and this "
        "records it. The WiPay reference is the idempotency key, so a repeat of the same "
        "refund is answered with the first record. Refused when the total would exceed "
        "what was captured (422), when the reference is recorded with another amount, "
        "day or payment (409), and for any payment that is not a WiPay payment (409)."
    ),
    operation_id="paymentsRecordWipayRefund",
    responses={**WRITE_ERRORS},
)
async def record_wipay_refund(
    *,
    session: SessionDep,
    org: WiPayRefundOrgManager,
    intent_id: uuid.UUID,
    payload: schemas.WiPayRefundRecord,
) -> Any:
    result = await service.record_wipay_refund(
        session,
        organisation_id=org.organisation_id,
        intent_id=intent_id,
        actor=org.user,
        payload=payload,
    )
    await session.commit()
    return result


@router.get(
    "/org/intents/{intent_id}",
    response_model=schemas.PaymentIntentDetailPublic,
    summary="Get a payment",
    description="One payment with its attempts and refunds.",
    operation_id="paymentsGetIntent",
    responses={**AUTHENTICATED, **NOT_FOUND},
)
async def get_intent(
    *, session: SessionDep, org: PaymentsIntentReader, intent_id: uuid.UUID
) -> Any:
    return await service.get_intent_detail(session, org.organisation_id, intent_id)


@router.post(
    "/org/intents/{intent_id}/manual-payments",
    response_model=schemas.PaymentIntentPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Record a cash, bank or cheque payment",
    description=(
        "Staff confirm money received outside the card rail; the payment succeeds now. "
        "A payment owned by a product (`bookings.deposit`, `events.order`) is refused "
        "with 409: record it through that product."
    ),
    operation_id="paymentsRecordManualPayment",
    responses={**WRITE_ERRORS},
)
async def record_manual_payment(
    *,
    session: SessionDep,
    org: PaymentsManualRecorder,
    intent_id: uuid.UUID,
    payload: schemas.ManualPaymentCreate,
) -> Any:
    await service.require_generic_intent(session, org.organisation_id, intent_id)
    result = await service.record_manual_payment(
        session,
        organisation_id=org.organisation_id,
        intent_id=intent_id,
        actor=org.user,
        payload=payload,
    )
    await session.commit()
    return result


@router.post(
    "/org/intents/{intent_id}/refunds",
    response_model=schemas.PaymentRefundPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Refund a payment",
    description=(
        "Hand money back. The total refunded cannot exceed what was collected "
        "(422 when it would). Requires an `Idempotency-Key` header: the same key "
        "and body replays the first answer with `Idempotency-Replayed: true`, the "
        "same key with another body is 409. The refund's id comes from the key, so "
        "a retry after a lost answer never refunds twice; after a provider refusal, "
        "refund again with a new key. A payment owned by a product "
        "(`bookings.deposit`, `events.order`) is refused with 409: refund it through "
        "that product."
    ),
    operation_id="paymentsCreateRefund",
    responses={**WRITE_ERRORS, **_UNAVAILABLE, **_BAD_GATEWAY},
)
async def create_refund(
    *,
    response: Response,
    session: SessionDep,
    org: PaymentsRefunder,
    intent_id: uuid.UUID,
    payload: schemas.PaymentRefundCreate,
    idempotency_key: idempotency.RequiredIdempotencyKey,
) -> Any:
    async def refund_once() -> tuple[int, dict[str, Any]]:
        # Inside the idempotent run: a key reused for another payment keeps its 409.
        await service.require_generic_intent(session, org.organisation_id, intent_id)
        refund = await service.refund_intent(
            session,
            organisation_id=org.organisation_id,
            intent_id=intent_id,
            actor=org.user,
            payload=payload,
            refund_id=_refund_id_for(org.organisation_id, idempotency_key),
        )
        return status.HTTP_201_CREATED, refund.model_dump(mode="json")

    result = await idempotency.run_idempotent(
        session,
        scope="payments.org-refund",
        organisation_id=org.organisation_id,
        key=idempotency_key,
        request_body={"intent_id": str(intent_id), **payload.model_dump(mode="json")},
        handler=refund_once,
    )
    await session.commit()
    response.status_code = result.status_code
    if result.replayed:
        response.headers["Idempotency-Replayed"] = "true"
    return result.body


def _refund_id_for(organisation_id: str, key: str) -> uuid.UUID:
    """The refund id a request key stands for. Stripe receives ``refund-<id>`` as its
    idempotency key, and ``refund_intent`` looks for an existing refund under this id
    (ours, then the provider's list) before it sends one, so a retry of the same
    request, even after our stored answer has expired, cannot refund twice."""
    return uuid.uuid5(
        uuid.NAMESPACE_URL, f"payments.org-refund:{organisation_id}:{key}"
    )


@router.get(
    "/org/merchant-accounts",
    response_model=schemas.MerchantAccountListPublic,
    summary="List the business's own payment accounts",
    description=(
        "Each online provider the business set up, with its environment and switches. "
        "Never returns a credential."
    ),
    operation_id="paymentsListMerchantAccounts",
    responses={**AUTHENTICATED},
)
async def list_merchant_accounts(
    *, session: SessionDep, org: PaymentsMerchantReader
) -> Any:
    return schemas.MerchantAccountListPublic(
        data=await merchant_accounts.list_accounts(session, org.organisation_id)
    )


@router.put(
    "/org/merchant-accounts/{provider}",
    response_model=schemas.MerchantAccountPublic,
    summary="Save the business's own WiPay account",
    description=(
        "Stores the business's WiPay account number, API key and webhook secret, "
        "encrypted. A blank secret keeps the stored one. 503 while the platform has no "
        "secret keys. Live payments need the owner's approval before a checkout starts. "
        'Needs a fresh "Confirm it\'s you" on the session '
        "(`POST /auth/users/me/confirm`, within AUTH_STEP_UP_MAX_AGE_MINUTES); "
        "403 `recent_sign_in_required` otherwise."
    ),
    operation_id="paymentsSaveMerchantAccount",
    responses={**WRITE_ERRORS, **_UNAVAILABLE},
)
async def save_merchant_account(
    *,
    session: SessionDep,
    org: PaymentsMerchantManager,
    provider: MerchantProvider,
    payload: schemas.MerchantAccountUpsert,
    token: TokenDep,
) -> Any:
    del provider  # the path names the provider; WiPay is the only one
    # Where the business is paid: a fresh "Confirm it's you" first (#3672).
    await confirmation.require_merchant_account_confirmation(session, org.user, token)
    result = await merchant_accounts.save(
        session, organisation_id=org.organisation_id, actor=org.user, payload=payload
    )
    await session.commit()
    return result


@router.post(
    "/org/merchant-accounts/wipay/test-checkout",
    response_model=schemas.PaymentCheckoutPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Start the business's WiPay sandbox test checkout",
    description=(
        "Creates a sandbox checkout of 1.00 XCD with no booking or customer. Its verified "
        "success records the sandbox proof that live approval needs. The account must be "
        "set to sandbox and enabled."
    ),
    operation_id="paymentsStartWipayTestCheckout",
    responses={**WRITE_ERRORS, **_UNAVAILABLE},
)
async def start_wipay_test_checkout(
    *, session: SessionDep, org: PaymentsMerchantTester
) -> Any:
    result = await merchant_accounts.start_test_checkout(
        session, organisation_id=org.organisation_id, actor=org.user
    )
    await session.commit()
    return result


# --- Stripe Connect ---------------------------------------------------------------------


@router.post(
    "/org/connect/onboarding-links",
    response_model=schemas.ConnectOnboardingLinkPublic,
    summary="Start or resume Stripe onboarding",
    description=(
        "Creates the business's connected Stripe account on first use (New Zealand, the "
        "business as seller, full Stripe Dashboard) and returns a hosted onboarding link. "
        "Test mode only."
    ),
    operation_id="paymentsCreateConnectOnboardingLink",
    responses={
        **AUTHENTICATED,
        **_UNAVAILABLE,
        **_BAD_GATEWAY,
        **_CONNECT_RATE_LIMITED,
    },
    dependencies=[Depends(_CONNECT_FLAG)],
)
# Creates and links a Stripe account: 10 a minute per member.
@limiter.limit("10/minute", key_func=account_address)
async def create_connect_onboarding_link(
    *, request: Request, session: SessionDep, org: ConnectRateLimitedOrgManager
) -> Any:
    _ = request
    account_id = await connect_accounts.ensure_account(
        session, organisation_id=org.organisation_id
    )
    # Save the account before asking Stripe for a link: if the link request fails,
    # the account is kept and the retry reuses it.
    await session.commit()
    url = await connect_accounts.onboarding_link(account_id)
    return schemas.ConnectOnboardingLinkPublic(url=url)


@router.get(
    "/org/connect",
    response_model=schemas.ConnectStatusPublic,
    summary="Card payment set-up status",
    description=(
        "Whether the business can take card payments, what Stripe still needs from it, and "
        "the platform fee. Reads Stripe when the business has an account; `synced` is false "
        "when Stripe could not be read and the last stored state is shown."
    ),
    operation_id="paymentsGetConnectStatus",
    responses={**AUTHENTICATED, **_UNAVAILABLE, **_CONNECT_RATE_LIMITED},
    dependencies=[Depends(_CONNECT_FLAG)],
)
# Reads the account from Stripe when it is stale: 30 a minute per member.
@limiter.limit("30/minute", key_func=account_address)
async def get_connect_status(
    *, request: Request, session: SessionDep, org: ConnectRateLimitedOrgManager
) -> Any:
    _ = request
    result = await connect_accounts.status_for(
        session, organisation_id=org.organisation_id
    )
    await session.commit()
    return result


@router.get(
    "/org/disputes",
    response_model=schemas.DisputeListPublic,
    summary="Card disputes against the organisation",
    description=(
        "Disputes Stripe reported on the business's payments, newest first. Barrels does "
        "not answer or reverse them; the business responds in its Stripe Dashboard."
    ),
    operation_id="paymentsListDisputes",
    responses={**AUTHENTICATED},
    dependencies=[Depends(_CONNECT_FLAG)],
)
async def list_disputes(
    *, session: SessionDep, org: ConnectOrgManager, pagination: PaginationDep
) -> Any:
    rows, total = await connect_disputes.list_disputes(
        session,
        organisation_id=org.organisation_id,
        skip=pagination.skip,
        limit=pagination.limit,
    )
    return schemas.DisputeListPublic(
        data=rows, count=total, page=pagination.page, size=pagination.size
    )


# --- Stripe Connect webhook -----------------------------------------------------------


@router.post(
    "/public/webhooks/stripe-connect",
    response_model=schemas.PaymentCallbackAck,
    status_code=status.HTTP_200_OK,
    summary="Receive a Stripe Connect event",
    description=(
        "Events from connected accounts, verified with the Connect endpoint's own secret. "
        "Idempotent: a replayed event changes nothing and still answers 200. While Connect "
        "is switched off for a business, its account and dispute events are acknowledged "
        "and not applied; payments already taken on its account are still reconciled."
    ),
    operation_id="paymentsReceiveConnectWebhook",
    responses={
        400: {"model": ApiError, "description": "Invalid or stale signature"},
        503: {"description": "Stripe Connect is not configured or is unsafe"},
    },
    include_in_schema=False,
)
async def receive_connect_webhook(*, session: SessionDep, request: Request) -> Any:
    body = await request.body()
    await connect_webhook.process_connect_webhook(
        session, headers=request.headers, body=body
    )
    await session.commit()
    return schemas.PaymentCallbackAck()


# --- provider callbacks ---------------------------------------------------------------


@router.post(
    "/public/webhooks/{provider}",
    response_model=schemas.PaymentCallbackAck,
    status_code=status.HTTP_200_OK,
    summary="Receive a payment provider callback",
    description=(
        "Verified by the provider's signature. Idempotent: a replayed event "
        "changes nothing and still answers 200."
    ),
    operation_id="paymentsReceiveWebhook",
    responses={
        400: {"model": ApiError, "description": "Invalid or stale signature"},
        404: {"model": ApiError, "description": "Unknown provider"},
        503: {"description": "The provider is not configured or is unsafe"},
    },
    include_in_schema=False,
)
async def receive_webhook(
    *, session: SessionDep, request: Request, provider: str
) -> Any:
    body = await request.body()
    await service.process_callback(
        session, provider_key=provider, headers=request.headers, body=body
    )
    await session.commit()
    return schemas.PaymentCallbackAck()


@router.get(
    "/public/returns/wipay",
    status_code=status.HTTP_303_SEE_OTHER,
    summary="WiPay sends the customer back here",
    description=(
        "Verifies WiPay's hash for the payment, records it once, then redirects the "
        "customer to the business's own page. A return that does not verify changes "
        "nothing and answers 400."
    ),
    operation_id="paymentsWipayReturn",
    responses={
        400: {"model": ApiError, "description": "The return does not verify"},
        404: {"model": ApiError, "description": "Unknown payment"},
        503: {"description": "The business's WiPay account is not usable"},
    },
    include_in_schema=False,
)
async def wipay_return(*, session: SessionDep, request: Request) -> Any:
    result = await service.process_wipay_return(session, params=request.query_params)
    # Commit first: a verified capture is kept whatever happens to the redirect.
    await session.commit()
    if result.target is not None:
        return RedirectResponse(
            url=result.target, status_code=status.HTTP_303_SEE_OTHER
        )
    if result.verified:
        # The payment or proof is recorded: never a 503 for it (#1671 item 6). With no
        # address there is nowhere to send the customer, so the page says so, names no
        # address and carries no personal data.
        return HTMLResponse(
            "<!doctype html><meta charset=utf-8><title>Payment received</title>"
            "<p>We're confirming your payment. You can close this page.</p>"
        )
    raise ProviderUnavailableError("The return addresses for this payment are not set")


# --- administration -------------------------------------------------------------------


@router.post(
    "/admin/merchant-accounts/{organisation_id}/{provider}/live-approval",
    response_model=schemas.MerchantAccountPublic,
    summary="Approve or withdraw live payments for a business",
    description=(
        "The owner's switch. Approval needs a verified sandbox payment first (409 "
        "otherwise). Withdrawing it stops new live checkouts at once."
    ),
    operation_id="paymentsAdminSetLiveApproval",
    responses={**AUTHENTICATED, **CONFLICT},
)
async def admin_set_live_approval(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    _owner: StepUpAdminUser,
    organisation_id: str,
    provider: MerchantProvider,
    payload: schemas.MerchantLiveApproval,
) -> Any:
    # #2124: the owner's switch is superuser-only and needs an MFA-verified session
    # (ADR-0027). The permission key alone is not enough: any role could be granted it.
    del provider  # the path names the provider; WiPay is the only one
    require_permission(
        current_user=current_user, permission_key="payments.live.approve"
    )
    result = await merchant_accounts.set_live_approval(
        session,
        organisation_id=organisation_id,
        approved=payload.approved,
        actor=current_user,
    )
    await session.commit()
    return result


@router.get(
    "/admin/intents",
    response_model=schemas.PaymentIntentListPublic,
    summary="List every payment",
    description=(
        "Needs `payments.admin.read` (superusers hold it). All organisations' payments, "
        "optionally for one."
    ),
    operation_id="paymentsAdminListIntents",
    responses={**AUTHENTICATED},
)
async def admin_list_intents(
    *,
    session: SessionDep,
    _admin: PaymentsAdminReader,
    pagination: PaginationDep,
    organisation_id: Annotated[str | None, Query(max_length=100)] = None,
    status_filter: Annotated[IntentStatus | None, Query(alias="status")] = None,
) -> Any:
    rows, total = await service.list_intents(
        session,
        organisation_id=organisation_id,
        status=status_filter,
        source_type=None,
        source_id=None,
        skip=pagination.skip,
        limit=pagination.limit,
    )
    return schemas.PaymentIntentListPublic(
        data=rows, count=total, page=pagination.page, size=pagination.size
    )


@router.get(
    "/admin/ledger",
    response_model=schemas.PaymentLedgerListPublic,
    summary="List ledger entries",
    description="Needs `payments.admin.read` (superusers hold it). The append-only ledger, newest first.",
    operation_id="paymentsAdminListLedger",
    responses={**AUTHENTICATED},
)
async def admin_list_ledger(
    *,
    session: SessionDep,
    _admin: PaymentsAdminReader,
    pagination: PaginationDep,
    organisation_id: Annotated[str | None, Query(max_length=100)] = None,
    kind: LedgerKind | None = None,
) -> Any:
    rows, total = await service.list_ledger(
        session,
        organisation_id=organisation_id,
        kind=kind,
        skip=pagination.skip,
        limit=pagination.limit,
    )
    return schemas.PaymentLedgerListPublic(
        data=rows, count=total, page=pagination.page, size=pagination.size
    )


@router.get(
    "/admin/balances",
    response_model=schemas.PaymentBalanceListPublic,
    summary="What Barrels holds for each organisation",
    description="Needs `payments.admin.read` (superusers hold it). Ledger balances per organisation and currency.",
    operation_id="paymentsAdminListBalances",
    responses={**AUTHENTICATED},
)
async def admin_list_balances(
    *, session: SessionDep, _admin: PaymentsAdminReader
) -> Any:
    return schemas.PaymentBalanceListPublic(data=await service.balances(session, None))


@router.post(
    "/admin/connect/accounts/{organisation_id}/platform-fee",
    response_model=schemas.ConnectFeePublic,
    summary="Set the Barrels platform fee for a business",
    description=(
        "The fee taken from each card payment, in basis points, at most the platform cap. "
        "New Zealand businesses only. The business keeps the rest and Stripe's own fees."
    ),
    operation_id="paymentsAdminSetPlatformFee",
    responses={**AUTHENTICATED, **BAD_REQUEST, **NOT_FOUND},
)
async def admin_set_platform_fee(
    *,
    session: SessionDep,
    current_user: CurrentUser,
    _step_up: StepUpAdminUser,
    organisation_id: str,
    payload: schemas.ConnectPlatformFeeUpdate,
) -> Any:
    require_permission(
        current_user=current_user, permission_key="payments.connect.fees"
    )
    # Checked for the business the fee is set on, not the caller.
    await connect_accounts.require_connect_enabled(session, organisation_id)
    row = await connect_accounts.set_platform_fee(
        session,
        organisation_id=organisation_id,
        fee_bps=payload.platform_fee_bps,
        actor=current_user,
    )
    await session.commit()
    return connect_accounts.fee_public(row)


@router.post(
    "/admin/payouts",
    response_model=schemas.PaymentLedgerEntryPublic,
    status_code=status.HTTP_201_CREATED,
    summary="Record a payout to an organisation",
    description=(
        "Needs `payments.payouts.create` (superusers hold it), an MFA session and a "
        "fresh step-up (403 `step_up_required`). Appends a payout entry after Barrels "
        "has paid the organisation. It cannot exceed what the organisation is owed."
    ),
    operation_id="paymentsAdminCreatePayout",
    responses={**WRITE_ERRORS},
)
async def admin_create_payout(
    *,
    session: SessionDep,
    admin: PaymentsPayoutCreator,
    payload: schemas.PaymentPayoutCreate,
) -> Any:
    result = await service.create_payout(session, actor=admin, payload=payload)
    await session.commit()
    return result


@router.get(
    "/admin/reconciliation",
    response_model=schemas.PaymentReconciliationPublic,
    summary="Reconcile the ledger for a period",
    description=(
        "Needs `payments.admin.read` (superusers hold it). "
        "Per organisation and currency: opening balance, charges, refunds, fees, "
        "adjustments, payouts and closing balance for Grenada days start to end "
        "inclusive."
    ),
    operation_id="paymentsAdminGetReconciliation",
    responses={**AUTHENTICATED, **BAD_REQUEST},
)
async def admin_get_reconciliation(
    *,
    session: SessionDep,
    _admin: PaymentsAdminReader,
    start_date: date,
    end_date: date,
    organisation_id: Annotated[str | None, Query(max_length=100)] = None,
) -> Any:
    return await service.reconciliation(
        session,
        start_date=start_date,
        end_date=end_date,
        organisation_id=organisation_id,
    )


@router.get(
    "/admin/reconciliation.csv",
    response_class=Response,
    status_code=status.HTTP_200_OK,
    summary="Export the reconciliation as CSV",
    description=(
        "Needs `payments.admin.read` (superusers hold it). The reconciliation report as "
        "a spreadsheet-ready CSV download."
    ),
    operation_id="paymentsAdminGetReconciliationCsv",
    responses={
        **AUTHENTICATED,
        200: {"content": {"text/csv": {"schema": {"type": "string"}}}},
    },
)
async def admin_get_reconciliation_csv(
    *,
    session: SessionDep,
    _admin: PaymentsAdminReader,
    start_date: date,
    end_date: date,
    organisation_id: Annotated[str | None, Query(max_length=100)] = None,
) -> Response:
    report = await service.reconciliation(
        session,
        start_date=start_date,
        end_date=end_date,
        organisation_id=organisation_id,
    )
    return Response(
        content=service.reconciliation_csv(report),
        media_type="text/csv",
        headers={
            "Content-Disposition": (
                f'attachment; filename="reconciliation-{start_date}-{end_date}.csv"'
            )
        },
    )
