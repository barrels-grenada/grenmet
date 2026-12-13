"""WiPay go-live gates (issue #2124, items 1 to 4).

1. The sandbox proof is bound to the credentials, not the environment label: switching
   sandbox -> live keeps it, so verify -> switch -> approve works; a credential change
   clears it and the approval.
2. Each intent is pinned to the merchant configuration in force when it was created.
   A webhook or return for it verifies only while that configuration is unchanged.
3. Live approval needs the owner (superuser), not only the permission key.
4. A signed success webhook without a hash is refused with 503 so WiPay retries.
"""

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.payments.models import MerchantAccount
from src.payments.providers import wipay
from tests.factories import assign_role, make_role_with_permission, make_user
from tests.organisations.support import headers_for
from tests.payments import wipay_support
from tests.payments.test_wipay import _charges, _checkout, _intent_row, _org_with_wipay
from tests.payments.test_wipay_safety import _prove_sandbox, _row
from tests.payments.wipay_support import (
    WIPAY_API_KEY,
    WIPAY_WEBHOOK_SECRET,
    payment_webhook,
    return_query,
    signed_webhook,
)

API = "/api/v1/payments"
ADMIN = f"{API}/admin/merchant-accounts"
ROTATED_API_KEY = "wipay-test-api-key-02"
ROTATED_WEBHOOK_SECRET = "wipay-test-webhook-secret-02"

org_secret_keys = wipay_support.org_secret_keys
stripe_return_fallbacks = wipay_support.stripe_return_fallbacks
wipay_env = wipay_support.wipay_env


def _put(
    *,
    environment: str = "sandbox",
    api_key: str = WIPAY_API_KEY,
    webhook_secret: str | None = WIPAY_WEBHOOK_SECRET,
) -> dict[str, object]:
    body: dict[str, object] = {
        "environment": environment,
        "enabled": True,
        "account_number": wipay_support.WIPAY_ACCOUNT_NUMBER,
        "api_key": api_key,
    }
    if webhook_secret is not None:
        body["webhook_secret"] = webhook_secret
    return body


# --- 1: the proof follows the credentials ------------------------------------------------


@pytest.mark.usefixtures("wipay_env", "org_secret_keys")
async def test_verify_in_sandbox_then_switch_to_live_then_approve(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    mfa_admin,
) -> None:
    org, _admin, headers = await _org_with_wipay(db_async, async_client)
    await _prove_sandbox(db_async, async_client, org)
    assert (await _row(db_async, org.id)).sandbox_verified_at is not None

    live = await async_client.put(
        f"{API}/org/merchant-accounts/wipay",
        headers=headers,
        json=_put(environment="live"),
    )
    assert live.status_code == 200, live.text
    row = await _row(db_async, org.id)
    assert row.sandbox_verified_at is not None  # same credentials: the proof stands

    approved = await async_client.post(
        f"{ADMIN}/{org.id}/wipay/live-approval",
        headers=(await mfa_admin())[1],
        json={"approved": True},
    )
    assert approved.status_code == 200, approved.text
    assert approved.json()["live_approved_at"] is not None


@pytest.mark.usefixtures("wipay_env", "org_secret_keys")
async def test_a_changed_api_key_clears_the_proof_and_the_approval(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    mfa_admin,
) -> None:
    org, _admin, headers = await _org_with_wipay(db_async, async_client)
    await _prove_sandbox(db_async, async_client, org)
    await async_client.post(
        f"{ADMIN}/{org.id}/wipay/live-approval",
        headers=(await mfa_admin())[1],
        json={"approved": True},
    )
    response = await async_client.put(
        f"{API}/org/merchant-accounts/wipay",
        headers=headers,
        json=_put(api_key=ROTATED_API_KEY),
    )
    assert response.status_code == 200, response.text
    row = await _row(db_async, org.id)
    assert row.sandbox_verified_at is None
    assert row.live_approved_at is None


# --- 2: intents are pinned to the configuration that created them -----------------------


@pytest.mark.usefixtures("wipay_env", "org_secret_keys")
async def test_an_intent_records_the_configuration_version_it_was_created_under(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
) -> None:
    org, _admin, _headers = await _org_with_wipay(db_async, async_client)
    intent_id, _ = await _checkout(db_async, org)
    account = await _row(db_async, org.id)
    intent = await _intent_row(db_async, intent_id)
    assert intent.merchant_config_version == account.config_version


@pytest.mark.usefixtures("wipay_env", "org_secret_keys")
async def test_a_webhook_for_a_payment_made_before_a_credential_change_is_refused(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
) -> None:
    org, _admin, headers = await _org_with_wipay(db_async, async_client)
    intent_id, _ = await _checkout(db_async, org)
    row = await _intent_row(db_async, intent_id)
    tid = row.provider_ref or ""
    await async_client.put(
        f"{API}/org/merchant-accounts/wipay",
        headers=headers,
        json=_put(
            api_key=ROTATED_API_KEY,
            webhook_secret=ROTATED_WEBHOOK_SECRET,
        ),
    )
    # Signed with the new secret and hashed with the new key: the new configuration
    # would verify it, but the payment was made under the old one.
    envelope = payment_webhook(
        "payment.success",
        order_id=row.id.hex,
        transaction_id=tid,
        amount_minor=5000,
        api_key=ROTATED_API_KEY,
    )
    body, headers_out = signed_webhook(envelope, secret=ROTATED_WEBHOOK_SECRET)
    hook = await async_client.post(
        f"{API}/public/webhooks/wipay", content=body, headers=headers_out
    )
    assert hook.status_code == 409, hook.text
    assert await _charges(db_async, intent_id) == 0


