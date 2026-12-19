"""Retries and double clicks on the org refund route and the Stripe webhook.

API level, real database, Stripe over the ``httpx.MockTransport`` stub. Concurrent
cases slow the stub down so the two requests overlap inside their transactions.
"""

import asyncio
import uuid

import httpx
import pytest
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.database import async_session_factory
from src.organisations.models import PlatformOrganisation
from src.payments import service
from src.payments.models import Intent, LedgerEntry, LedgerKind, Refund
from src.payments.providers.base import ProviderEvent
from tests.organisations.support import headers_for
from tests.payments.conftest import (
    Handler,
    StripeStub,
    checkout_completed,
    signed,
    slow_stripe,
    wrap_stripe,
)
from tests.payments.test_payments import _create, _keyed, _org, _stripe_intent
from tests.utils.lock_waits import wait_until_blocked

API = "/api/v1/payments"
WEBHOOK = f"{API}/public/webhooks/stripe"
pytestmark = pytest.mark.asyncio


async def _captured_stripe_payment(
    client: httpx.AsyncClient, db: AsyncSession
) -> tuple[str, dict[str, str]]:
    org, admin = await _org(db)
    intent_id = await _stripe_intent(client, org, admin)
    body, headers = signed(checkout_completed(intent_id))
    assert (
        await client.post(WEBHOOK, content=body, headers=headers)
    ).status_code == 200
    return intent_id, headers_for(admin, org.id)


async def _manual_intent(
    client: httpx.AsyncClient, org: PlatformOrganisation, admin: User
) -> str:
    """A manual intent, still waiting for its payment."""
    created = await _create(client, org, admin)
    return str(created["intent"]["id"])


async def _count(db: AsyncSession, kind: LedgerKind) -> int:
    return (
        await db.execute(
            select(func.count())
            .select_from(LedgerEntry)
            .where(LedgerEntry.kind == kind.value)
        )
    ).scalar_one()


def _refund_posts(stub: StripeStub) -> int:
    return len(stub.refund_keys())


# --- the key ---------------------------------------------------------------------------


async def test_a_refund_needs_an_idempotency_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession, stripe_env: StripeStub
) -> None:
    intent_id, headers = await _captured_stripe_payment(async_client, db_async)
    response = await async_client.post(
        f"{API}/org/intents/{intent_id}/refunds",
        headers=headers,
        json={"amount_minor": 1000, "reason": "No key"},
    )
    assert response.status_code == 400
    assert _refund_posts(stripe_env) == 0
    assert await _count(db_async, LedgerKind.REFUND) == 0


async def test_a_repeated_refund_replays_the_first_answer(
    async_client: httpx.AsyncClient, db_async: AsyncSession, stripe_env: StripeStub
) -> None:
    """A second click on "refund 50 of 100" refunds nothing more."""
    intent_id, headers = await _captured_stripe_payment(async_client, db_async)
    url = f"{API}/org/intents/{intent_id}/refunds"
    key = uuid.uuid4().hex
    body = {"amount_minor": 2500, "reason": "Half back"}

    first = await async_client.post(url, headers=_keyed(headers, key), json=body)
    again = await async_client.post(url, headers=_keyed(headers, key), json=body)
    assert first.status_code == again.status_code == 201, again.text
    assert "Idempotency-Replayed" not in first.headers
    assert again.headers["Idempotency-Replayed"] == "true"
    assert again.json() == first.json()
    assert _refund_posts(stripe_env) == 1
    assert stripe_env.refund_keys() == [f"refund-{first.json()['id']}"]
    assert await _count(db_async, LedgerKind.REFUND) == 1

    # The same key for another amount is a conflict, not a second refund.
    other = await async_client.post(
        url, headers=_keyed(headers, key), json={**body, "amount_minor": 100}
    )
    assert other.status_code == 409
    assert _refund_posts(stripe_env) == 1

    # A new key is a new refund.
    second = await async_client.post(url, headers=_keyed(headers), json=body)
    assert second.status_code == 201
    assert second.json()["id"] != first.json()["id"]
    assert await _count(db_async, LedgerKind.REFUND) == 2


async def test_a_key_is_bound_to_its_payment(
    async_client: httpx.AsyncClient, db_async: AsyncSession, stripe_env: StripeStub
) -> None:
    intent_id, headers = await _captured_stripe_payment(async_client, db_async)
    key = uuid.uuid4().hex
    body = {"amount_minor": 1000, "reason": "Once"}
    assert (
        await async_client.post(
            f"{API}/org/intents/{intent_id}/refunds",
            headers=_keyed(headers, key),
            json=body,
        )
    ).status_code == 201
    other_intent = await async_client.post(
        f"{API}/org/intents/{uuid.uuid4()}/refunds",
        headers=_keyed(headers, key),
        json=body,
    )
    assert other_intent.status_code == 409
    assert _refund_posts(stripe_env) == 1


# --- concurrency and lost answers -------------------------------------------------------


