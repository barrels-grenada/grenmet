"""Payments core (ADR-0027): intents, callbacks, refunds, ledger, reconciliation.

Money is integer minor units. Funds are held on Barrels' merchant account; the
ledger records what each organisation is owed and payouts are manual entries.
Service functions flush and never commit: routers commit.
"""

import csv
import hashlib
import io
import json
import logging
import time as time_module
import uuid
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from typing import Any

import sqlalchemy as sa
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src import db_timeouts, outbox
from src.auth.models import User
from src.organisations.models import PlatformOrganisation
from src.utils.datetime import utc_now
from src.utils.timezones import GRENADA, local_to_utc
from src.webhooks_out import service as webhook_service

from . import return_urls, schemas, transitions
from .config import payments_settings
from .connect import accounts as connect_accounts
from .exceptions import (
    IntentNotFoundError,
    ManualRefundRequiredError,
    PaymentsConflictError,
    PaymentsValidationError,
    ProviderRequestError,
    ProviderUnavailableError,
    RefundFailedAtProvider,
)
from .models import (
    Attempt,
    AttemptStatus,
    Intent,
    IntentStatus,
    LedgerEntry,
    LedgerKind,
    MerchantEnvironment,
    ProviderKey,
    Refund,
    RefundStatus,
)
from .providers import registry, wipay
from .providers.base import (
    EventKind,
    PaymentProvider,
    ProviderEvent,
    ProviderRefund,
    RefundListing,
)

logger = logging.getLogger(__name__)

#: Outbox topic enqueued, in the transaction that records the charge, for a
#: source type whose owning domain must react to a captured payment. Payments
#: imports no consumer: the consumer registers a handler for the topic.
PAID_TOPICS = {
    "bookings.deposit": "bookings.deposit_paid",
    "events.order": "events.order_paid",
}

#: Same idea for a recorded refund (dedupe key = refund id). A source type with
#: no entry is not told: Bookings starts its own refunds and needs no callback.
REFUND_TOPICS = {"events.order": "events.order_refunded"}

#: Refunds that still count against what can be handed back (SQL ``IN`` values).
_LIVE_REFUND = tuple(sorted(state.value for state in transitions.LIVE_REFUND_STATES))

#: Source types owned by another domain (it creates them through the service with
#: its own idempotency key and reacts to their payments): the generic org route
#: refuses them so nobody can plant a look-alike intent.
RESERVED_SOURCE_TYPES = frozenset(PAID_TOPICS) | frozenset(REFUND_TOPICS)


def reject_reserved_source(source_type: str) -> None:
    if source_type in RESERVED_SOURCE_TYPES:
        raise PaymentsValidationError(
            f"source_type {source_type} is reserved for the domain that owns it"
        )


async def require_generic_intent(
    session: AsyncSession, organisation_id: str, intent_id: uuid.UUID
) -> None:
    """Refuse an intent a product owns (``bookings.deposit``, ``events.order``, ...).

    The generic manual-payment and refund routes act for payments an organisation
    created itself; a product's payments move through that product's own routes and
    keys, so holding ``payments.manual.record`` or ``payments.refunds.create`` must
    not reach them (409). A missing intent is 404 as before."""
    intent = await _get_owned(session, organisation_id, intent_id, lock=False)
    if intent.source_type in RESERVED_SOURCE_TYPES:
        raise PaymentsConflictError(
            f"This payment belongs to {intent.source_type}; use that product to "
            "record or refund it"
        )


def hash_email(email: str) -> str:
    """SHA-256 hex of the trimmed, lower-cased address. The address is not kept."""
    return hashlib.sha256(email.strip().lower().encode()).hexdigest()


# --- reading ------------------------------------------------------------------------


def _captured() -> sa.ScalarSelect[Any]:
    return (
        select(func.coalesce(func.sum(LedgerEntry.amount_minor), 0))
        .where(
            LedgerEntry.intent_id == Intent.id,
            LedgerEntry.kind == LedgerKind.CHARGE.value,
        )
        .correlate(Intent)
        .scalar_subquery()
    )


def _refunded() -> sa.ScalarSelect[Any]:
    return (
        select(func.coalesce(func.sum(Refund.amount_minor), 0))
        .where(Refund.intent_id == Intent.id, Refund.status.in_(_LIVE_REFUND))
        .correlate(Intent)
        .scalar_subquery()
    )


def _platform_money() -> Any:
    """Ledger rows for money Barrels holds. A payment on a business's own connected
    account (ADR-0027, Connect) and a WiPay payment (the business's own WiPay account)
    are the business's money, not Barrels': their rows stay for that payment's own
    totals and refunds, but balances, payouts and the reconciliation's ledger totals
    leave them out."""
    connected_intents = select(Intent.id).where(
        sa.or_(
            Intent.connected_account_id.is_not(None),
            # WiPay money goes straight to the business's own WiPay account: Barrels
            # never holds it, so a WiPay row must not be paid out from the platform.
            Intent.provider == ProviderKey.WIPAY.value,
        )
    )
    return sa.or_(
        LedgerEntry.intent_id.is_(None),
        LedgerEntry.intent_id.not_in(connected_intents),
    )


def _intent_select() -> sa.Select[Any]:
    return select(
        Intent, _captured().label("captured_minor"), _refunded().label("refunded_minor")
    )


def _public(row: Any) -> schemas.PaymentIntentPublic:
    intent: Intent = row[0]
    return schemas.PaymentIntentPublic(
        id=intent.id,
        organisation_id=intent.organisation_id,
        amount_minor=intent.amount_minor,
        currency=intent.currency,
        status=transitions.stored_state(IntentStatus, intent.status),
        provider=ProviderKey(intent.provider),
        source_type=intent.source_type,
        source_id=intent.source_id,
        metadata=intent.metadata_,
        captured_minor=int(row[1]),
        refunded_minor=int(row[2]),
        created_at=intent.created_at,
        updated_at=intent.updated_at,
    )


async def _public_by_id(
    session: AsyncSession, intent_id: uuid.UUID
) -> schemas.PaymentIntentPublic:
    row = (await session.execute(_intent_select().where(Intent.id == intent_id))).one()
    return _public(row)


async def list_intents(
    session: AsyncSession,
    *,
    organisation_id: str | None,
    status: IntentStatus | None,
    source_type: str | None,
    source_id: str | None,
    skip: int,
    limit: int,
) -> tuple[list[schemas.PaymentIntentPublic], int]:
    conditions = []
    if organisation_id is not None:
        conditions.append(Intent.organisation_id == organisation_id)
    if status is not None:
        conditions.append(Intent.status == status.value)
    if source_type is not None:
        conditions.append(Intent.source_type == source_type)
    if source_id is not None:
        conditions.append(Intent.source_id == source_id)
    total = (
        await session.execute(
            select(func.count()).select_from(Intent).where(*conditions)
        )
    ).scalar_one()
    rows = (
        await session.execute(
            _intent_select()
            .where(*conditions)
            .order_by(Intent.created_at.desc(), Intent.id)
            .offset(skip)
            .limit(limit)
        )
    ).all()
    return [_public(row) for row in rows], total


async def _get_owned(
    session: AsyncSession, organisation_id: str, intent_id: uuid.UUID, *, lock: bool
) -> Intent:
    """The intent if it belongs to the organisation; otherwise 404 (never 403)."""
    statement = select(Intent).where(
        Intent.id == intent_id, Intent.organisation_id == organisation_id
    )
    if lock:
        # Refresh a copy this session already holds: callers check the status
        # after taking the lock, and a stale one would let them act twice.
        statement = statement.with_for_update().execution_options(
            populate_existing=True
        )
    intent = (await session.execute(statement)).scalar_one_or_none()
    if intent is None:
        raise IntentNotFoundError()
    return intent


async def get_intent_detail(
    session: AsyncSession, organisation_id: str, intent_id: uuid.UUID
) -> schemas.PaymentIntentDetailPublic:
    await _get_owned(session, organisation_id, intent_id, lock=False)
    attempts = (
        (
            await session.execute(
                select(Attempt)
                .where(Attempt.intent_id == intent_id)
                .order_by(Attempt.created_at, Attempt.id)
            )
        )
        .scalars()
        .all()
    )
    refunds = (
        (
            await session.execute(
                select(Refund)
                .where(Refund.intent_id == intent_id)
                .order_by(Refund.created_at, Refund.id)
            )
        )
        .scalars()
        .all()
    )
    return schemas.PaymentIntentDetailPublic(
        intent=await _public_by_id(session, intent_id),
        attempts=[
            schemas.PaymentAttemptPublic(
                id=a.id,
                provider=ProviderKey(a.provider),
                status=transitions.stored_state(AttemptStatus, a.status),
                failure_code=a.failure_code,
                created_at=a.created_at,
            )
            for a in attempts
        ],
        refunds=[_refund_public(r) for r in refunds],
    )


def _refund_public(refund: Refund) -> schemas.PaymentRefundPublic:
    return schemas.PaymentRefundPublic(
        id=refund.id,
        intent_id=refund.intent_id,
        amount_minor=refund.amount_minor,
        reason=refund.reason,
        status=transitions.stored_state(RefundStatus, refund.status),
        created_at=refund.created_at,
        refunded_on=refund.refunded_on,
    )


