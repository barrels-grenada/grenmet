"""Turnstile verifier and enforcement on every public form."""

import json
import uuid
from collections.abc import Callable
from unittest.mock import MagicMock
from urllib.parse import parse_qs

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.requests import Request

from src import turnstile

type Handler = Callable[[httpx.Request], httpx.Response]
type Form = tuple[str, dict[str, object]]


def _request(ip: str = "203.0.113.9") -> Request:
    return Request({"type": "http", "headers": [], "client": (ip, 1234)})


def _use(monkeypatch: pytest.MonkeyPatch, handler: Handler) -> None:
    monkeypatch.setattr(turnstile, "_transport", httpx.MockTransport(handler))


def _enable(monkeypatch: pytest.MonkeyPatch, secret: str | None = "s3cret") -> None:
    monkeypatch.setattr(turnstile.turnstile_settings, "TURNSTILE_ENABLED", True)
    monkeypatch.setattr(turnstile.turnstile_settings, "TURNSTILE_SECRET_KEY", secret)


def _ok(_: httpx.Request) -> httpx.Response:
    return httpx.Response(200, json={"success": True})


def _rejected(_: httpx.Request) -> httpx.Response:
    return httpx.Response(
        200, json={"success": False, "error-codes": ["invalid-input-response"]}
    )


