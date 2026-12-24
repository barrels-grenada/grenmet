"""Web Push: public endpoints, VAPID key generation and per-browser sending."""

import io
import json
import uuid
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
import requests
import requests.adapters
from pydantic import SecretStr
from pywebpush import WebPushException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.push import service
from src.push.cli import generate_vapid
from src.push.config import push_settings
from src.push.models import PushSubscription
from src.push.schemas import endpoint_is_allowed

pytestmark = pytest.mark.usefixtures("production_delivery")

_URL = "/api/v1/push/subscriptions"
_GOOD_ENDPOINT = "https://fcm.googleapis.com/fcm/send/"


def _body(endpoint: str | None = None) -> dict[str, Any]:
    return {
        "list_key": "gms-alerts",
        "endpoint": endpoint or f"{_GOOD_ENDPOINT}{uuid.uuid4().hex}",
        "keys": {"p256dh": "BPubKeyAAAAAAAAAA", "auth": "authsecretAAAA"},
    }


@pytest.fixture
def push_on(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(push_settings, "WEBPUSH_VAPID_PUBLIC_KEY", "pub-key")
    monkeypatch.setattr(
        push_settings, "WEBPUSH_VAPID_PRIVATE_KEY", SecretStr("priv-key")
    )
    monkeypatch.setattr(push_settings, "WEBPUSH_CONTACT", "mailto:ops@example.test")


@pytest.fixture
def push_off(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(push_settings, "WEBPUSH_VAPID_PUBLIC_KEY", None)
    monkeypatch.setattr(push_settings, "WEBPUSH_VAPID_PRIVATE_KEY", None)
    monkeypatch.setattr(push_settings, "WEBPUSH_CONTACT", None)


def test_generate_vapid_returns_base64url_pair() -> None:
    public, private = generate_vapid()
    assert len(public) == 87
    assert public.startswith("B")
    assert len(private) == 43
    assert "=" not in public + private


@pytest.mark.usefixtures("push_off")
@pytest.mark.no_db_reset
async def test_vapid_key_disabled_when_unset(async_client: httpx.AsyncClient) -> None:
    resp = await async_client.get("/api/v1/push/vapid-public-key")
    assert resp.status_code == 200
    assert resp.json() == {"enabled": False, "public_key": None}


@pytest.mark.usefixtures("push_on")
@pytest.mark.no_db_reset
async def test_vapid_key_returned_when_configured(
    async_client: httpx.AsyncClient,
) -> None:
    resp = await async_client.get("/api/v1/push/vapid-public-key")
    assert resp.json() == {"enabled": True, "public_key": "pub-key"}


@pytest.mark.usefixtures("push_off")
@pytest.mark.no_db_reset
async def test_subscribe_is_unavailable_when_disabled(
    async_client: httpx.AsyncClient,
) -> None:
    resp = await async_client.post(_URL, json=_body())
    assert resp.status_code == 503


@pytest.mark.usefixtures("push_on")
async def test_subscribe_stores_and_upserts(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    body = _body()
    assert (await async_client.post(_URL, json=body)).status_code == 201
    body["keys"]["auth"] = "rotatedsecretAA"
    assert (await async_client.post(_URL, json=body)).status_code == 201

    db_async.expire_all()
    rows = (
        await db_async.scalars(
            select(PushSubscription).where(
                PushSubscription.endpoint == body["endpoint"]
            )
        )
    ).all()
    assert len(rows) == 1
    assert rows[0].auth == "rotatedsecretAA"
    assert rows[0].failure_count == 0


@pytest.mark.parametrize(
    "endpoint",
    [
        "http://fcm.googleapis.com/fcm/send/x",
        "https://169.254.169.254/latest/meta-data",
        "https://evil.example.com/fcm.googleapis.com",
        "https://notfcm.googleapis.com.evil.test/x",
    ],
)
@pytest.mark.usefixtures("push_on")
@pytest.mark.no_db_reset
async def test_subscribe_rejects_unknown_push_services(
    async_client: httpx.AsyncClient, endpoint: str
) -> None:
    resp = await async_client.post(_URL, json=_body(endpoint))
    assert resp.status_code == 422


@pytest.mark.usefixtures("push_on")
async def test_unsubscribe_removes_and_is_idempotent(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    body = _body()
    await async_client.post(_URL, json=body)
    for _ in range(2):
        resp = await async_client.request(
            "DELETE", _URL, json={"endpoint": body["endpoint"]}
        )
        assert resp.status_code == 200
    db_async.expire_all()
    assert (
        await db_async.scalar(
            select(PushSubscription).where(
                PushSubscription.endpoint == body["endpoint"]
            )
        )
    ) is None


def _subscription() -> PushSubscription:
    return PushSubscription(
        list_key="gms-alerts",
        endpoint=f"{_GOOD_ENDPOINT}{uuid.uuid4().hex}",
        p256dh="BPubKeyAAAAAAAAAA",
        auth="authsecretAAAA",
    )


@pytest.mark.usefixtures("push_on")
async def test_send_success_passes_payload_and_vapid(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[dict[str, Any]] = []
    monkeypatch.setattr(service, "webpush", lambda **kw: calls.append(kw))
    outcome = await service.send(_subscription(), {"title": "t", "body": "b"})
    assert outcome.ok
    assert json.loads(calls[0]["data"]) == {"title": "t", "body": "b"}
    assert calls[0]["vapid_private_key"] == "priv-key"
    assert calls[0]["vapid_claims"] == {"sub": "mailto:ops@example.test"}


@pytest.mark.parametrize("status", [404, 410])
@pytest.mark.usefixtures("push_on")
async def test_send_marks_gone_on_404_and_410(
    monkeypatch: pytest.MonkeyPatch, status: int
) -> None:
    def boom(**_kw: Any) -> None:
        raise WebPushException("gone", response=SimpleNamespace(status_code=status))

    monkeypatch.setattr(service, "webpush", boom)
    outcome = await service.send(_subscription(), {})
    assert outcome.gone
    assert not outcome.ok


@pytest.mark.usefixtures("push_on")
async def test_send_other_failures_are_not_gone(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def boom(**_kw: Any) -> None:
        raise WebPushException("busy", response=SimpleNamespace(status_code=503))

    monkeypatch.setattr(service, "webpush", boom)
    outcome = await service.send(_subscription(), {})
    assert not outcome.ok
    assert not outcome.gone
    assert outcome.error == "HTTP 503"


def _answer(status: int) -> WebPushException:
    return WebPushException("no", response=SimpleNamespace(status_code=status))


@pytest.mark.parametrize(
    ("failure", "counts"),
    [
        (requests.ReadTimeout(), False),
        (requests.ConnectTimeout(), False),
        (_answer(408), False),
        (_answer(429), False),
        (_answer(500), False),
        (_answer(503), False),
        (_answer(400), True),
        (_answer(401), False),
        (_answer(403), False),
        (WebPushException("Invalid p256dh key specified"), True),
        (ValueError("not a point on the curve"), True),
        (requests.ConnectionError(), True),
        (requests.exceptions.ChunkedEncodingError(), True),
    ],
    ids=repr,
)
@pytest.mark.usefixtures("push_on")
async def test_only_a_failure_of_its_own_counts_against_a_browser(
    monkeypatch: pytest.MonkeyPatch, failure: Exception, counts: bool
) -> None:
    """A slow or broken push service says nothing about the browser."""

    def fail(**_kw: Any) -> None:
        raise failure

    monkeypatch.setattr(service, "webpush", fail)
    outcome = await service.send(_subscription(), {})
    assert (outcome.ok, outcome.gone, outcome.counts) == (False, False, counts)
    # No answer: record_outcome counts it only for a browser that never had one.
    broken_off = (requests.ConnectionError, requests.exceptions.ChunkedEncodingError)
    assert outcome.unreached == (type(failure) in broken_off)


@pytest.mark.usefixtures("push_off")
async def test_send_does_nothing_when_disabled() -> None:
    outcome = await service.send(_subscription(), {})
    assert not outcome.ok
    assert outcome.error == "web push not configured"
    assert not outcome.counts


@pytest.mark.parametrize(
    "endpoint",
    [
        "https://evil.example/push/abc",
        "http://fcm.googleapis.com/fcm/send/abc",
        "https://fcm.googleapis.com.evil.example/fcm/send/abc",
        "https://169.254.169.254/latest/meta-data",
    ],
)
@pytest.mark.usefixtures("push_on")
async def test_send_rechecks_the_allowlist_and_never_posts_elsewhere(
    monkeypatch: pytest.MonkeyPatch, endpoint: str
) -> None:
    """A row written around the API schema (a script, a migration) is still
    refused at send time and marked gone, so the worker deletes it (#2389)."""
    calls: list[dict[str, Any]] = []
    monkeypatch.setattr(service, "webpush", lambda **kw: calls.append(kw))
    row = _subscription()
    row.endpoint = endpoint
    outcome = await service.send(row, {"title": "t"})
    assert calls == []
    assert not outcome.ok
    assert outcome.gone
    assert outcome.error == "endpoint not on the push service allowlist"


@pytest.mark.usefixtures("push_on")
async def test_send_uses_a_session_that_never_follows_redirects(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sessions: list[object] = []
    monkeypatch.setattr(
        service, "webpush", lambda **kw: sessions.append(kw["requests_session"])
    )
    assert (await service.send(_subscription(), {})).ok
    assert isinstance(sessions[0], service.NoRedirectSession)


def test_no_redirect_session_returns_the_redirect_instead_of_following_it() -> None:
    """A push service answering 3xx must not steer the worker to another host."""
    seen: list[str] = []

    class Recorder(requests.adapters.HTTPAdapter):
        def send(
            self, request: requests.PreparedRequest, *_args: Any, **_kwargs: Any
        ) -> requests.Response:
            seen.append(str(request.url))
            response = requests.Response()
            response.status_code = 307
            response.headers["Location"] = "https://169.254.169.254/latest"
            response.url = str(request.url)
            response.request = request
            response.raw = io.BytesIO(b"")
            return response

    session = service.NoRedirectSession()
    session.mount("https://", Recorder())
    response = session.post(f"{_GOOD_ENDPOINT}abc", data=b"x", allow_redirects=True)
    assert response.status_code == 307
    assert seen == [f"{_GOOD_ENDPOINT}abc"]


#: Endpoints whose host urlsplit and urllib3 (pywebpush's transport) read differently,
#: or that hide another host in credentials, a port or an odd host form (#2389).
_PARSER_TRICKS = [
    "https://evil.com\\@fcm.googleapis.com/x",  # urllib3 connects to evil.com
    "https://EVIL.COM\\@FCM.GOOGLEAPIS.COM/x",
    "https://evil.com\\\\@fcm.googleapis.com/x",
    "https://evil.com%5C@fcm.googleapis.com/x",
    "https://evil.com%5c@fcm.googleapis.com/x",
    "https://fcm.googleapis.com@evil.com/",
    "https://fcm.googleapis.com:@fcm.googleapis.com/x",
    "https://user:pass@fcm.googleapis.com/x",
    "https://@fcm.googleapis.com/x",
    "https://evil.com\t@fcm.googleapis.com/x",
    "https://evil.com @fcm.googleapis.com/x",
    "https://fcm.googleapis.com/x\\y",
    " https://fcm.googleapis.com/x",
    "https://fcm.googleapis.com/x\n",
    "https://fcm.googleapis.com\x00.evil.com/x",
    "https://fcm.googleapis.com./x",
    "https://a.fcm.googleapis.com./x",
    "https://fcm.googleapis.com:/x",
    "https://fcm.googleapis.com:8443/x",
    "https://fcm.googleapis.com:80/x",
    "https://fcm.googleapis.com:99999/x",
    "https://evil.com%2f.fcm.googleapis.com/x",
    "https://[::1]/fcm.googleapis.com",
    "HTTP://fcm.googleapis.com/x",
    "wss://fcm.googleapis.com/x",
]


@pytest.mark.parametrize("endpoint", _PARSER_TRICKS)
def test_endpoint_parser_tricks_are_refused(endpoint: str) -> None:
    assert not endpoint_is_allowed(endpoint)


def test_the_backslash_trick_really_splits_the_parsers() -> None:
    """Keeps the reason for the rule visible: urlsplit and urllib3 disagree."""
    from urllib.parse import urlsplit

    from urllib3.util import parse_url

    trick = "https://evil.com\\@fcm.googleapis.com/x"
    assert urlsplit(trick).hostname == "fcm.googleapis.com"
    assert parse_url(trick).host == "evil.com"


@pytest.mark.parametrize(
    "endpoint",
    [
        "https://fcm.googleapis.com/fcm/send/abc:APA91b-x_y",
        "https://FCM.googleapis.com/fcm/send/abc",
        "https://fcm.googleapis.com:443/fcm/send/abc",
        "https://updates.push.services.mozilla.com/wpush/v2/gAAAAAB",
        "https://web.push.apple.com/QGv2-abc",
        "https://wns2-par02p.notify.windows.com/w/?token=BQYAAAB%2bx%3d",
        "https://fcm.googleapis.com/fcm/send/a@b",
    ],
)
def test_real_push_service_endpoints_are_allowed(endpoint: str) -> None:
    assert endpoint_is_allowed(endpoint)


@pytest.mark.parametrize("endpoint", _PARSER_TRICKS[:6])
@pytest.mark.usefixtures("push_on")
@pytest.mark.no_db_reset
async def test_subscribe_refuses_parser_tricks(
    async_client: httpx.AsyncClient, endpoint: str
) -> None:
    resp = await async_client.post(_URL, json=_body(endpoint))
    assert resp.status_code == 422


@pytest.mark.usefixtures("push_on")
async def test_a_stored_parser_trick_is_never_sent(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[dict[str, Any]] = []
    monkeypatch.setattr(service, "webpush", lambda **kw: calls.append(kw))
    row = _subscription()
    row.endpoint = "https://evil.com\\@fcm.googleapis.com/x"
    outcome = await service.send(row, {})
    assert calls == []
    assert outcome.gone