# --- creating -------------------------------------------------------------------------


async def create_intent(
    session: AsyncSession,
    *,
    organisation_id: str,
    actor: User | None,
    payload: schemas.PaymentIntentCreate,
    checkout_title: str | None = None,
    allow_sandbox_test: bool = False,
    checkout_expires_at: datetime | None = None,
) -> schemas.PaymentCheckoutPublic:
    """Create an intent (idempotent per organisation and ``idempotency_key``).

    A repeat with the same key and the same request returns the first intent; the
    same key with a different request is a 409. ``actor`` is the signed-in member,
    or ``None`` when the system acts for an anonymous customer (a public booking
    deposit): ``created_by_user_id`` is then NULL. ``checkout_title`` is the human
    name the buyer sees on the hosted checkout (not stored; no personal data).
    ``checkout_expires_at`` (naive UTC) ends the hosted checkout at that moment.
    """
    # A repeat with the same key returns the original, even after the rail was
    # switched off: the replay is looked up before the provider is resolved.
    existing = await _by_idempotency_key(
        session, organisation_id, payload.idempotency_key
    )
    if existing is not None:
        return await _replay(session, existing, payload)
    # Resolve the provider before any row exists, so an unavailable rail fails cleanly.
    provider = await registry.provider_for(
        session,
        organisation_id=organisation_id,
        key=payload.provider.value,
        allow_sandbox_test=allow_sandbox_test,
    )

    # Stripe Connect (ADR-0027): a business with a connected account is charged on
    # it, with its platform fee. A business without one keeps the platform charge.
    route = None
    if payload.provider is ProviderKey.STRIPE:
        route = await connect_accounts.charge_route(
            session,
            organisation_id=organisation_id,
            amount_minor=payload.amount_minor,
            currency=payload.currency,
        )
    intent = Intent(
        organisation_id=organisation_id,
        amount_minor=payload.amount_minor,
        currency=payload.currency,
        provider=payload.provider.value,
        connected_account_id=route.connected_account_id if route else None,
        application_fee_minor=route.application_fee_minor if route else None,
        provider_environment=provider.environment
        if isinstance(provider, wipay.WiPayProvider)
        else None,
        merchant_config_version=provider.config_version
        if isinstance(provider, wipay.WiPayProvider)
        else None,
        source_type=payload.source_type,
        source_id=payload.source_id,
        customer_email_hash=hash_email(payload.customer_email)
        if payload.customer_email
        else None,
        metadata_=dict(payload.metadata),
        idempotency_key=payload.idempotency_key,
        created_by_user_id=actor.id if actor else None,
    )
    try:
        async with session.begin_nested():
            session.add(intent)
            await session.flush()
    except IntegrityError:
        # A concurrent request used the same key between our read and insert.
        existing = await _by_idempotency_key(
            session, organisation_id, payload.idempotency_key
        )
        if existing is None:
            raise
        return await _replay(session, existing, payload)

    start = await provider.create_payment(
        intent, title=checkout_title, expires_at=checkout_expires_at
    )
    intent.provider_ref = start.provider_ref
    intent.checkout_url = start.checkout_url
    if start.checkout_url is not None:
        transitions.move_intent(
            intent,
            "checkout",
            refusal="This payment cannot start a checkout",
        )
        session.add(
            Attempt(
                intent_id=intent.id,
                provider=intent.provider,
                provider_ref=start.provider_ref,
            )
        )
    await session.flush()
    logger.info(
        "payment intent created",
        extra={
            "intent_id": str(intent.id),
            "organisation_id": organisation_id,
            "provider": intent.provider,
        },
    )
    return schemas.PaymentCheckoutPublic(
        intent=await _public_by_id(session, intent.id),
        checkout_url=intent.checkout_url,
    )


async def _by_idempotency_key(
    session: AsyncSession, organisation_id: str, key: str
) -> Intent | None:
    return (
        await session.execute(
            select(Intent).where(
                Intent.organisation_id == organisation_id,
                Intent.idempotency_key == key,
            )
        )
    ).scalar_one_or_none()


async def _replay(
    session: AsyncSession, existing: Intent, payload: schemas.PaymentIntentCreate
) -> schemas.PaymentCheckoutPublic:
    same = (
        existing.amount_minor == payload.amount_minor
        and existing.currency == payload.currency
        and existing.provider == payload.provider.value
        and existing.source_type == payload.source_type
        and existing.source_id == payload.source_id
    )
    if not same:
        raise PaymentsConflictError(
            "This idempotency key was already used for a different payment"
        )
    return schemas.PaymentCheckoutPublic(
        intent=await _public_by_id(session, existing.id),
        checkout_url=existing.checkout_url,
    )


# --- lookups for consuming domains ----------------------------------------------------


async def find_by_source(
    session: AsyncSession,
    *,
    organisation_id: str,
    source_type: str,
    source_id: str,
    idempotency_key: str | None = None,
) -> schemas.PaymentIntentPublic | None:
    """The newest intent sold for ``(source_type, source_id)``, or None. With
    ``idempotency_key`` the consumer's own intent is returned instead, whatever
    other intents share the source."""
    row = (
        await session.execute(
            _intent_select()
            .where(
                Intent.organisation_id == organisation_id,
                Intent.source_type == source_type,
                Intent.source_id == source_id,
                *(
                    [Intent.idempotency_key == idempotency_key]
                    if idempotency_key is not None
                    else []
                ),
            )
            .order_by(Intent.created_at.desc(), Intent.id)
            .limit(1)
        )
    ).first()
    return _public(row) if row else None


async def find_by_idempotency_keys(
    session: AsyncSession,
    *,
    organisation_ids: set[str],
    source_type: str,
    idempotency_keys: set[str],
) -> dict[tuple[str, str], schemas.PaymentIntentPublic]:
    """Many consumers' own intents in one query, keyed ``(organisation id,
    idempotency key)``. Same totals as ``find_by_source`` with a key."""
    if not idempotency_keys:
        return {}
    rows = (
        await session.execute(
            _intent_select().where(
                Intent.organisation_id.in_(organisation_ids),
                Intent.source_type == source_type,
                Intent.idempotency_key.in_(idempotency_keys),
            )
        )
    ).all()
    return {
        (row[0].organisation_id, row[0].idempotency_key): _public(row) for row in rows
    }