async def test_two_concurrent_identical_refunds_make_one_refund(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    stripe_env: StripeStub,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    intent_id, headers = await _captured_stripe_payment(async_client, db_async)
    slow_stripe(monkeypatch)
    url = f"{API}/org/intents/{intent_id}/refunds"
    keyed = _keyed(headers)
    body = {"amount_minor": 2500, "reason": "Double click"}

    one, two = await asyncio.gather(
        async_client.post(url, headers=keyed, json=body),
        async_client.post(url, headers=keyed, json=body),
    )
    assert one.status_code == two.status_code == 201, (one.text, two.text)
    assert one.json() == two.json()
    assert sorted(r.headers.get("Idempotency-Replayed", "") for r in (one, two)) == [
        "",
        "true",
    ]
    assert _refund_posts(stripe_env) == 1
    assert stripe_env.refunds_created == 1
    assert await _count(db_async, LedgerKind.REFUND) == 1
    refunds = (
        await db_async.execute(select(func.count()).select_from(Refund))
    ).scalar_one()
    assert refunds == 1


async def test_a_retry_after_a_provider_timeout_does_not_refund_twice(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    stripe_env: StripeStub,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Stripe makes the refund but its answer never arrives (read timeout): we roll
    back and answer 502. The retry with the same key finds Stripe's copy under the
    refund id the key stands for and records it, without asking for a second one."""
    intent_id, headers = await _captured_stripe_payment(async_client, db_async)
    lost = {"answers": 1}

    def make(inner: Handler) -> Handler:
        def handler(request: httpx.Request) -> httpx.Response:
            response = inner(request)
            is_refund = request.method == "POST" and request.url.path == "/v1/refunds"
            if is_refund and lost["answers"] > 0:
                lost["answers"] -= 1
                raise httpx.ReadTimeout("answer lost", request=request)
            return response

        return handler

    wrap_stripe(monkeypatch, make)
    url = f"{API}/org/intents/{intent_id}/refunds"
    keyed = _keyed(headers)
    body = {"amount_minor": 2500, "reason": "Timed out"}

    first = await async_client.post(url, headers=keyed, json=body)
    assert first.status_code == 502
    assert stripe_env.refunds_created == 1  # Stripe did refund
    assert await _count(db_async, LedgerKind.REFUND) == 0  # we rolled back

    retry = await async_client.post(url, headers=keyed, json=body)
    assert retry.status_code == 201, retry.text
    assert "Idempotency-Replayed" not in retry.headers
    assert retry.json()["amount_minor"] == 2500
    assert retry.json()["status"] == "succeeded"
    assert _refund_posts(stripe_env) == 1
    assert stripe_env.refunds_created == 1
    assert await _count(db_async, LedgerKind.REFUND) == 1
    recorded = await db_async.get(Refund, uuid.UUID(retry.json()["id"]))
    assert recorded is not None
    assert recorded.provider_ref == "re_test_1"
    listed = stripe_env.refunds["re_test_1"]["metadata"]["refund_id"]
    assert listed == retry.json()["id"]

    # A later double click replays the stored answer.
    replay = await async_client.post(url, headers=keyed, json=body)
    assert replay.headers["Idempotency-Replayed"] == "true"
    assert _refund_posts(stripe_env) == 1


# --- webhooks ---------------------------------------------------------------------------


@pytest.mark.usefixtures("stripe_env")
async def test_a_checkout_completed_delivered_twice_at_once_credits_once(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Sequential replays are covered in ``test_payments.py`` and out-of-order
    reports in ``test_webhook_order.py``; this sends the same sale concurrently,
    under the same and under a new event id.

    The overlap is forced: every delivery reads the intent (``_locate``) before
    the first one, holding the row lock, applies the payment, so the others wait
    on ``FOR UPDATE`` with the pre-payment status already loaded. Without the
    ``populate_existing`` refresh the twin event credits the sale again."""
    deliveries = 3
    located: list[Intent | None] = []
    all_located = asyncio.Event()
    applied: list[ProviderEvent] = []
    real_locate = service._locate
    real_apply_success = service._apply_success

    async def locate(session: AsyncSession, event: ProviderEvent) -> Intent | None:
        intent = await real_locate(session, event)
        located.append(intent)
        if len(located) == deliveries:
            all_located.set()
        return intent

    async def apply_success(
        session: AsyncSession, intent: Intent, event: ProviderEvent
    ) -> str:
        await asyncio.wait_for(all_located.wait(), timeout=10)
        # ``apply_event`` locked the intent row before calling this, so the first
        # delivery here holds it. Keep it until the other deliveries wait on that lock:
        # each has already read the pre-payment intent in ``locate``.
        first = not applied
        applied.append(event)
        if first:
            await wait_until_blocked(count=deliveries - 1)
        return await real_apply_success(session, intent, event)

    monkeypatch.setattr(service, "_locate", locate)
    monkeypatch.setattr(service, "_apply_success", apply_success)
    org, admin = await _org(db_async)
    intent_id = await _stripe_intent(async_client, org, admin)
    body, headers = signed(checkout_completed(intent_id))
    other, other_headers = signed(checkout_completed(intent_id, event_id="evt_twin"))

    answers = await asyncio.gather(
        async_client.post(WEBHOOK, content=body, headers=headers),
        async_client.post(WEBHOOK, content=body, headers=headers),
        async_client.post(WEBHOOK, content=other, headers=other_headers),
    )
    assert len(located) == deliveries
    assert [a.status_code for a in answers] == [200, 200, 200]
    assert await _count(db_async, LedgerKind.CHARGE) == 1
    detail = (
        await async_client.get(
            f"{API}/org/intents/{intent_id}", headers=headers_for(admin, org.id)
        )
    ).json()
    assert detail["intent"]["captured_minor"] == 5000
    assert detail["intent"]["status"] == "succeeded"


async def test_a_locked_read_refreshes_an_intent_the_session_already_holds(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """``_get_owned(lock=True)`` must not hand back a stale copy: the manual payment
    and refund paths check the status after taking the lock."""
    org, admin = await _org(db_async)
    intent_id = uuid.UUID(await _manual_intent(async_client, org, admin))
    async with async_session_factory() as session:
        held = await service._get_owned(session, org.id, intent_id, lock=False)
        assert held.status == "requires_payment"
        async with async_session_factory() as other:
            await other.execute(
                update(Intent).where(Intent.id == intent_id).values(status="succeeded")
            )
            await other.commit()
        locked = await service._get_owned(session, org.id, intent_id, lock=True)
        assert locked is held
        assert locked.status == "succeeded"
        await session.rollback()
