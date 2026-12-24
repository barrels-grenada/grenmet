"""CAP webhook signing secrets at rest: sealed on create, read plain or sealed, backfilled.

Nothing touches the network: the POST goes to a mock transport and DNS is table-driven.
"""

import logging
import uuid
from datetime import timedelta

import httpx
import pytest
from cryptography.fernet import Fernet
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap import service as cap_service
from src.cap import webhook_secrets
from src.cap.exceptions import (
    CapWebhookNotFoundError,
    CapWebhookSecretStorageUnavailableError,
)
from src.cap.models import CapIntegrationStatus, CapJobEvent, CapWebhook
from src.cap.publish import publishers
from src.cap.publish.publishers import PublishError, publish_webhooks
from src.cap.schemas import CapWebhookCreate, CapWebhookRotate
from src.exceptions import AuthorizationError
from src.organisations.config import organisations_settings
from src.utils import secret_box
from src.utils.datetime import utc_now
from src.utils.signing import hmac_sha256_hex, sign_body
from src.webhooks_out import ssrf
from tests.factories import make_user

pytestmark = pytest.mark.usefixtures("production_delivery")

HOOK_URL = "https://hooks.test/cap"
PLAIN = "plain-signing-secret-for-legacy-rows-0123456789"


@pytest.fixture(autouse=True)
def _table_dns(monkeypatch: pytest.MonkeyPatch) -> None:
    async def resolve(host: str) -> list[str]:
        return ["93.184.216.34"] if host == "hooks.test" else []

    monkeypatch.setattr(ssrf, "resolve_host", resolve)