@pytest.mark.usefixtures("wipay_env", "org_secret_keys", "stripe_return_fallbacks")
async def test_a_return_for_a_payment_made_before_an_environment_change_is_refused(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
) -> None:
    org, _admin, headers = await _org_with_wipay(db_async, async_client)
    intent_id, _ = await _checkout(db_async, org)
    row = await _intent_row(db_async, intent_id)
    tid = row.provider_ref or ""
    await async_client.put(
        f"{API}/org/merchant-accounts/wipay",
        headers=headers,
        json=_put(environment="live"),
    )
    response = await async_client.get(
        f"{API}/public/returns/wipay",
        params=return_query(order_id=row.id.hex, transaction_id=tid, amount_minor=5000),
        follow_redirects=False,
    )
    assert response.status_code == 409, response.text
    assert await _charges(db_async, intent_id) == 0


@pytest.mark.usefixtures("wipay_env", "org_secret_keys")
async def test_an_unchanged_save_keeps_earlier_payments_verifiable(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
) -> None:
    org, _admin, headers = await _org_with_wipay(db_async, async_client)
    intent_id, _ = await _checkout(db_async, org)
    row = await _intent_row(db_async, intent_id)
    before = (await _row(db_async, org.id)).config_version
    # Same values again, and a blank secret keeps the stored one: nothing changed.
    await async_client.put(
        f"{API}/org/merchant-accounts/wipay",
        headers=headers,
        json=_put(),
    )
    assert (await _row(db_async, org.id)).config_version == before
    body, headers_out = signed_webhook(
        payment_webhook(
            "payment.success",
            order_id=row.id.hex,
            transaction_id=row.provider_ref or "",
            amount_minor=5000,
        )
    )
    hook = await async_client.post(
        f"{API}/public/webhooks/wipay", content=body, headers=headers_out
    )
    assert hook.status_code == 200, hook.text
    assert await _charges(db_async, intent_id) == 1


# --- 3: live approval is the owner's (superuser's) act -----------------------------------


@pytest.mark.usefixtures("wipay_env", "org_secret_keys")
async def test_the_permission_alone_does_not_approve_live(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
) -> None:
    org, _admin, _headers = await _org_with_wipay(db_async, async_client)
    await _prove_sandbox(db_async, async_client, org)
    holder = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, "payments.live.approve")
    await assign_role(db_async, user=holder, role=role)

    refused = await async_client.post(
        f"{ADMIN}/{org.id}/wipay/live-approval",
        headers=headers_for(holder, None),
        json={"approved": True},
    )
    assert refused.status_code == 403, refused.text
    account: MerchantAccount = await _row(db_async, org.id)
    assert account.live_approved_at is None


# --- 4: a success webhook without a hash is retried, not dropped -----------------------


@pytest.mark.usefixtures("wipay_env", "org_secret_keys")
async def test_a_signed_success_webhook_without_a_hash_asks_wipay_to_retry(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
) -> None:
    org, _admin, _headers = await _org_with_wipay(db_async, async_client)
    intent_id, _ = await _checkout(db_async, org)
    row = await _intent_row(db_async, intent_id)
    body, headers_out = signed_webhook(
        payment_webhook(
            "payment.success",
            order_id=row.id.hex,
            transaction_id=row.provider_ref or "",
            amount_minor=5000,
            with_hash=False,
        )
    )
    hook = await async_client.post(
        f"{API}/public/webhooks/wipay", content=body, headers=headers_out
    )
    assert hook.status_code == 503, hook.text
    assert await _charges(db_async, intent_id) == 0


def test_writers_lock_the_merchant_row_and_readers_do_not() -> None:
    """Concurrent saves serialise on the row, so config_version cannot be
    read twice and committed twice with different settings (#2124)."""
    from sqlalchemy.dialects import postgresql

    from src.payments import merchant_accounts

    dialect = postgresql.dialect()
    locked = str(
        merchant_accounts._row_query("org-1", for_update=True).compile(dialect=dialect)
    )
    unlocked = str(merchant_accounts._row_query("org-1").compile(dialect=dialect))
    assert "FOR UPDATE" in locked
    assert "FOR UPDATE" not in unlocked
    # A locked read refreshes a row already loaded in the session.
    assert (
        merchant_accounts._row_query("org-1", for_update=True)
        .get_execution_options()
        .get("populate_existing")
        is True
    )


@pytest.mark.usefixtures("wipay_env", "org_secret_keys")
async def test_a_save_between_the_check_and_the_capture_records_no_sandbox_proof(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
) -> None:
    # #2124 review: the return checked the configuration version before the capture,
    # and a credential save can commit in between. The proof is recorded only under
    # the lock, and only for the version the payment was made under.
    org, _admin, _headers = await _org_with_wipay(db_async, async_client)
    intent_id, _ = await _checkout(db_async, org)
    row = await _intent_row(db_async, intent_id)
    account = await _row(db_async, org.id)
    account.config_version += 1  # a save committed after the payment was checked
    await db_async.commit()

    await wipay.note_capture(db_async, row)

    assert (await _row(db_async, org.id)).sandbox_verified_at is None