async def test_siteverify_posts_secret_token_and_ip(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return _ok(request)

    _enable(monkeypatch)
    _use(monkeypatch, handler)
    outcome = await turnstile._siteverify("tok", "203.0.113.9", "s3cret")
    assert outcome is turnstile.TurnstileOutcome.PASSED
    [request] = seen
    assert str(request.url) == turnstile.SITEVERIFY_URL
    assert parse_qs(request.content.decode()) == {
        "secret": ["s3cret"],
        "response": ["tok"],
        "remoteip": ["203.0.113.9"],
    }


async def test_disabled_skips_the_check(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(turnstile.turnstile_settings, "TURNSTILE_ENABLED", False)

    def handler(_: httpx.Request) -> httpx.Response:
        raise AssertionError("Cloudflare must not be called when disabled")

    _use(monkeypatch, handler)
    await turnstile.require_turnstile(_request(), None)


async def test_enabled_without_secret_is_503(monkeypatch: pytest.MonkeyPatch) -> None:
    # Patch the module logger, not caplog: other tests in a shard may
    # reconfigure logging, and the alert must not depend on test order.
    logged = MagicMock()
    monkeypatch.setattr(turnstile, "logger", logged)
    _enable(monkeypatch, secret=None)
    with pytest.raises(turnstile.VerificationUnavailableError) as info:
        await turnstile.require_turnstile(_request(), "tok")
    assert info.value.status_code == 503
    assert "TURNSTILE_SECRET_KEY" in logged.error.call_args.args[0]


async def test_enabled_requires_a_token(monkeypatch: pytest.MonkeyPatch) -> None:
    _enable(monkeypatch)
    _use(monkeypatch, _ok)
    with pytest.raises(turnstile.VerificationFailedError):
        await turnstile.require_turnstile(_request(), None)


def _forms() -> list[Form]:
    """Every public form. Tests that post them take ``db_async``, which seeds the
    default public sites (``barrels``, ``signal``) the site routes need."""
    unique = uuid.uuid4().hex[:10]
    return [
        (
            "/api/v1/contact/messages",
            {
                "site": "mbia",
                "name": "Jane Reader",
                "email": f"jane-{unique}@example.com",
                "subject": f"Turnstile {unique}",
                "message": "Please check the bot gate works.",
            },
        ),
        (
            "/api/v1/contact/data-requests",
            {
                "name": "Dr Ada Researcher",
                "email": f"ada-{unique}@example.com",
                "organisation": f"Org {unique}",
                "purpose": "Flood risk study for the south coast.",
                "parameters": ["rainfall"],
                "stations": "Maurice Bishop International Airport",
                "period_start": "2000-01-01",
                "period_end": "2020-12-31",
                "data_format": "csv",
                "intended_use": "academic",
                "consent": True,
            },
        ),
        (
            "/api/v1/subscriptions",
            {"list_key": "signal", "email": f"reader-{unique}@example.com"},
        ),
        (
            "/api/v1/contact/public/barrels/messages",
            {
                "name": "Jane Reader",
                "email": f"jane-site-{unique}@example.com",
                "subject": f"Site turnstile {unique}",
                "message": "Please check the site bot gate works.",
            },
        ),
        (
            "/api/v1/subscriptions/public/signal",
            {"email": f"reader-site-{unique}@example.com"},
        ),
        (
            "/api/v1/feedback",
            {"site": "docs", "page_path": f"/turnstile/{unique}", "helpful": True},
        ),
    ]


@pytest.mark.usefixtures("db_async")
async def test_every_form_enforces_when_enabled(
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable(monkeypatch)
    _use(monkeypatch, _rejected)
    for url, payload in _forms():
        missing = await async_client.post(url, json=payload)
        assert missing.status_code == 400, url
        assert missing.json() == {"detail": "Verification failed"}, url
        rejected = await async_client.post(
            url, json={**payload, "turnstile_token": "bad"}
        )
        assert rejected.status_code == 400, url
        assert "error-codes" not in json.dumps(rejected.json()), url


@pytest.mark.usefixtures("db_async")
async def test_every_form_accepts_a_verified_token(
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable(monkeypatch)
    _use(monkeypatch, _ok)
    for url, payload in _forms():
        resp = await async_client.post(url, json={**payload, "turnstile_token": "ok"})
        assert resp.status_code == 202, (url, resp.text)


@pytest.mark.usefixtures("db_async")
async def test_forms_open_when_disabled(
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(turnstile.turnstile_settings, "TURNSTILE_ENABLED", False)
    for url, payload in _forms():
        resp = await async_client.post(url, json=payload)
        assert resp.status_code == 202, (url, resp.text)


@pytest.mark.usefixtures("db_async")
async def test_cloudflare_outage_blocks_forms(
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("down", request=request)

    _enable(monkeypatch)
    _use(monkeypatch, handler)
    for url, payload in _forms():
        resp = await async_client.post(url, json={**payload, "turnstile_token": "ok"})
        assert resp.status_code == 400, url


class _Policy:
    def __init__(self, mode: str, secret: str | None = None) -> None:
        self.mode = mode
        self.secret = secret


async def test_site_policy_off_skips_even_when_globally_enabled(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable(monkeypatch)
    _use(monkeypatch, _rejected)
    await turnstile.require_turnstile(_request(), None, _Policy("off"))


async def test_site_policy_enforce_uses_the_site_secret(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(turnstile.turnstile_settings, "TURNSTILE_ENABLED", False)
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return _ok(request)

    _use(monkeypatch, handler)
    await turnstile.require_turnstile(_request(), "tok", _Policy("enforce", "site-s"))
    assert parse_qs(seen[0].content.decode())["secret"] == ["site-s"]
    with pytest.raises(turnstile.VerificationFailedError):
        await turnstile.require_turnstile(
            _request(), None, _Policy("enforce", "site-s")
        )


async def test_site_policy_enforce_without_secret_is_503(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable(monkeypatch)
    with pytest.raises(turnstile.VerificationUnavailableError):
        await turnstile.require_turnstile(_request(), "tok", _Policy("enforce"))


async def test_site_policy_inherit_follows_global_settings(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(turnstile.turnstile_settings, "TURNSTILE_ENABLED", False)
    await turnstile.require_turnstile(_request(), None, _Policy("inherit"))
    _enable(monkeypatch)
    with pytest.raises(turnstile.VerificationFailedError):
        await turnstile.require_turnstile(_request(), None, _Policy("inherit"))


@pytest.mark.parametrize("status", [400, 403, 404])
async def test_other_4xx_answers_are_rejected(
    monkeypatch: pytest.MonkeyPatch, status: int
) -> None:
    _enable(monkeypatch)
    _use(monkeypatch, lambda _: httpx.Response(status, json={}))
    outcome = await turnstile._siteverify("tok", None, "s3cret")
    assert outcome is turnstile.TurnstileOutcome.REJECTED


@pytest.mark.parametrize("status", [429, 500, 503])
async def test_rate_limit_and_server_errors_are_unreachable(
    monkeypatch: pytest.MonkeyPatch, status: int
) -> None:
    _enable(monkeypatch)
    _use(monkeypatch, lambda _: httpx.Response(status, json={}))
    outcome = await turnstile._siteverify("tok", None, "s3cret")
    assert outcome is turnstile.TurnstileOutcome.UNREACHABLE


async def test_a_malformed_body_is_rejected_not_unreachable(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _enable(monkeypatch)
    _use(monkeypatch, lambda _: httpx.Response(200, content=b"<html>not json"))
    outcome = await turnstile._siteverify("tok", None, "s3cret")
    assert outcome is turnstile.TurnstileOutcome.REJECTED


async def test_a_timeout_is_unreachable(monkeypatch: pytest.MonkeyPatch) -> None:
    def slow(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=request)

    _enable(monkeypatch)
    _use(monkeypatch, slow)
    outcome = await turnstile._siteverify("tok", None, "s3cret")
    assert outcome is turnstile.TurnstileOutcome.UNREACHABLE


@pytest.mark.parametrize(
    "value",
    [
        "1x0000000000000000000000000000000AA",
        "2x0000000000000000000000000000000AA",
        "3x0000000000000000000000000000000AA",
        "1x00000000000000000000AA",
        "1x00000000000000000000BB",
        "2x00000000000000000000AB",
        "3x00000000000000000000FF",
    ],
)
def test_cloudflare_test_keys_are_recognised(value: str) -> None:
    assert turnstile.is_test_key(value)


@pytest.mark.parametrize(
    "value",
    [
        " 1x0000000000000000000000000000000AA",
        "1x00000000000000000000AA\n",
        "\t3x00000000000000000000FF  ",
    ],
)
def test_padded_test_keys_are_recognised(value: str) -> None:
    """Whitespace is stripped first: padding must not hide a test key."""
    assert turnstile.is_test_key(value)


@pytest.mark.parametrize(
    "value",
    [
        None,
        "",
        # The shape of a real Cloudflare key.
        "0x4AAAAAAAturnstile-fixture",
        "4x00000000000000000000AA",
        # Cloudflare publishes the test keys in this exact case, so a lower-case
        # form is not one of them.
        "1x0000000000000000000000000000000aa",
        "1X0000000000000000000000000000000AA",
        # A test key inside a longer value is not a test key (fullmatch).
        "key-1x0000000000000000000000000000000AA",
    ],
)
def test_other_keys_are_not_test_keys(value: str | None) -> None:
    assert not turnstile.is_test_key(value)


@pytest.mark.parametrize("name", ["TURNSTILE_SECRET_KEY", "AUTH_TURNSTILE_SECRET_KEY"])
def test_test_secret_in_production_is_reported(
    monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    monkeypatch.setattr(turnstile.settings, "ENVIRONMENT", "production")
    monkeypatch.setattr(turnstile.turnstile_settings, "TURNSTILE_SECRET_KEY", None)
    monkeypatch.setattr(turnstile.turnstile_settings, "AUTH_TURNSTILE_SECRET_KEY", None)
    monkeypatch.setattr(
        turnstile.turnstile_settings, name, "1x0000000000000000000000000000000AA"
    )
    assert turnstile.production_test_key_settings() == [
        f"{name} is a Cloudflare test key"
    ]


def test_test_secret_outside_production_is_allowed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(turnstile.settings, "ENVIRONMENT", "staging")
    monkeypatch.setattr(
        turnstile.turnstile_settings,
        "TURNSTILE_SECRET_KEY",
        "1x0000000000000000000000000000000AA",
    )
    assert turnstile.production_test_key_settings() == []


def test_the_emergency_switch_does_not_waive_a_test_secret(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(turnstile.settings, "ENVIRONMENT", "production")
    monkeypatch.setattr(turnstile.turnstile_settings, "TURNSTILE_EMERGENCY_OFF", True)
    monkeypatch.setattr(turnstile.turnstile_settings, "AUTH_TURNSTILE_SECRET_KEY", None)
    monkeypatch.setattr(
        turnstile.turnstile_settings,
        "TURNSTILE_SECRET_KEY",
        "1x0000000000000000000000000000000AA",
    )
    assert turnstile.production_test_key_settings() == [
        "TURNSTILE_SECRET_KEY is a Cloudflare test key"
    ]


async def test_cloudflare_is_asked_with_no_transaction_open(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """#2842: a session that has only read ends its transaction before the call."""
    from src.db_io import assert_no_open_transaction

    def handler(request: httpx.Request) -> httpx.Response:
        assert_no_open_transaction(db_async)
        return _ok(request)

    _enable(monkeypatch)
    _use(monkeypatch, handler)
    await db_async.execute(select(1))
    assert db_async.in_transaction()
    outcome = await turnstile.check_turnstile(_request(), "tok", session=db_async)
    assert outcome is turnstile.TurnstileOutcome.PASSED


async def test_no_call_keeps_the_transaction(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A missing token makes no call, so the caller's transaction is left alone."""
    _enable(monkeypatch)
    await db_async.execute(select(1))
    outcome = await turnstile.check_turnstile(_request(), None, session=db_async)
    assert outcome is turnstile.TurnstileOutcome.REJECTED
    assert db_async.in_transaction()


@pytest.mark.usefixtures("db_async")
async def test_every_form_asks_cloudflare_with_no_transaction_open(
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """#2842: each form hands its request session to the check, which ends the
    transaction its site lookup opened before Cloudflare is asked."""
    sessions: list[AsyncSession] = []
    real_end = turnstile.end_transaction

    async def spying_end(session: AsyncSession) -> None:
        sessions.append(session)
        await real_end(session)

    def handler(request: httpx.Request) -> httpx.Response:
        assert sessions, "the form did not hand its session to the check"
        assert not sessions[-1].in_transaction()
        return _ok(request)

    _enable(monkeypatch)
    _use(monkeypatch, handler)
    monkeypatch.setattr(turnstile, "end_transaction", spying_end)
    for url, payload in _forms():
        sessions.clear()
        resp = await async_client.post(url, json={**payload, "turnstile_token": "ok"})
        assert resp.status_code == 202, (url, resp.text)
        assert len(sessions) == 1, url