@pytest.fixture
def keys(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    value = [Fernet.generate_key().decode()]
    monkeypatch.setattr(organisations_settings, "ORG_SECRET_ENCRYPTION_KEYS", value)
    return value


async def _hook(
    db: AsyncSession, stored: str | None, url: str = HOOK_URL
) -> CapWebhook:
    row = CapWebhook(
        name="hook",
        url=url,
        secret_ref=stored,
        status=CapIntegrationStatus.ACTIVE,
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return row


async def _deliver(
    db: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> tuple[list[httpx.Request], dict[str, object]]:
    received: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        received.append(request)
        return httpx.Response(200)

    def factory() -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=httpx.MockTransport(handler))

    monkeypatch.setattr(publishers, "webhook_client_factory", factory)
    job = CapJobEvent(
        id=uuid.uuid4(), kind="publish.webhooks", payload={"event": "published"}
    )
    result = await publish_webhooks(session=db, job=job, http_client=factory())
    return received, result


# --- create ----------------------------------------------------------------------------


async def test_create_stores_a_sealed_secret_that_is_not_the_plain_one(
    db_async: AsyncSession, keys: list[str]
) -> None:
    su = await make_user(db_async, superuser=True)
    created = await cap_service.create_webhook(
        session=db_async,
        current_user=su,
        payload=CapWebhookCreate(name="Partner", url=HOOK_URL),
    )
    stored = await db_async.get(CapWebhook, created.id)
    assert stored is not None
    assert stored.secret_ref is not None
    assert secret_box.is_encrypted(stored.secret_ref)
    assert created.signing_secret not in stored.secret_ref
    assert secret_box.decrypt(stored.secret_ref, keys) == created.signing_secret


async def test_create_without_keys_is_refused_and_writes_nothing(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(organisations_settings, "ORG_SECRET_ENCRYPTION_KEYS", [])
    su = await make_user(db_async, superuser=True)
    with pytest.raises(CapWebhookSecretStorageUnavailableError) as raised:
        await cap_service.create_webhook(
            session=db_async,
            current_user=su,
            payload=CapWebhookCreate(name="Partner", url=HOOK_URL),
        )
    assert raised.value.status_code == 503
    rows = await db_async.execute(select(CapWebhook))
    assert rows.scalars().first() is None


# --- reader and delivery ---------------------------------------------------------------


def test_reader_returns_a_plain_legacy_value_unchanged() -> None:
    assert webhook_secrets.read_signing_secret(PLAIN) == PLAIN


def test_reader_unseals_a_boxed_value(keys: list[str]) -> None:
    sealed = secret_box.encrypt(PLAIN, keys)
    assert webhook_secrets.read_signing_secret(sealed) == PLAIN


@pytest.mark.usefixtures("keys")
async def test_delivery_signs_a_legacy_plain_row(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _hook(db_async, PLAIN)
    received, _ = await _deliver(db_async, monkeypatch)
    assert len(received) == 1
    body = received[0].content
    assert received[0].headers["X-Cap-Signature"] == sign_body(PLAIN, body)


async def test_delivery_signs_a_boxed_row(
    db_async: AsyncSession, keys: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    await _hook(db_async, secret_box.encrypt(PLAIN, keys))
    received, _ = await _deliver(db_async, monkeypatch)
    assert len(received) == 1
    body = received[0].content
    assert received[0].headers["X-Cap-Signature"] == sign_body(PLAIN, body)


@pytest.mark.usefixtures("keys")
async def test_delivery_skips_a_boxed_row_it_cannot_unseal_without_posting(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    other = [Fernet.generate_key().decode()]
    await _hook(db_async, secret_box.encrypt(PLAIN, other))
    job = CapJobEvent(
        id=uuid.uuid4(), kind="publish.webhooks", payload={"event": "published"}
    )
    received: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        received.append(request)
        return httpx.Response(200)

    def factory() -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=httpx.MockTransport(handler))

    # publish_webhooks ignores the shared client and POSTs through
    # webhook_client_factory, so that is the client this test watches.
    monkeypatch.setattr(publishers, "webhook_client_factory", factory)
    async with factory() as shared:
        with pytest.raises(PublishError) as raised:
            await publish_webhooks(session=db_async, job=job, http_client=shared)
    assert received == []
    assert raised.value.details["failures"][0]["error"] == "signing secret unreadable"


@pytest.mark.usefixtures("keys")
async def test_delivery_without_a_secret_stays_unsigned(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _hook(db_async, None)
    received, _ = await _deliver(db_async, monkeypatch)
    assert len(received) == 1
    assert "X-Cap-Signature" not in received[0].headers


# --- backfill --------------------------------------------------------------------------


async def test_backfill_seals_plain_rows_and_leaves_boxed_rows_alone(
    db_async: AsyncSession, keys: list[str]
) -> None:
    boxed = secret_box.encrypt("boxed-secret-value-0123456789abcdef", keys)
    plain_row = await _hook(db_async, PLAIN)
    boxed_row = await _hook(db_async, boxed, url="https://other.hooks.test/x")
    unsigned = await _hook(db_async, None, url="https://third.hooks.test/x")

    converted = await webhook_secrets.backfill_batch(db_async, limit=50)
    await db_async.commit()

    assert converted == 1
    await db_async.refresh(plain_row)
    await db_async.refresh(boxed_row)
    await db_async.refresh(unsigned)
    assert secret_box.decrypt(plain_row.secret_ref or "", keys) == PLAIN
    assert boxed_row.secret_ref == boxed
    assert unsigned.secret_ref is None


@pytest.mark.usefixtures("keys")
async def test_backfill_is_idempotent_and_batched(
    db_async: AsyncSession,
) -> None:
    for index in range(3):
        await _hook(db_async, PLAIN, url=f"https://h{index}.hooks.test/x")
    assert await webhook_secrets.backfill_batch(db_async, limit=2) == 2
    await db_async.commit()
    assert await webhook_secrets.backfill_batch(db_async, limit=2) == 1
    await db_async.commit()
    assert await webhook_secrets.backfill_batch(db_async, limit=2) == 0


async def test_backfill_does_nothing_without_keys_and_never_logs_the_secret(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setattr(organisations_settings, "ORG_SECRET_ENCRYPTION_KEYS", [])
    row = await _hook(db_async, PLAIN)
    caplog.set_level(logging.DEBUG)
    assert await webhook_secrets.backfill_batch(db_async, limit=50) == 0
    await db_async.refresh(row)
    assert row.secret_ref == PLAIN
    assert PLAIN not in caplog.text


@pytest.mark.usefixtures("keys")
async def test_backfill_never_logs_the_secret(
    db_async: AsyncSession, caplog: pytest.LogCaptureFixture
) -> None:
    await _hook(db_async, PLAIN)
    caplog.set_level(logging.DEBUG)
    await webhook_secrets.backfill_batch(db_async, limit=50)
    assert PLAIN not in caplog.text


# --- rotation (#3396) ------------------------------------------------------------------


def _v1_values(header: str) -> list[str]:
    return [p.split("=", 1)[1] for p in header.split(",") if p.startswith("v1=")]


async def test_rotate_returns_a_new_secret_and_keeps_the_old_one_for_the_overlap(
    db_async: AsyncSession, keys: list[str]
) -> None:
    su = await make_user(db_async, superuser=True)
    created = await cap_service.create_webhook(
        session=db_async,
        current_user=su,
        payload=CapWebhookCreate(name="Partner", url=HOOK_URL),
    )
    rotated = await cap_service.rotate_webhook_secret(
        session=db_async,
        current_user=su,
        webhook_id=created.id,
        payload=CapWebhookRotate(overlap_hours=24),
    )
    assert rotated.signing_secret != created.signing_secret
    assert rotated.previous_secret_expires_at is not None
    stored = await db_async.get(CapWebhook, created.id)
    assert stored is not None
    assert stored.secret_ref is not None
    assert stored.previous_secret_ref is not None
    assert secret_box.decrypt(stored.secret_ref, keys) == rotated.signing_secret
    assert (
        secret_box.decrypt(stored.previous_secret_ref, keys) == created.signing_secret
    )


async def test_rotate_needs_the_webhooks_permission(
    db_async: AsyncSession, keys: list[str]
) -> None:
    del keys
    su = await make_user(db_async, superuser=True)
    created = await cap_service.create_webhook(
        session=db_async,
        current_user=su,
        payload=CapWebhookCreate(name="Partner", url=HOOK_URL),
    )
    nobody = await make_user(db_async)
    with pytest.raises(AuthorizationError):
        await cap_service.rotate_webhook_secret(
            session=db_async,
            current_user=nobody,
            webhook_id=created.id,
            payload=CapWebhookRotate(),
        )
    stored = await db_async.get(CapWebhook, created.id)
    assert stored is not None
    assert stored.previous_secret_ref is None


async def test_rotate_unknown_webhook_is_404(
    db_async: AsyncSession, keys: list[str]
) -> None:
    del keys
    su = await make_user(db_async, superuser=True)
    with pytest.raises(CapWebhookNotFoundError):
        await cap_service.rotate_webhook_secret(
            session=db_async,
            current_user=su,
            webhook_id=uuid.uuid4(),
            payload=CapWebhookRotate(),
        )


async def test_during_overlap_v2_carries_both_signatures_and_v1_keeps_the_old_secret(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    hook = await _hook(db_async, PLAIN)
    hook.previous_secret_ref = "old-secret-0123456789"
    hook.secret_ref = "new-secret-0123456789"
    hook.previous_secret_expires_at = utc_now() + timedelta(hours=1)
    await db_async.commit()
    received, _ = await _deliver(db_async, monkeypatch)
    request = received[0]
    body = request.content
    t = int(request.headers["X-Cap-Timestamp"])
    event_id = request.headers["X-Cap-Event-Id"]
    signed = f"{t}.{event_id}.".encode() + body
    assert _v1_values(request.headers["X-Cap-Signature-V2"]) == [
        hmac_sha256_hex("new-secret-0123456789", signed),
        hmac_sha256_hex("old-secret-0123456789", signed),
    ]
    assert request.headers["X-Cap-Signature"] == sign_body(
        "old-secret-0123456789", body
    )


async def test_after_the_overlap_only_the_new_secret_signs(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    hook = await _hook(db_async, "new-secret-0123456789")
    hook.previous_secret_ref = "old-secret-0123456789"
    hook.previous_secret_expires_at = utc_now() - timedelta(seconds=1)
    await db_async.commit()
    received, _ = await _deliver(db_async, monkeypatch)
    request = received[0]
    assert len(_v1_values(request.headers["X-Cap-Signature-V2"])) == 1
    assert request.headers["X-Cap-Signature"] == sign_body(
        "new-secret-0123456789", request.content
    )


async def test_an_unreadable_previous_secret_skips_the_hook_rather_than_sending_unsigned(
    db_async: AsyncSession, keys: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    other = [Fernet.generate_key().decode()]
    hook = await _hook(db_async, secret_box.encrypt("current-secret-0123456789", keys))
    hook.previous_secret_ref = secret_box.encrypt("old-secret-0123456789", other)
    hook.previous_secret_expires_at = utc_now() + timedelta(hours=1)
    await db_async.commit()
    with pytest.raises(PublishError) as raised:
        await _deliver(db_async, monkeypatch)
    assert "signing secret unreadable" in str(raised.value)


async def test_rotating_a_legacy_plain_secret_seals_the_previous_one(
    db_async: AsyncSession, keys: list[str]
) -> None:
    su = await make_user(db_async, superuser=True)
    hook = await _hook(db_async, PLAIN)
    await cap_service.rotate_webhook_secret(
        session=db_async,
        current_user=su,
        webhook_id=hook.id,
        payload=CapWebhookRotate(overlap_hours=24),
    )
    await db_async.refresh(hook)
    assert hook.previous_secret_ref is not None
    assert secret_box.is_encrypted(hook.previous_secret_ref)
    assert secret_box.decrypt(hook.previous_secret_ref, keys) == PLAIN


async def test_rotate_with_zero_overlap_cuts_the_old_secret_off_at_once(
    db_async: AsyncSession, keys: list[str]
) -> None:
    su = await make_user(db_async, superuser=True)
    created = await cap_service.create_webhook(
        session=db_async,
        current_user=su,
        payload=CapWebhookCreate(name="Partner", url=HOOK_URL),
    )
    rotated = await cap_service.rotate_webhook_secret(
        session=db_async,
        current_user=su,
        webhook_id=created.id,
        payload=CapWebhookRotate(overlap_hours=0),
    )
    assert rotated.previous_secret_expires_at is None
    stored = await db_async.get(CapWebhook, created.id)
    assert stored is not None
    assert stored.previous_secret_ref is None
    assert secret_box.decrypt(stored.secret_ref or "", keys) == rotated.signing_secret


def test_overlap_hours_zero_is_valid_and_negative_is_not() -> None:
    assert CapWebhookRotate(overlap_hours=0).overlap_hours == 0
    with pytest.raises(ValueError, match="greater than or equal"):
        CapWebhookRotate(overlap_hours=-1)


@pytest.mark.usefixtures("keys")
async def test_backfill_clears_an_expired_previous_secret_and_keeps_a_live_one(
    db_async: AsyncSession,
) -> None:
    expired = await _hook(db_async, "new-secret-0123456789")
    expired.previous_secret_ref = "old-secret-0123456789"
    expired.previous_secret_expires_at = utc_now() - timedelta(seconds=1)
    live = await _hook(db_async, "new-secret-0123456789", url="https://b.hooks.test/x")
    live.previous_secret_ref = "old-secret-0123456789"
    live.previous_secret_expires_at = utc_now() + timedelta(hours=1)
    await db_async.commit()

    await webhook_secrets.backfill_batch(db_async, limit=50)
    await db_async.commit()

    await db_async.refresh(expired)
    await db_async.refresh(live)
    assert expired.previous_secret_ref is None
    assert expired.previous_secret_expires_at is None
    assert live.previous_secret_ref == "old-secret-0123456789"
