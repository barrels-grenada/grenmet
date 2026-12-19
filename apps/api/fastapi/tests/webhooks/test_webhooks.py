"""Resend webhook receiver (src/webhooks/router.py): Svix signature verification.

Covers constant-time verification, tamper rejection, and the fail-closed policy
when RESEND_WEBHOOK_SECRET is unset outside the local environment.
"""

import base64
import hashlib
import hmac
import json
import time

import httpx
import pytest

from src.config import settings
from src.email_config import email_settings
from src.webhooks.router import _verify_svix_signature

_URL = "/api/v1/webhooks/resend"
_SECRET = "whsec_" + base64.b64encode(b"test-signing-secret-0123456789").decode()
_BODY = json.dumps({"type": "email.delivered", "data": {"email_id": "abc"}})


def _sign(body: str, svix_id: str, ts: str, secret: str) -> str:
    raw_key = base64.b64decode(secret.removeprefix("whsec_"))
    to_sign = f"{svix_id}.{ts}.{body}"
    digest = hmac.new(raw_key, to_sign.encode(), hashlib.sha256).digest()
    return "v1," + base64.b64encode(digest).decode()


def _headers(signature: str, ts: str, svix_id: str = "msg_1") -> dict[str, str]:
    return {
        "svix-id": svix_id,
        "svix-timestamp": ts,
        "svix-signature": signature,
        "content-type": "application/json",
    }


@pytest.mark.usefixtures("db_async")
async def test_valid_signature_accepted(
    async_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(email_settings, "RESEND_WEBHOOK_SECRET", _SECRET)
    ts = str(int(time.time()))
    sig = _sign(_BODY, "msg_1", ts, _SECRET)

    resp = await async_client.post(_URL, content=_BODY, headers=_headers(sig, ts))
    assert resp.status_code == 200
    assert resp.json() == {"received": True}


@pytest.mark.usefixtures("db_async")
async def test_tampered_signature_rejected(
    async_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(email_settings, "RESEND_WEBHOOK_SECRET", _SECRET)
    ts = str(int(time.time()))
    sig = _sign(_BODY, "msg_1", ts, _SECRET)
    tampered = sig[:-4] + ("aaaa" if not sig.endswith("aaaa") else "bbbb")

    resp = await async_client.post(_URL, content=_BODY, headers=_headers(tampered, ts))
    assert resp.status_code == 401


@pytest.mark.usefixtures("db_async")
async def test_missing_headers_rejected(
    async_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(email_settings, "RESEND_WEBHOOK_SECRET", _SECRET)
    resp = await async_client.post(
        _URL, content=_BODY, headers={"content-type": "application/json"}
    )
    assert resp.status_code == 401


@pytest.mark.usefixtures("db_async")
async def test_stale_timestamp_rejected(
    async_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(email_settings, "RESEND_WEBHOOK_SECRET", _SECRET)
    stale = str(int(time.time()) - 10_000)
    sig = _sign(_BODY, "msg_1", stale, _SECRET)

    resp = await async_client.post(_URL, content=_BODY, headers=_headers(sig, stale))
    assert resp.status_code == 401


@pytest.mark.usefixtures("db_async")
async def test_unset_secret_fails_closed_outside_local(
    async_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(email_settings, "RESEND_WEBHOOK_SECRET", None)
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")

    resp = await async_client.post(
        _URL, content=_BODY, headers={"content-type": "application/json"}
    )
    assert resp.status_code == 401


@pytest.mark.usefixtures("db_async")
async def test_unset_secret_allowed_in_local(
    async_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(email_settings, "RESEND_WEBHOOK_SECRET", None)
    monkeypatch.setattr(settings, "ENVIRONMENT", "local")

    resp = await async_client.post(
        _URL, content=_BODY, headers={"content-type": "application/json"}
    )
    assert resp.status_code == 200


@pytest.mark.usefixtures("db_async")
@pytest.mark.parametrize(
    "body",
    [
        "null",
        "[]",
        '"text"',
        "{}",
        '{"type": [], "data": {}}',
        '{"type": "email.delivered", "data": null}',
        '{"type": "email.bounced", "data": {"bounce": null}}',
    ],
)
async def test_signed_malformed_envelopes_return_bad_request(
    async_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch, body: str
) -> None:
    monkeypatch.setattr(email_settings, "RESEND_WEBHOOK_SECRET", _SECRET)
    ts = str(int(time.time()))
    response = await async_client.post(
        _URL, content=body, headers=_headers(_sign(body, "msg_1", ts, _SECRET), ts)
    )
    assert response.status_code == 400


@pytest.mark.parametrize("secret", ["whsec_", "whsec_%%%%", "whsec_é"])
def test_invalid_signing_secret_is_rejected(secret: str) -> None:
    ts = str(int(time.time()))
    assert not _verify_svix_signature(
        _BODY.encode(), "msg_1", ts, _sign(_BODY, "msg_1", ts, _SECRET), secret
    )


def test_only_v1_signatures_are_accepted_and_rotation_is_supported() -> None:
    ts = str(int(time.time()))
    signature = _sign(_BODY, "msg_1", ts, _SECRET)
    assert not _verify_svix_signature(
        _BODY.encode(), "msg_1", ts, signature.replace("v1,", "v2,"), _SECRET
    )
    assert not _verify_svix_signature(_BODY.encode(), "msg_1", ts, "v1,é", _SECRET)
    assert _verify_svix_signature(
        _BODY.encode(), "msg_1", ts, "v1,invalid " + signature, _SECRET
    )


@pytest.mark.usefixtures("db_async")
async def test_signed_non_utf8_body_returns_bad_request(
    async_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(email_settings, "RESEND_WEBHOOK_SECRET", _SECRET)
    ts = str(int(time.time()))
    body = b"\xff"
    key = base64.b64decode(_SECRET.removeprefix("whsec_"))
    signature = (
        "v1,"
        + base64.b64encode(
            hmac.new(key, f"msg_1.{ts}.".encode() + body, hashlib.sha256).digest()
        ).decode()
    )
    response = await async_client.post(
        _URL, content=body, headers=_headers(signature, ts)
    )
    assert response.status_code == 400
