"""Refs #3245: what a CAP webhook receiver (a GMS partner) sees on the wire is frozen.

CAP signs the raw body as ``X-Cap-Signature: sha256=<hex>`` (no timestamp). The shared
signer and pinned post (``src.utils.signing``, ``src.webhooks_out.pinned_post``) serve
both CAP and ``webhooks_out``; the organisation format (``Barrels-Signature: t=...,v1=...``)
must never leak into CAP's request. The expected values below are literals computed
outside the code under test (``openssl dgst -sha256 -hmac``), so a change to either
signer or to the request shape fails here.
"""

import uuid

import httpx
import pytest
from cryptography.fernet import Fernet
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap.models import CapIntegrationStatus, CapJobEvent, CapWebhook
from src.cap.publish import publishers
from src.organisations.config import organisations_settings
from src.utils import secret_box
from src.utils.signing import sign_timestamped_event
from src.webhooks_out import ssrf

pytestmark = pytest.mark.usefixtures("production_delivery")

KEY = "fake-golden-cap-key"  # test-only, not a credential
URL = "https://hooks.test:8443/cap/receive?partner=gms"
ADDRESS = "93.184.216.34"
PAYLOAD = {"event": "published", "alert_id": "cap-golden-0001", "count": 2}
#: ``json.dumps(PAYLOAD, default=str)``: default separators, key order kept.
BODY = b'{"event": "published", "alert_id": "cap-golden-0001", "count": 2}'
SIGNATURE = "sha256=a8f75e0db1b46201f38ca5fd9d7c69c0ce00a7a1f313a95963e90e82962bd0bc"

#: Every header name on the wire (lower case), as the mock transport sees them.
HEADER_NAMES = {
    "host",
    "content-type",
    "x-cap-signature",
    "x-cap-signature-v2",
    "x-cap-event-id",
    "x-cap-timestamp",
    "content-length",
    "accept",
    "accept-encoding",
    "connection",
    "user-agent",
}


async def _send(
    db: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    *,
    secret: str | None,
    job: CapJobEvent | None = None,
    seen: list[httpx.Request] | None = None,
) -> httpx.Request:
    seen = [] if seen is None else seen

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200)

    def factory() -> httpx.AsyncClient:
        return httpx.AsyncClient(
            transport=httpx.MockTransport(handler),
            follow_redirects=False,
            trust_env=False,
        )

    async def resolve(_host: str) -> list[str]:
        return [ADDRESS]

    monkeypatch.setattr(ssrf, "resolve_host", resolve)
    monkeypatch.setattr(publishers, "webhook_client_factory", factory)
    db.add(
        CapWebhook(
            name="golden",
            url=URL,
            secret_ref=secret,
            status=CapIntegrationStatus.ACTIVE,
        )
    )
    await db.commit()
    job = job or CapJobEvent(id=uuid.uuid4(), kind="publish.webhooks", payload=PAYLOAD)
    await publishers.publish_webhooks(session=db, job=job, http_client=factory())
    assert len(seen) == 1
    return seen[0]


async def test_signed_request_is_byte_identical(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    request = await _send(db_async, monkeypatch, secret=KEY)
    assert request.method == "POST"
    assert str(request.url) == f"https://{ADDRESS}:8443/cap/receive?partner=gms"
    assert request.content == BODY
    assert request.headers["Content-Type"] == "application/json"
    assert request.headers["X-Cap-Signature"] == SIGNATURE
    assert request.headers["Host"] == "hooks.test:8443"
    assert request.extensions["sni_hostname"] == "hooks.test"
    assert request.extensions["timeout"] == {
        "connect": 10.0,
        "read": 10.0,
        "write": 10.0,
        "pool": 10.0,
    }
    # The exact header set a receiver sees: nothing from the organisation format.
    assert {name.lower() for name in request.headers} == HEADER_NAMES


async def test_sealed_secret_gives_the_same_request(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    keys = [Fernet.generate_key().decode()]
    monkeypatch.setattr(organisations_settings, "ORG_SECRET_ENCRYPTION_KEYS", keys)
    request = await _send(db_async, monkeypatch, secret=secret_box.encrypt(KEY, keys))
    assert request.content == BODY
    assert request.headers["X-Cap-Signature"] == SIGNATURE
    assert {name.lower() for name in request.headers} == HEADER_NAMES


async def test_unsigned_hook_sends_no_signature(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    request = await _send(db_async, monkeypatch, secret=None)
    assert request.content == BODY
    assert request.headers["Content-Type"] == "application/json"
    assert "X-Cap-Signature" not in request.headers
    assert {name.lower() for name in request.headers} == HEADER_NAMES - {
        "x-cap-signature",
        "x-cap-signature-v2",
    }


async def test_new_headers_are_additive_and_v2_signs_the_timestamp(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    request = await _send(db_async, monkeypatch, secret=KEY)
    timestamp = request.headers["X-Cap-Timestamp"]
    assert timestamp.isdigit()
    assert uuid.UUID(request.headers["X-Cap-Event-Id"])
    assert request.headers["X-Cap-Signature-V2"] == sign_timestamped_event(
        KEY, BODY, int(timestamp), request.headers["X-Cap-Event-Id"]
    )
    assert request.headers["X-Cap-Signature"] == SIGNATURE


async def test_event_id_is_stable_per_delivery_and_unique_between_deliveries(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    job = CapJobEvent(id=uuid.uuid4(), kind="publish.webhooks", payload=PAYLOAD)
    seen: list[httpx.Request] = []
    first = await _send(db_async, monkeypatch, secret=KEY, job=job, seen=seen)
    # A retry of the same job to the same hook (progress cleared): same event id.
    job.result = None
    await publishers.publish_webhooks(
        session=db_async, job=job, http_client=httpx.AsyncClient()
    )
    assert len(seen) == 2
    assert seen[1].headers["X-Cap-Event-Id"] == first.headers["X-Cap-Event-Id"]
    # A different job (a different delivery) gets a different id.
    other = CapJobEvent(id=uuid.uuid4(), kind="publish.webhooks", payload=PAYLOAD)
    await publishers.publish_webhooks(
        session=db_async, job=other, http_client=httpx.AsyncClient()
    )
    assert seen[2].headers["X-Cap-Event-Id"] != first.headers["X-Cap-Event-Id"]


def test_v2_signer_rejects_an_event_id_that_is_not_a_canonical_uuid() -> None:
    for bad in ("not-a-uuid", str(uuid.uuid4()).upper()):
        with pytest.raises(ValueError, match="UUID"):
            sign_timestamped_event(KEY, BODY, 1, bad)