async def lock_intent_by_key(
    session: AsyncSession, *, organisation_id: str, idempotency_key: str
) -> Intent | None:
    """The organisation's intent with this idempotency key, row-locked and read
    fresh (so a payment recorded a moment ago is seen), or None. Unlike
    ``find_by_source`` this never picks "the newest" of several intents."""
    return (
        await session.execute(
            select(Intent)
            .where(
                Intent.organisation_id == organisation_id,
                Intent.idempotency_key == idempotency_key,
            )
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()


async def cancel_open_intent(
    session: AsyncSession,
    *,
    organisation_id: str,
    source_type: str,
    source_id: str,
    idempotency_key: str | None = None,
) -> bool:
    """Stop collecting for a sale that no longer exists.

    Locks the intent, then cancels it while it is unpaid. Returns False when the
    payment already succeeded (the caller must not drop the sale); True when
    there is no intent, it was already finished unpaid, or it is now cancelled."""
    intent = (
        await session.execute(
            select(Intent)
            .where(
                Intent.organisation_id == organisation_id,
                Intent.source_type == source_type,
                Intent.source_id == source_id,
                *(
                    [Intent.idempotency_key == idempotency_key]
                    if idempotency_key is not None
                    else []
                ),
            )
            .order_by(Intent.created_at.desc(), Intent.id)
            .limit(1)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one_or_none()
    if intent is None:
        return True
    state = transitions.stored_state(IntentStatus, intent.status)
    if state is IntentStatus.SUCCEEDED:
        return False
    if transitions.can_intent(state, "cancel"):
        transitions.move_intent(intent, "cancel")
        await session.flush()
    return True


# --- ledger helpers -------------------------------------------------------------------


async def _ledger_event_exists(
    session: AsyncSession, provider: str, event_id: str
) -> bool:
    return (
        await session.execute(
            select(LedgerEntry.id).where(
                LedgerEntry.provider == provider,
                LedgerEntry.provider_event_id == event_id,
            )
        )
    ).first() is not None


def _entry(
    intent: Intent,
    *,
    kind: LedgerKind,
    amount_minor: int,
    provider: str,
    event_id: str,
    actor: User | None = None,
    refund_id: uuid.UUID | None = None,
    reference: str | None = None,
    note: str | None = None,
) -> LedgerEntry:
    return LedgerEntry(
        organisation_id=intent.organisation_id,
        intent_id=intent.id,
        refund_id=refund_id,
        kind=kind.value,
        amount_minor=amount_minor,
        currency=intent.currency,
        provider=provider,
        provider_event_id=event_id,
        reference=reference,
        note=note,
        created_by_user_id=actor.id if actor else None,
    )


async def _mark_attempt(
    session: AsyncSession,
    intent: Intent,
    status: AttemptStatus,
    failure_code: str | None = None,
) -> None:
    attempt = (
        await session.execute(
            select(Attempt)
            .where(
                Attempt.intent_id == intent.id,
                Attempt.status == AttemptStatus.STARTED.value,
            )
            .order_by(Attempt.created_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    if attempt is None:
        # No started try to settle: record one that began and ended here.
        attempt = Attempt(
            intent_id=intent.id,
            provider=intent.provider,
            status=AttemptStatus.STARTED.value,
        )
        session.add(attempt)
    transitions.move_attempt(attempt, status)
    attempt.failure_code = failure_code


async def _capture(
    session: AsyncSession,
    intent: Intent,
    *,
    action: transitions.IntentAction,
    provider: str,
    event_id: str,
    actor: User | None,
    payment_ref: str | None = None,
    reference: str | None = None,
    note: str | None = None,
) -> None:
    transitions.move_intent(intent, action)
    if payment_ref:
        intent.provider_payment_ref = payment_ref
    await _mark_attempt(session, intent, AttemptStatus.SUCCEEDED)
    session.add(
        _entry(
            intent,
            kind=LedgerKind.CHARGE,
            amount_minor=intent.amount_minor,
            provider=provider,
            event_id=event_id,
            actor=actor,
            reference=reference,
            note=note,
        )
    )
    await session.flush()
    await _emit_payment_event(session, intent, "payment.succeeded")
    topic = PAID_TOPICS.get(intent.source_type)
    if topic is not None and intent.source_id:
        # Same transaction as the charge: the consumer sees the payment or neither.
        await outbox.enqueue(
            session,
            topic=topic,
            payload={"intent_id": str(intent.id), "source_id": intent.source_id},
            dedupe_key=str(intent.id),
            organisation_id=intent.organisation_id,
        )


async def _enqueue_refund_topic(
    session: AsyncSession, intent: Intent, refund_id: uuid.UUID, *, suffix: str = ""
) -> None:
    """Tell the owning domain about a refund (or a change to it), in the transaction
    that records it. ``suffix`` keys a later transition of the same refund apart."""
    topic = REFUND_TOPICS.get(intent.source_type)
    if topic is None or not intent.source_id:
        return
    await outbox.enqueue(
        session,
        topic=topic,
        payload={
            "intent_id": str(intent.id),
            "source_id": intent.source_id,
            "refund_id": str(refund_id),
        },
        dedupe_key=f"{refund_id}{suffix}",
        organisation_id=intent.organisation_id,
    )


async def _emit_payment_event(
    session: AsyncSession,
    intent: Intent,
    event_type: str,
    *,
    refund_id: uuid.UUID | None = None,
    refunded_minor: int | None = None,
) -> None:
    """Webhook for the organisation: ids, amounts and the source reference only."""
    data: dict[str, object] = {
        "payment_id": str(intent.id),
        "amount_minor": intent.amount_minor,
        "currency": intent.currency,
        "source_type": intent.source_type,
        "source_id": intent.source_id,
    }
    if refund_id is not None and refunded_minor is not None:
        data["refund_id"] = str(refund_id)
        data["refunded_amount_minor"] = refunded_minor
    await webhook_service.emit_event_safely(
        session,
        intent.organisation_id,
        event_type,
        data,
        event_id=f"{event_type}:{refund_id or intent.id}",
    )


# --- manual payments ------------------------------------------------------------------


async def record_manual_payment(
    session: AsyncSession,
    *,
    organisation_id: str,
    intent_id: uuid.UUID,
    actor: User,
    payload: schemas.ManualPaymentCreate,
) -> schemas.PaymentIntentPublic:
    """Staff record cash, a bank transfer or a cheque: the intent succeeds now."""
    intent = await _get_owned(session, organisation_id, intent_id, lock=True)
    if intent.provider != ProviderKey.MANUAL.value:
        raise PaymentsConflictError("Only manual payments can be recorded by staff")
    state = transitions.stored_state(IntentStatus, intent.status)
    if state is IntentStatus.SUCCEEDED:
        raise PaymentsConflictError("This payment has already been recorded")
    if state in transitions.UNPAID_ENDED_STATES:
        raise PaymentsConflictError("This payment can no longer be paid")
    await _capture(
        session,
        intent,
        action="record_manual",
        provider=ProviderKey.MANUAL.value,
        event_id=f"manual:{intent.id}",
        actor=actor,
        reference=payload.reference,
        note=payload.method.value,
    )
    logger.info(
        "manual payment recorded",
        extra={"intent_id": str(intent.id), "method": payload.method.value},
    )
    return await _public_by_id(session, intent.id)


# --- refunds --------------------------------------------------------------------------


async def refund_intent(
    session: AsyncSession,
    *,
    organisation_id: str,
    intent_id: uuid.UUID,
    actor: User | None,
    payload: schemas.PaymentRefundCreate,
    refund_id: uuid.UUID | None = None,
) -> schemas.PaymentRefundPublic:
    """Hand money back. The total refunded can never exceed what was captured.

    ``actor`` is ``None`` when the system refunds (for example a booking
    deposit); the refund and ledger rows then record no user.

    ``refund_id`` lets a caller that retries (an outbox handler) derive the refund's
    id from its own request: a refund with that id on this intent is returned as it
    is, and the provider (Stripe uses ``refund-<id>`` as its idempotency key) never
    sees a second refund for the same request. A copy for another amount than the
    request asks for (the whole balance when none is given) is refused with 409, never
    returned (#2207). When our row for that id is missing
    (a lost commit, or the provider's key expired), the provider's refund list is read
    first: a copy it already holds is recorded instead of sent again, a copy it marked
    failed raises ``RefundFailedAtProvider``, and an incomplete list that does not
    show the id raises ``ProviderRequestError`` without sending anything (#1824)."""
    intent = await _get_owned(session, organisation_id, intent_id, lock=True)
    if intent.provider == ProviderKey.WIPAY.value:
        # WiPay has no refund API here (#2124): answer the manual-refund 409 before the
        # provider is resolved (a disabled account would answer 503) and before any
        # refund row is written.
        raise ManualRefundRequiredError()
    if refund_id is not None:
        if await session.get(Refund, refund_id) is None:
            # Our copy is gone (a lost commit, or the key expired at the provider):
            # the provider may still hold this refund, so ask before sending it again.
            await _adopt_provider_refund(session, intent, refund_id, payload=payload)
        existing = await session.get(Refund, refund_id)
        if existing is not None:
            if existing.intent_id != intent.id:
                raise PaymentsConflictError("That refund belongs to another payment")
            if existing.status == RefundStatus.FAILED.value:
                # Stripe replays the stored answer for this key, so a retry cannot
                # succeed: say so instead of reporting a refund that did not happen.
                raise RefundFailedAtProvider(
                    "That refund failed at the provider; refund again"
                )
            # The amount is the one resolved when the refund was first requested, never
            # the balance now (#2207).
            if not _same_request(
                payload, existing.amount_minor, existing.requested_full_balance
            ):
                raise _key_reused_for_other_amount()
            return _refund_public(existing)
    captured, refunded = await _totals(session, intent.id)
    if captured <= 0:
        raise PaymentsConflictError("Nothing has been collected on this payment")
    refundable = captured - refunded
    amount = payload.amount_minor if payload.amount_minor is not None else refundable
    if amount <= 0 or amount > refundable:
        raise PaymentsValidationError(
            f"Only {refundable} minor units can still be refunded on this payment"
        )

    provider = await registry.provider_for(
        session, organisation_id=intent.organisation_id, key=intent.provider
    )
    # Born pending: we have asked the provider and wait for its answer.
    refund = Refund(
        id=refund_id or uuid.uuid4(),
        intent_id=intent.id,
        amount_minor=amount,
        reason=payload.reason,
        status=RefundStatus.PENDING.value,
        requested_full_balance=payload.amount_minor is None,
        created_by_user_id=actor.id if actor else None,
    )
    session.add(refund)
    await session.flush()

    result = await provider.refund(
        intent,
        amount,
        refund.id,
        requested_full_balance=refund.requested_full_balance,
    )
    refund.provider_ref = result.provider_ref
    if result.status == "succeeded":
        transitions.move_refund(refund, RefundStatus.SUCCEEDED)
    session.add(
        _entry(
            intent,
            kind=LedgerKind.REFUND,
            amount_minor=-amount,
            provider=intent.provider,
            event_id=f"refund:{refund.id}",
            actor=actor,
            refund_id=refund.id,
            note=payload.reason,
        )
    )
    await session.flush()
    await _emit_payment_event(
        session,
        intent,
        "payment.refunded",
        refund_id=refund.id,
        refunded_minor=amount,
    )
    await _enqueue_refund_topic(session, intent, refund.id)
    logger.info(
        "payment refunded",
        extra={"intent_id": str(intent.id), "refund_id": str(refund.id)},
    )
    return _refund_public(refund)


async def record_wipay_refund(
    session: AsyncSession,
    *,
    organisation_id: str,
    intent_id: uuid.UUID,
    actor: User | None,
    payload: schemas.WiPayRefundRecord,
) -> schemas.PaymentRefundPublic:
    """Record a refund made in the WiPay dashboard (WiPay has no refund API, #1671 item 9).

    The intent is locked first, so the capture and its refunds cannot move under the
    check, and an advisory lock on the WiPay reference serialises two payments that name
    the same reference. The reference is the idempotency key: a repeat with the same
    amount and day returns the refund already recorded; another amount or day, or the
    reference on another payment, is a conflict. The total refunded can never exceed
    what was captured (422). Writes the refund row and one refund ledger entry keyed
    ``wipay-refund:<organisation>:<reference>``; no provider call is made."""
    intent = await _get_owned(session, organisation_id, intent_id, lock=True)
    if intent.provider != ProviderKey.WIPAY.value:
        raise PaymentsConflictError(
            "Only a WiPay payment has its refund recorded here; other payments are "
            "refunded through the refund route"
        )
    # The reference is unique per business: another business may use the same one.
    event_id = f"wipay-refund:{organisation_id}:{payload.wipay_reference}"
    await session.execute(select(func.pg_advisory_xact_lock(func.hashtext(event_id))))
    if payload.refunded_on > datetime.now(GRENADA).date():
        raise PaymentsValidationError("The refund date cannot be in the future")
    prior = await session.scalar(
        select(LedgerEntry).where(
            LedgerEntry.provider == ProviderKey.WIPAY.value,
            LedgerEntry.provider_event_id == event_id,
        )
    )
    if prior is not None:
        if prior.intent_id != intent.id or prior.refund_id is None:
            raise PaymentsConflictError(
                "That WiPay reference is already recorded on another payment"
            )
        recorded = await session.get(Refund, prior.refund_id)
        if (
            recorded is None
            or recorded.amount_minor != payload.amount_minor
            or recorded.refunded_on != payload.refunded_on
        ):
            raise PaymentsConflictError(
                "That WiPay reference is already recorded with another amount or day"
            )
        return _refund_public(recorded)
    captured, refunded = await _totals(session, intent.id)
    refundable = captured - refunded
    if captured <= 0 or payload.amount_minor > refundable:
        raise PaymentsValidationError(
            f"Only {max(refundable, 0)} minor units can still be refunded on this payment"
        )
    refund = Refund(
        id=uuid.uuid4(),
        intent_id=intent.id,
        amount_minor=payload.amount_minor,
        reason=payload.reason,
        status=RefundStatus.SUCCEEDED.value,
        provider_ref=payload.wipay_reference,
        refunded_on=payload.refunded_on,
        created_by_user_id=actor.id if actor else None,
    )
    session.add(refund)
    await session.flush()
    session.add(
        _entry(
            intent,
            kind=LedgerKind.REFUND,
            amount_minor=-payload.amount_minor,
            provider=ProviderKey.WIPAY.value,
            event_id=event_id,
            actor=actor,
            refund_id=refund.id,
            reference=payload.wipay_reference,
            note=payload.reason,
        )
    )
    await session.flush()
    await _emit_payment_event(
        session,
        intent,
        "payment.refunded",
        refund_id=refund.id,
        refunded_minor=payload.amount_minor,
    )
    await _enqueue_refund_topic(session, intent, refund.id)
    logger.info(
        "wipay refund recorded",
        extra={"intent_id": str(intent.id), "refund_id": str(refund.id)},
    )
    return _refund_public(refund)


def _same_request(
    payload: schemas.PaymentRefundCreate,
    amount_minor: int,
    requested_full_balance: bool,
) -> bool:
    """Whether a request under a key already used for this refund asks for that refund.
    A refund first requested without an amount (the whole balance then) matches a
    replay without one, and a replay with that same amount. A refund first requested
    with an amount matches only that amount, so a replay without one does not match.
    The amount is the one resolved at the first request, never the balance now (#2207).
    """
    if payload.amount_minor is None:
        return requested_full_balance
    return payload.amount_minor == amount_minor


def _key_reused_for_other_amount() -> PaymentsConflictError:
    return PaymentsConflictError(
        "This Idempotency-Key was used for a refund of another amount; "
        "refund again with a new key"
    )


async def _adopt_provider_refund(
    session: AsyncSession,
    intent: Intent,
    refund_id: uuid.UUID,
    *,
    payload: schemas.PaymentRefundCreate,
) -> None:
    """Before a refund under ``refund_id`` is sent (again), record the copy the provider
    already holds under that id, so no second refund is made. A copy the provider
    marked failed is not recorded and not sent again: the caller gets
    ``RefundFailedAtProvider``. Nothing is written for a failed copy, so a refund
    attempt that failed leaves no row behind. Only the refund under this id is read
    from the listing: other refunds are the reconciliation job's business."""
    provider = await registry.provider_for(
        session, organisation_id=intent.organisation_id, key=intent.provider
    )
    if not provider.refund_api:
        # No refund call here, so the provider never holds a refund under this id:
        # there is nothing to adopt (the refund itself is then refused, 409).
        return
    listing = await provider.list_refunds(intent)
    ours = [refund for refund in listing.refunds if refund.refund_id == refund_id]
    if any(
        transitions.PROVIDER_REFUND_STATE.get(refund.status) is RefundStatus.FAILED
        for refund in ours
    ):
        raise RefundFailedAtProvider("That refund failed at the provider; refund again")
    if not ours and not listing.complete:
        # The listing stopped early, so it cannot show whether this refund exists.
        raise ProviderRequestError(
            "The provider's refund list is incomplete; the refund was not sent"
        )
    if any(
        not _same_request(payload, refund.amount_minor, refund.requested_full_balance)
        for refund in ours
    ):
        # The copy is for another amount than this request: never serve it (#2207).
        raise _key_reused_for_other_amount()
    for refund in ours:
        await _reconcile_listed_refund(
            session, intent, refund, provider=intent.provider, event_id=None
        )


async def _totals(session: AsyncSession, intent_id: uuid.UUID) -> tuple[int, int]:
    row = (
        await session.execute(
            select(_captured().label("c"), _refunded().label("r"))
            .select_from(Intent)
            .where(Intent.id == intent_id)
        )
    ).one()
    return int(row.c), int(row.r)


# --- provider callbacks ---------------------------------------------------------------


def _names_connected_account(body: bytes) -> bool:
    """True when a webhook body carries an ``account`` field: Stripe sets it only on
    events from a connected account, never on the platform's own events."""
    try:
        loaded = json.loads(body)
    except ValueError:
        return False
    return isinstance(loaded, dict) and "account" in loaded


async def process_callback(
    session: AsyncSession,
    *,
    provider_key: str,
    headers: Mapping[str, str],
    body: bytes,
) -> str:
    """Verify and apply a provider callback; returns ``processed``, ``duplicate`` or
    ``ignored``. Raises 400 for a bad signature and 503 for an unsafe configuration.

    Idempotent: the ledger's unique ``(provider, provider_event_id)`` plus a row lock
    on the intent mean a replay changes nothing and still answers 2xx.
    """
    event = await registry.verify_callback(
        session, provider_key=provider_key, headers=headers, body=body
    )
    if _names_connected_account(body):
        # The platform endpoint never handles a connected account's event (the Connect
        # endpoint does). Dropped, and acknowledged so Stripe does not retry.
        logger.warning(
            "platform callback names a connected account; dropped",
            extra={"provider": event.provider, "event_id": event.event_id},
        )
        return "ignored"
    return await apply_event(session, event)


async def apply_event(
    session: AsyncSession,
    event: ProviderEvent,
    *,
    connected_account: str | None = None,
) -> str:
    """Apply a verified provider event (a callback, or WiPay's return; the body of
    ``process_callback``).

    ``connected_account`` is the Stripe connected account the event came from (the
    Connect endpoint), or None for the platform's own endpoint. A payment on a
    connected account is changed only by that account's events, and a platform event
    never changes one (ADR-0027, Connect). Returns ``processed``, ``duplicate`` or
    ``ignored``. Idempotent per ledger key."""
    if event.kind is EventKind.IGNORED:
        return "ignored"

    intent = await _locate(session, event)
    if intent is None:
        logger.warning(
            "callback for an unknown payment",
            extra={"provider": event.provider, "event_id": event.event_id},
        )
        return "ignored"
    if intent.connected_account_id != connected_account:
        logger.warning(
            "provider event for another account ignored",
            extra={"intent_id": str(intent.id), "event_id": event.event_id},
        )
        return "ignored"
    # Lock the row so concurrent deliveries of one event are serialised. ``_locate``
    # already loaded it, so refresh it: after waiting on the lock, a stale status
    # would let a twin event for the same sale credit it a second time.
    intent = (
        await session.execute(
            select(Intent)
            .where(Intent.id == intent.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one()
    if await _ledger_event_exists(session, event.provider, event.event_id):
        return "duplicate"

    if event.kind is EventKind.PAYMENT_SUCCEEDED:
        return await _apply_success(session, intent, event)
    if event.kind is EventKind.PAYMENT_FAILED:
        return await _apply_failure(session, intent, event)
    if event.kind is EventKind.REFUND_REPORTED:
        return await _apply_refund_reported(session, intent, event)
    return await _apply_refunded(session, intent, event)


@dataclass(frozen=True)
class WipayReturn:
    """Where the customer goes after WiPay's return. ``target`` is None when no return
    address is set for the payment; the capture (if any) has been applied either way."""

    target: str | None
    verified: bool


async def process_wipay_return(
    session: AsyncSession, *, params: Mapping[str, str]
) -> WipayReturn:
    """Verify and apply the customer's return from WiPay, and resolve where to send
    them. The redirect is resolved first, but a missing address never stops the capture:
    the router commits the session before it answers (a verified capture is kept)."""
    try:
        intent_id = uuid.UUID(hex=params.get("order_id") or "")
    except ValueError:
        raise IntentNotFoundError() from None
    intent = await session.get(Intent, intent_id)
    if intent is None or intent.provider != ProviderKey.WIPAY.value:
        raise IntentNotFoundError()
    event = await wipay.event_from_return(session, intent=intent, params=params)
    verified = event.kind is not EventKind.IGNORED
    address = return_urls.resolve(
        intent.source_type, intent.source_id, payments_settings
    )
    if verified and intent.provider_environment != MerchantEnvironment.LIVE.value:
        # Sandbox only (tests and the business's own test checkout): the return may credit.
        await apply_event(session, event)
    elif verified:
        # Live: the return is not trusted to credit (WiPay's hash on failed results and
        # its webhook delivery are unconfirmed; ADR-0027). Only the signed webhook credits.
        logger.info(
            "live WiPay return verified; not credited here",
            extra={"intent_id": str(intent.id)},
        )
    if address is None:
        logger.error(
            "no return address for a WiPay payment",
            extra={"intent_id": str(intent.id), "source_type": intent.source_type},
        )
        return WipayReturn(target=None, verified=verified)
    target = address.success_url if verified else address.cancel_url
    return WipayReturn(target=target, verified=verified)


async def wipay_ready(session: AsyncSession, organisation_id: str) -> bool:
    """True when the business can take WiPay payments now (see ``wipay.is_ready``)."""
    return await wipay.is_ready(session, organisation_id)


_REFUND_KINDS = frozenset({EventKind.REFUNDED, EventKind.REFUND_REPORTED})


async def _locate(session: AsyncSession, event: ProviderEvent) -> Intent | None:
    if event.kind in _REFUND_KINDS:
        return await _locate_refunded_payment(session, event)
    conditions = []
    if event.intent_id is not None:
        conditions.append(Intent.id == event.intent_id)
    if event.payment_ref:
        conditions.append(Intent.provider_payment_ref == event.payment_ref)
    if event.provider_ref:
        conditions.append(Intent.provider_ref == event.provider_ref)
    if not conditions:
        return None
    return (
        await session.execute(
            select(Intent)
            .where(Intent.provider == event.provider, sa.or_(*conditions))
            .limit(1)
        )
    ).scalar_one_or_none()


async def _locate_refunded_payment(
    session: AsyncSession, event: ProviderEvent
) -> Intent | None:
    """A refund event names its payment by the provider's payment intent; our
    metadata intent id is only a fallback. When both name a payment and they differ
    (or the metadata payment has a different provider payment), nothing is applied."""
    by_payment: Intent | None = None
    if event.payment_ref:
        by_payment = await session.scalar(
            select(Intent)
            .where(
                Intent.provider == event.provider,
                Intent.provider_payment_ref == event.payment_ref,
            )
            .limit(1)
        )
    by_metadata: Intent | None = None
    if event.intent_id is not None:
        by_metadata = await session.scalar(
            select(Intent).where(
                Intent.provider == event.provider, Intent.id == event.intent_id
            )
        )
    conflict = (
        by_payment is not None
        and by_metadata is not None
        and (by_payment.id != by_metadata.id)
    )
    if by_metadata is not None and event.payment_ref:
        recorded = by_metadata.provider_payment_ref
        conflict = conflict or (recorded is not None and recorded != event.payment_ref)
    if conflict:
        logger.error(
            "refund event names two payments; not applied",
            extra={"event_id": event.event_id},
        )
        return None
    return by_payment or by_metadata


async def _apply_success(
    session: AsyncSession, intent: Intent, event: ProviderEvent
) -> str:
    if not transitions.can_intent(
        transitions.stored_state(IntentStatus, intent.status), "capture"
    ):
        # Already captured by another event; never credit the same sale twice.
        _log_refused(intent, "capture", event)
        return "duplicate"
    if event.amount_minor != intent.amount_minor or (
        event.currency is not None and event.currency != intent.currency
    ):
        logger.error(
            "callback amount does not match the payment; not credited",
            extra={"intent_id": str(intent.id), "event_id": event.event_id},
        )
        return "ignored"
    await _capture(
        session,
        intent,
        action="capture",
        provider=event.provider,
        event_id=event.event_id,
        actor=None,
        payment_ref=event.payment_ref,
    )
    await wipay.note_capture(session, intent)
    return "processed"


async def _apply_failure(
    session: AsyncSession, intent: Intent, event: ProviderEvent
) -> str:
    if not transitions.can_intent(
        transitions.stored_state(IntentStatus, intent.status), "fail"
    ):
        # A late failure after a success (or a repeat of one): the money stands.
        _log_refused(intent, "fail", event)
        return "duplicate"
    transitions.move_intent(intent, "fail")
    if event.payment_ref and not intent.provider_payment_ref:
        intent.provider_payment_ref = event.payment_ref
    await _mark_attempt(session, intent, AttemptStatus.FAILED, event.failure_code)
    await session.flush()
    return "processed"


def _log_refused(
    intent: Intent, action: transitions.IntentAction, event: ProviderEvent
) -> None:
    """A provider report the table refuses is ignored, not an error: Stripe
    delivers events out of order and twice, and the webhook must still answer 2xx."""
    logger.info(
        "provider payment report ignored: the payment cannot move by this action",
        extra={
            "intent_id": str(intent.id),
            "event_id": event.event_id,
            "action": action,
            "status": intent.status,
        },
    )


_PROVIDER_REFUND_REASON = "Refunded at the payment provider"


async def _apply_refunded(
    session: AsyncSession, intent: Intent, event: ProviderEvent
) -> str:
    """Reconcile a ``charge.refunded`` event: the refunds it lists, then, only when
    the list is complete, the money the total says is missing.

    A charge's refunds are listed only when Stripe expands them, and webhook payloads
    are not expanded, so an event without a complete list is not reconciled from the
    total: a refund of ours could be the missing money, and a guess would write it
    under a random id and count it twice when our retry arrives. The retry writes it
    under our id instead."""
    changed = False
    for refund in event.refunds:
        if await _reconcile_listed_refund(
            session, intent, refund, provider=event.provider, event_id=event.event_id
        ):
            changed = True
    if not event.refunds_complete:
        if not event.refunds_listed:
            # Greppable: this is the symptom of a webhook endpoint that does not
            # subscribe to the refund.* events.
            logger.error(
                "charge.refunded without a refund list: the refund.created, "
                "refund.updated and refund.failed webhook subscription may be missing; "
                "not reconciled from the total",
                extra={"intent_id": str(intent.id), "event_id": event.event_id},
            )
        else:
            logger.error(
                "charge refund list is truncated; not reconciled from the total",
                extra={"intent_id": str(intent.id), "event_id": event.event_id},
            )
    else:
        total = event.refunded_total_minor or 0
        captured, recorded = await _totals(session, intent.id)
        missing = min(total, captured) - recorded
        if missing > 0:
            await _record_provider_refund(
                session,
                intent,
                provider=event.provider,
                amount_minor=missing,
                refund_id=uuid.uuid4(),
                provider_ref=None,
                event_id=event.event_id,
            )
            changed = True
    return "processed" if changed else "duplicate"


async def _apply_refund_reported(
    session: AsyncSession, intent: Intent, event: ProviderEvent
) -> str:
    """Reconcile a ``refund.created|updated|failed`` event: one refund, with our
    refund id in its metadata when we made it."""
    changed = False
    for refund in event.refunds:
        if await _reconcile_listed_refund(
            session, intent, refund, provider=event.provider, event_id=event.event_id
        ):
            changed = True
    return "processed" if changed else "duplicate"


async def _reconcile_listed_refund(
    session: AsyncSession,
    intent: Intent,
    refund: ProviderRefund,
    *,
    provider: str,
    event_id: str | None,
) -> bool:
    """One refund the provider reports (a webhook, or the reconciliation job's
    listing with ``event_id`` None). It is matched to our row by our refund id, then
    by the provider's refund id, and written once if we have none. The caller holds
    the intent lock. Returns True when it changed anything."""
    target = transitions.PROVIDER_REFUND_STATE.get(refund.status)
    if target is None or refund.amount_minor <= 0:
        return False
    existing: Refund | None = None
    if refund.refund_id is not None:
        existing = await session.get(Refund, refund.refund_id)
    if existing is None and refund.provider_ref:
        existing = await session.scalar(
            select(Refund)
            .where(
                Refund.intent_id == intent.id,
                Refund.provider_ref == refund.provider_ref,
            )
            .limit(1)
        )
    if existing is not None:
        if existing.intent_id != intent.id:
            logger.error(
                "provider refund names a refund of another payment; not recorded",
                extra={"intent_id": str(intent.id), "event_id": event_id},
            )
            return False
        return await _advance_refund(
            session,
            intent,
            existing,
            target,
            provider=provider,
            provider_ref=refund.provider_ref,
            event_id=event_id,
        )
    refund_id = refund.refund_id or uuid.uuid4()
    if target is RefundStatus.FAILED:
        # Nothing of ours to reverse: record that the provider's refund did not happen.
        await _record_provider_refund(
            session,
            intent,
            provider=provider,
            amount_minor=refund.amount_minor,
            refund_id=refund_id,
            provider_ref=refund.provider_ref,
            event_id=None,
            status=RefundStatus.FAILED,
        )
        return True
    # A refund is never recorded beyond what was captured (the total path caps the same way).
    captured, recorded = await _totals(session, intent.id)
    amount = min(refund.amount_minor, captured - recorded)
    if amount <= 0:
        logger.error(
            "provider refund exceeds what was captured; not recorded",
            extra={"intent_id": str(intent.id), "event_id": event_id},
        )
        return False
    if amount < refund.amount_minor:
        logger.error(
            "provider refund capped at what was captured",
            extra={"intent_id": str(intent.id), "event_id": event_id},
        )
    await _record_provider_refund(
        session,
        intent,
        provider=provider,
        amount_minor=amount,
        refund_id=refund_id,
        provider_ref=refund.provider_ref,
        event_id=None,
        status=target,
        requested_full_balance=refund.requested_full_balance,
    )
    return True


async def _advance_refund(
    session: AsyncSession,
    intent: Intent,
    row: Refund,
    target: RefundStatus,
    *,
    provider: str,
    provider_ref: str | None,
    event_id: str | None,
) -> bool:
    """Move our refund row to the provider's status, as the refund table allows.

    A row that is pending or succeeded is live and carries its ledger entry; a failed
    row carries none (its entry was reversed). Settled money is never moved back by a
    later report: a report the table refuses is ignored and logged with its event id."""
    changed = False
    if provider_ref and row.provider_ref is None:
        row.provider_ref = provider_ref
        changed = True
    current = transitions.stored_state(RefundStatus, row.status)
    if current is target:
        return changed
    if transitions.refund_refused(current, target):
        logger.info(
            "provider refund report ignored: the refund cannot move backwards",
            extra={
                "refund_id": str(row.id),
                "event_id": event_id,
                "from": current.value,
                "to": target.value,
            },
        )
        return changed
    if current is RefundStatus.PENDING and target is RefundStatus.SUCCEEDED:
        transitions.move_refund(row, RefundStatus.SUCCEEDED)
        return True
    if current is RefundStatus.PENDING and target is RefundStatus.FAILED:
        # Reverse the money the pending refund had taken off the balance.
        transitions.move_refund(row, RefundStatus.FAILED)
        session.add(
            _entry(
                intent,
                kind=LedgerKind.ADJUSTMENT,
                amount_minor=row.amount_minor,
                provider=provider,
                event_id=f"refund-failed:{row.id}",
                refund_id=row.id,
                note="Refund failed at the provider",
            )
        )
        await session.flush()
        await _enqueue_refund_topic(session, intent, row.id, suffix=":failed")
        return True
    if current is RefundStatus.FAILED and target is RefundStatus.SUCCEEDED:
        # The provider now says the money went back: take it off the balance again.
        transitions.move_refund(row, RefundStatus.SUCCEEDED)
        session.add(
            _entry(
                intent,
                kind=LedgerKind.REFUND,
                amount_minor=-row.amount_minor,
                provider=provider,
                event_id=f"refund-succeeded:{row.id}",
                refund_id=row.id,
                note="Refund succeeded at the provider after it was marked failed",
            )
        )
        await session.flush()
        await _emit_payment_event(
            session,
            intent,
            "payment.refunded",
            refund_id=row.id,
            refunded_minor=row.amount_minor,
        )
        await _enqueue_refund_topic(session, intent, row.id, suffix=":succeeded")
        return True
    # Every move the refund table allows has a branch above.
    return changed


async def _record_provider_refund(
    session: AsyncSession,
    intent: Intent,
    *,
    provider: str,
    amount_minor: int,
    refund_id: uuid.UUID,
    provider_ref: str | None,
    event_id: str | None,
    status: RefundStatus = RefundStatus.SUCCEEDED,
    requested_full_balance: bool = False,
) -> None:
    """Write a refund the provider made (not our call). A pending or succeeded one
    carries its ledger entry and the consumer notifications, as ``refund_intent``
    writes them; a failed one is only recorded. ``event_id`` is the ledger key for a
    total-based record; by default the key is the refund id, as ``refund_intent``
    uses. ``requested_full_balance`` is the provider's echo of an omitted amount."""
    refund = Refund(
        id=refund_id,
        intent_id=intent.id,
        amount_minor=amount_minor,
        reason=_PROVIDER_REFUND_REASON,
        status=status.value,
        provider_ref=provider_ref,
        requested_full_balance=requested_full_balance,
    )
    session.add(refund)
    await session.flush()
    if status is RefundStatus.FAILED:
        return
    session.add(
        _entry(
            intent,
            kind=LedgerKind.REFUND,
            amount_minor=-amount_minor,
            provider=provider,
            event_id=event_id or f"refund:{refund.id}",
            refund_id=refund.id,
        )
    )
    await session.flush()
    await _emit_payment_event(
        session,
        intent,
        "payment.refunded",
        refund_id=refund.id,
        refunded_minor=amount_minor,
    )
    await _enqueue_refund_topic(session, intent, refund.id)


# --- refund reconciliation against the provider (#869) --------------------------------

#: A refund we recorded this recently that the provider does not list yet is not
#: reported as a mismatch: our own refund call may still be committing.
REFUND_CHECK_GRACE = timedelta(hours=1)


@dataclass(frozen=True)
class RefundCheck:
    """What one reconciliation of a payment's refunds found."""

    intent_id: uuid.UUID
    #: Rows or ledger entries were written or moved to the provider's status.
    changed: bool
    #: Ours and the provider's refunded totals still differ afterwards (alerted).
    mismatch: bool
    #: False when the provider's listing was cut short (no totals were compared).
    complete: bool
    #: True when nothing was written because the payment has a refund row with no
    #: provider refund id (see ``reconcile_refunds``).
    skipped_legacy: bool = False


async def refund_check_candidates(
    session: AsyncSession, *, since: datetime, limit: int
) -> list[uuid.UUID]:
    """Captured provider payments created since ``since`` that the reconciliation
    job compares with the provider: never checked first, then the longest since
    their last check, so every payment in the window is reached in turn."""
    return list(
        await session.scalars(
            select(Intent.id)
            .where(
                Intent.provider == ProviderKey.STRIPE.value,
                Intent.status == IntentStatus.SUCCEEDED.value,
                Intent.provider_payment_ref.is_not(None),
                Intent.created_at >= since,
            )
            .order_by(
                Intent.refunds_checked_at.asc().nulls_first(),
                Intent.created_at.desc(),
                Intent.id,
            )
            .limit(limit)
        )
    )


async def _legacy_refund_ids(session: AsyncSession, intent_id: uuid.UUID) -> list[str]:
    """Refund rows of the payment (any status) that carry no provider refund id."""
    return [
        str(refund_id)
        for refund_id in await session.scalars(
            select(Refund.id).where(
                Refund.intent_id == intent_id, Refund.provider_ref.is_(None)
            )
        )
    ]


async def _mark_checked(
    session: AsyncSession, intent_id: uuid.UUID, moment: datetime
) -> None:
    # A bookkeeping stamp: keeps ``updated_at`` as it was.
    await session.execute(
        sa.update(Intent)
        .where(Intent.id == intent_id)
        .values(refunds_checked_at=moment, updated_at=Intent.updated_at)
        .execution_options(synchronize_session=False)
    )


async def reconcile_refunds(
    session: AsyncSession,
    intent_id: uuid.UUID,
    *,
    now: datetime | None = None,
    provider: PaymentProvider | None = None,
    stop: Callable[[], bool] | None = None,
) -> RefundCheck | None:
    """Compare one captured payment's refunds with the provider's full list (#869).

    A ``charge.refunded`` webhook lists at most ten refunds, so a refund beyond them
    is never recorded from the webhook. This reads every refund the provider holds
    for the payment (all pages) and reconciles each one with the same rule as the
    webhooks (``_reconcile_listed_refund``: our refund id, then the provider's
    refund id), so a run twice writes nothing the second time. Afterwards the
    refunded totals are compared and a difference is logged as an error (Sentry).

    **Legacy rows:** a payment with any refund row that has no provider refund id
    (written by the old total-based path, ``_apply_refunded`` without a complete
    list) gets no writes at all: that row cannot be matched, so the provider's copy
    of the same refund would be recorded a second time. It is logged (internal ids
    only) and its totals are still compared, so a real difference still alerts.

    The provider call runs with no transaction open and no lock held; the intent row
    is locked only to apply the result. Stamps ``refunds_checked_at`` and commits.
    Returns None for a payment that is not a captured provider payment. Raises
    ``ProviderUnavailableError`` when the provider is off (Stripe unset or not a
    test key) and ``ProviderRequestError`` when the provider call fails."""
    intent = await session.scalar(
        select(Intent)
        .where(Intent.id == intent_id)
        .execution_options(populate_existing=True)
    )
    if intent is None or not intent.provider_payment_ref:
        await session.rollback()
        return None
    if provider is None or provider.key != intent.provider:
        provider = registry.get_provider(intent.provider)
    # Keep the loaded values, then end the read so nothing is held across the call.
    session.expunge(intent)
    await session.rollback()
    listed_at = now or utc_now()
    listing = await provider.list_refunds(intent, stop=stop)

    locked = (
        await session.execute(
            select(Intent)
            .where(Intent.id == intent_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    ).scalar_one()
    legacy = await _legacy_refund_ids(session, intent_id)
    changed = False
    if legacy:
        logger.warning(
            "refund reconciliation skipped: refund rows without a provider refund id",
            extra={"intent_id": str(intent_id), "refund_ids": legacy},
        )
    else:
        for refund in listing.refunds:
            if await _reconcile_listed_refund(
                session, locked, refund, provider=locked.provider, event_id=None
            ):
                changed = True
    mismatch = False
    if listing.complete:
        mismatch = await _refund_mismatch(session, locked, listing, listed_at)
    else:
        logger.error(
            "provider refund listing incomplete; totals not compared",
            extra={"intent_id": str(intent_id)},
        )
    await _mark_checked(session, intent_id, listed_at)
    await session.commit()
    if changed:
        logger.info(
            "refunds reconciled from the provider listing",
            extra={"intent_id": str(intent_id)},
        )
    return RefundCheck(
        intent_id=intent_id,
        changed=changed,
        mismatch=mismatch,
        complete=listing.complete,
        skipped_legacy=bool(legacy),
    )


@dataclass
class RefundCheckRun:
    """Totals for one run of the refund reconciliation job."""

    checked: int = 0
    changed: int = 0
    mismatched: int = 0
    failed: int = 0
    #: Payments left untouched because of refund rows with no provider refund id.
    skipped_legacy: int = 0
    #: True when the run stopped at its time budget; the rest wait for the next run.
    partial: bool = False
    #: True when the provider is off (Stripe unset or not a test key): nothing ran.
    provider_off: bool = False


async def reconcile_recent_refunds(
    session: AsyncSession,
    *,
    now: datetime | None = None,
    clock: Callable[[], float] = time_module.monotonic,
) -> RefundCheckRun:
    """The daily job (#869): ``reconcile_refunds`` for captured provider payments of
    the last ``REFUND_RECONCILE_WINDOW_DAYS`` days, at most
    ``REFUND_RECONCILE_BATCH``, oldest-checked first, over one provider connection.

    One payment never stops the run: a provider error or any other failure is rolled
    back, logged and counted in ``failed``, and the payment is still stamped checked,
    so one that fails every time (a purged test payment answering 404) goes to the
    back of the queue instead of taking a slot at the front of every run. The run
    stops before ``REFUND_RECONCILE_BUDGET_SECONDS`` and is then ``partial``; a
    payment whose listing would page past the last
    ``REFUND_RECONCILE_PAGE_MARGIN_SECONDS`` stops paging and is treated as an
    incomplete listing (no totals compared)."""
    moment = now or utc_now()
    started = clock()
    run = RefundCheckRun()
    candidates = await refund_check_candidates(
        session,
        since=moment - timedelta(days=payments_settings.REFUND_RECONCILE_WINDOW_DAYS),
        limit=payments_settings.REFUND_RECONCILE_BATCH,
    )
    await session.rollback()
    if not candidates:
        return run
    if len(candidates) >= payments_settings.REFUND_RECONCILE_BATCH:
        logger.warning(
            "refund reconciliation batch is full; the rest wait for a later run",
            extra={"batch": payments_settings.REFUND_RECONCILE_BATCH},
        )
    try:
        provider = registry.get_provider(ProviderKey.STRIPE.value)
    except ProviderUnavailableError:
        logger.info("refund reconciliation skipped: the provider is off")
        run.provider_off = True
        return run
    budget = payments_settings.REFUND_RECONCILE_BUDGET_SECONDS
    margin = payments_settings.REFUND_RECONCILE_PAGE_MARGIN_SECONDS

    def out_of_time() -> bool:
        return budget - (clock() - started) < margin

    async with provider.batch():
        for intent_id in candidates:
            if clock() - started >= payments_settings.REFUND_RECONCILE_BUDGET_SECONDS:
                run.partial = True
                logger.warning(
                    "refund reconciliation stopped at its time budget",
                    extra={
                        "checked": run.checked,
                        "left": len(candidates) - run.checked,
                    },
                )
                break
            await _reconcile_one(
                session, intent_id, moment, provider, run, stop=out_of_time
            )
    return run


async def _reconcile_one(
    session: AsyncSession,
    intent_id: uuid.UUID,
    moment: datetime,
    provider: PaymentProvider,
    run: RefundCheckRun,
    *,
    stop: Callable[[], bool] | None = None,
) -> None:
    try:
        check = await reconcile_refunds(
            session, intent_id, now=moment, provider=provider, stop=stop
        )
    except ProviderRequestError:
        await session.rollback()
        logger.warning(
            "refund reconciliation could not read the provider; retried in its turn",
            extra={"intent_id": str(intent_id)},
        )
        run.failed += 1
        await _stamp_failed(session, intent_id, moment)
        return
    except Exception as error:
        # Any other failure is this payment's alone: undo it, report it, go on.
        await session.rollback()
        logger.error(
            "refund reconciliation failed for one payment; the run goes on",
            extra={"intent_id": str(intent_id), "error": type(error).__name__},
            exc_info=error,
        )
        run.failed += 1
        await _stamp_failed(session, intent_id, moment)
        return
    if check is None:
        return
    run.checked += 1
    run.changed += int(check.changed)
    run.mismatched += int(check.mismatch)
    run.skipped_legacy += int(check.skipped_legacy)


async def _stamp_failed(
    session: AsyncSession, intent_id: uuid.UUID, moment: datetime
) -> None:
    """Stamp a payment whose check failed, so it waits its turn in the rotation
    like the others. Best effort: a failed stamp is logged and the run goes on."""
    try:
        await _mark_checked(session, intent_id, moment)
        await session.commit()
    except Exception as error:
        await session.rollback()
        logger.error(
            "refund reconciliation could not stamp a failed payment",
            extra={"intent_id": str(intent_id), "error": type(error).__name__},
            exc_info=error,
        )


async def _refund_mismatch(
    session: AsyncSession, intent: Intent, listing: RefundListing, listed_at: datetime
) -> bool:
    """True (and logged as an error) when what the provider refunded and what we
    record still differ after reconciling. A refund of ours the listing does not
    show yet is ignored while it is younger than ``REFUND_CHECK_GRACE``."""
    captured, recorded = await _totals(session, intent.id)
    provider_total = min(
        captured,
        sum(
            refund.amount_minor
            for refund in listing.refunds
            if refund.status in transitions.PROVIDER_LIVE_STATUSES
            and refund.amount_minor > 0
        ),
    )
    if provider_total == recorded:
        return False
    if recorded > provider_total:
        listed_ids = {r.refund_id for r in listing.refunds if r.refund_id is not None}
        listed_refs = {r.provider_ref for r in listing.refunds if r.provider_ref}
        rows = (
            await session.execute(
                select(Refund.id, Refund.provider_ref, Refund.created_at).where(
                    Refund.intent_id == intent.id, Refund.status.in_(_LIVE_REFUND)
                )
            )
        ).all()
        unlisted = [
            row
            for row in rows
            if row.id not in listed_ids and row.provider_ref not in listed_refs
        ]
        if unlisted and all(
            row.created_at > listed_at - REFUND_CHECK_GRACE for row in unlisted
        ):
            logger.info(
                "recent refund not listed by the provider yet; checked next run",
                extra={"intent_id": str(intent.id)},
            )
            return False
    logger.error(
        "refund reconciliation mismatch: provider and ledger refunded totals differ",
        extra={
            "intent_id": str(intent.id),
            "provider_refunded_minor": provider_total,
            "recorded_refunded_minor": recorded,
        },
    )
    return True


# --- balances, payouts, ledger --------------------------------------------------------


async def balances(
    session: AsyncSession, organisation_id: str | None
) -> list[schemas.PaymentBalancePublic]:
    """What is owed per organisation and currency: SUM over the ledger."""
    statement = (
        select(
            LedgerEntry.organisation_id,
            LedgerEntry.currency,
            func.sum(LedgerEntry.amount_minor).label("owed"),
        )
        .group_by(LedgerEntry.organisation_id, LedgerEntry.currency)
        .order_by(LedgerEntry.organisation_id, LedgerEntry.currency)
    )
    statement = statement.where(_platform_money())
    if organisation_id is not None:
        statement = statement.where(LedgerEntry.organisation_id == organisation_id)
    rows = (await session.execute(statement)).all()
    return [
        schemas.PaymentBalancePublic(
            organisation_id=row.organisation_id,
            currency=row.currency,
            owed_minor=int(row.owed),
        )
        for row in rows
    ]


async def create_payout(
    session: AsyncSession, *, actor: User, payload: schemas.PaymentPayoutCreate
) -> schemas.PaymentLedgerEntryPublic:
    """Record that Barrels paid the organisation. Cannot exceed what is owed."""
    organisation = await session.get(PlatformOrganisation, payload.organisation_id)
    if organisation is None:
        raise PaymentsValidationError("Unknown organisation")
    # Serialise payouts per organisation so two cannot overspend the balance.
    await session.execute(
        select(
            func.pg_advisory_xact_lock(
                func.hashtext(f"payments:payout:{payload.organisation_id}")
            )
        )
    )
    event_id = f"payout:{payload.request_id}"
    existing = await session.scalar(
        select(LedgerEntry).where(
            LedgerEntry.provider == ProviderKey.MANUAL.value,
            LedgerEntry.provider_event_id == event_id,
        )
    )
    if existing is not None:
        # A repeat of the same request (a double click, a retry): return the
        # original entry. The same id with other details is a mistake.
        if (
            existing.organisation_id != payload.organisation_id
            or -existing.amount_minor != payload.amount_minor
            or existing.currency != payload.currency
        ):
            raise PaymentsConflictError("This request id was used for another payout")
        return _ledger_public(existing)
    owed = (
        await session.execute(
            select(func.coalesce(func.sum(LedgerEntry.amount_minor), 0)).where(
                LedgerEntry.organisation_id == payload.organisation_id,
                LedgerEntry.currency == payload.currency,
                _platform_money(),
            )
        )
    ).scalar_one()
    if payload.amount_minor > owed:
        raise PaymentsConflictError(
            f"The organisation is owed {owed} {payload.currency}; payout is larger"
        )
    entry = LedgerEntry(
        organisation_id=payload.organisation_id,
        kind=LedgerKind.PAYOUT.value,
        amount_minor=-payload.amount_minor,
        currency=payload.currency,
        provider=ProviderKey.MANUAL.value,
        provider_event_id=event_id,
        reference=payload.reference,
        note=payload.note,
        created_by_user_id=actor.id,
    )
    session.add(entry)
    await session.flush()
    logger.info(
        "payout recorded",
        extra={"organisation_id": payload.organisation_id, "entry_id": str(entry.id)},
    )
    return _ledger_public(entry)


def _ledger_public(
    entry: LedgerEntry, intent: Intent | None = None
) -> schemas.PaymentLedgerEntryPublic:
    label = intent.metadata_.get("description") if intent else None
    return schemas.PaymentLedgerEntryPublic(
        id=entry.id,
        organisation_id=entry.organisation_id,
        intent_id=entry.intent_id,
        kind=LedgerKind(entry.kind),
        amount_minor=entry.amount_minor,
        currency=entry.currency,
        provider=ProviderKey(entry.provider),
        reference=entry.reference,
        note=entry.note,
        source_type=intent.source_type if intent else None,
        source_id=intent.source_id if intent else None,
        description=label if isinstance(label, str) else None,
        created_at=entry.created_at,
    )


async def list_ledger(
    session: AsyncSession,
    *,
    organisation_id: str | None,
    kind: LedgerKind | None,
    skip: int,
    limit: int,
) -> tuple[list[schemas.PaymentLedgerEntryPublic], int]:
    conditions = []
    if organisation_id is not None:
        conditions.append(LedgerEntry.organisation_id == organisation_id)
    if kind is not None:
        conditions.append(LedgerEntry.kind == kind.value)
    total = (
        await session.execute(
            select(func.count()).select_from(LedgerEntry).where(*conditions)
        )
    ).scalar_one()
    entries = (
        await session.execute(
            select(LedgerEntry, Intent)
            .outerjoin(Intent, Intent.id == LedgerEntry.intent_id)
            .where(*conditions)
            .order_by(LedgerEntry.created_at.desc(), LedgerEntry.id)
            .offset(skip)
            .limit(limit)
        )
    ).all()
    return [_ledger_public(entry, intent) for entry, intent in entries], total


# --- reconciliation -------------------------------------------------------------------


_ROW_FIELDS = (
    "opening_minor",
    "charges_minor",
    "refunds_minor",
    "fees_minor",
    "adjustments_minor",
    "payouts_minor",
    "closing_minor",
    "intents_succeeded",
    "unmatched_intents",
)


def _sum_where(*conditions: Any) -> Any:
    return func.coalesce(
        func.sum(sa.case((sa.and_(*conditions), LedgerEntry.amount_minor), else_=0)), 0
    )


async def reconciliation(
    session: AsyncSession,
    *,
    start_date: date,
    end_date: date,
    organisation_id: str | None = None,
) -> schemas.PaymentReconciliationPublic:
    """Per organisation and currency: opening balance, movements by kind in the
    period (Grenada days, both ends inclusive), closing balance, and intents that
    succeeded without a ledger charge. All sums are computed in SQL."""
    await db_timeouts.extend_statement_timeout(session)
    if end_date < start_date:
        raise PaymentsValidationError("end_date must not be before start_date")
    start = local_to_utc(start_date, time.min, GRENADA)
    end = local_to_utc(end_date + timedelta(days=1), time.min, GRENADA)
    in_period = sa.and_(LedgerEntry.created_at >= start, LedgerEntry.created_at < end)

    def kind_sum(kind: LedgerKind) -> Any:
        return _sum_where(in_period, LedgerEntry.kind == kind.value)

    ledger = (
        select(
            LedgerEntry.organisation_id,
            LedgerEntry.currency,
            _sum_where(LedgerEntry.created_at < start).label("opening"),
            kind_sum(LedgerKind.CHARGE).label("charges"),
            kind_sum(LedgerKind.REFUND).label("refunds"),
            kind_sum(LedgerKind.FEE).label("fees"),
            kind_sum(LedgerKind.ADJUSTMENT).label("adjustments"),
            kind_sum(LedgerKind.PAYOUT).label("payouts"),
            _sum_where(LedgerEntry.created_at < end).label("closing"),
            func.count(
                sa.distinct(
                    sa.case(
                        (
                            sa.and_(in_period, LedgerEntry.kind == "charge"),
                            LedgerEntry.intent_id,
                        )
                    )
                )
            ).label("succeeded"),
        )
        .where(LedgerEntry.created_at < end, _platform_money())
        .group_by(LedgerEntry.organisation_id, LedgerEntry.currency)
    )
    unmatched = (
        select(Intent.organisation_id, Intent.currency, func.count().label("n"))
        .where(
            Intent.status == IntentStatus.SUCCEEDED.value,
            Intent.connected_account_id.is_(None),
            Intent.updated_at >= start,
            Intent.updated_at < end,
            ~sa.exists().where(
                LedgerEntry.intent_id == Intent.id,
                LedgerEntry.kind == LedgerKind.CHARGE.value,
            ),
        )
        .group_by(Intent.organisation_id, Intent.currency)
    )
    if organisation_id is not None:
        ledger = ledger.where(LedgerEntry.organisation_id == organisation_id)
        unmatched = unmatched.where(Intent.organisation_id == organisation_id)

    rows: dict[tuple[str, str], dict[str, int]] = {}
    for r in (await session.execute(ledger)).all():
        rows[(r.organisation_id, r.currency)] = {
            "opening_minor": int(r.opening),
            "charges_minor": int(r.charges),
            "refunds_minor": int(r.refunds),
            "fees_minor": int(r.fees),
            "adjustments_minor": int(r.adjustments),
            "payouts_minor": int(r.payouts),
            "closing_minor": int(r.closing),
            "intents_succeeded": int(r.succeeded),
            "unmatched_intents": 0,
        }
    for r in (await session.execute(unmatched)).all():
        row = rows.setdefault(
            (r.organisation_id, r.currency), dict.fromkeys(_ROW_FIELDS, 0)
        )
        row["unmatched_intents"] = int(r.n)

    return schemas.PaymentReconciliationPublic(
        start_date=start_date,
        end_date=end_date,
        generated_at=utc_now(),
        rows=[
            schemas.PaymentReconciliationRowPublic(
                organisation_id=org, currency=currency, **values
            )
            for (org, currency), values in sorted(rows.items())
        ],
    )


_FORMULA_LEADERS = ("=", "+", "-", "@", "\t", "\r")


def _cell(value: object) -> object:
    """Neutralise spreadsheet formulas in text taken from people."""
    if isinstance(value, str) and value.startswith(_FORMULA_LEADERS):
        return f"'{value}"
    return value


def _major(minor: int) -> str:
    sign = "-" if minor < 0 else ""
    return f"{sign}{abs(minor) // 100}.{abs(minor) % 100:02d}"


def reconciliation_csv(report: schemas.PaymentReconciliationPublic) -> str:
    """Spreadsheet-ready CSV in the Events settlement style (title block, then rows)."""
    out = io.StringIO()
    writer = csv.writer(out, lineterminator="\r\n")
    writer.writerow(["Payments reconciliation"])
    writer.writerow(
        [
            f"{report.start_date} to {report.end_date}; amounts in major units of"
            f" each row's currency; generated {report.generated_at:%Y-%m-%d %H:%M} UTC"
        ]
    )
    writer.writerow([])
    header: Sequence[str] = (
        "Organisation",
        "Currency",
        "Opening",
        "Charges",
        "Refunds",
        "Fees",
        "Adjustments",
        "Payouts",
        "Closing",
        "Intents succeeded",
        "Succeeded without charge",
    )
    writer.writerow(header)
    for row in report.rows:
        writer.writerow(
            [
                _cell(row.organisation_id),
                row.currency,
                _major(row.opening_minor),
                _major(row.charges_minor),
                _major(row.refunds_minor),
                _major(row.fees_minor),
                _major(row.adjustments_minor),
                _major(row.payouts_minor),
                _major(row.closing_minor),
                row.intents_succeeded,
                row.unmatched_intents,
            ]
        )
    return out.getvalue()
