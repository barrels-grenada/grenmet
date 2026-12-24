"""Refusing a new password found in a breach (#2422).

The Pwned Passwords range API is mocked here. Each test checks one of: the query
sent (only the first five SHA-1 hex characters), the local match, padding entries,
fail-open outcomes, the setting's default, and that nothing secret reaches the logs.
"""

import asyncio
import hashlib
import logging
from collections.abc import Callable

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import breached_passwords
from src.auth.breached_passwords import BreachedPasswordError
from src.auth.config import auth_settings

# A distinctive canary: a common word would also match the log messages' own text.
PASSWORD = "canary-passphrase-Q7x"
DIGEST = (
    hashlib.sha1(PASSWORD.encode("utf-8"), usedforsecurity=False).hexdigest().upper()
)
PREFIX, SUFFIX = DIGEST[:5], DIGEST[5:]

type Handler = Callable[[httpx.Request], httpx.Response]


@pytest.fixture
def check_on(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(auth_settings, "BREACH_CHECK_ENABLED", True)


def _use(monkeypatch: pytest.MonkeyPatch, handler: Handler) -> None:
    monkeypatch.setattr(breached_passwords, "_transport", httpx.MockTransport(handler))


def _answer(body: str) -> Handler:
    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text=body)

    return handler


def _raise(exc: Exception) -> Handler:
    def handler(_: httpx.Request) -> httpx.Response:
        raise exc

    return handler


@pytest.mark.asyncio
@pytest.mark.usefixtures("check_on")
async def test_a_breached_password_is_refused(
    monkeypatch: pytest.MonkeyPatch, db_async: AsyncSession
) -> None:
    _use(
        monkeypatch,
        _answer(f"0018A45C4D1DEF81644B54AB7F969B88D65:1\r\n{SUFFIX}:3861493\r\n"),
    )
    with pytest.raises(BreachedPasswordError) as raised:
        await breached_passwords.refuse_if_breached(PASSWORD, session=db_async)
    assert raised.value.status_code == 400
    assert "data breach" in raised.value.message


@pytest.mark.asyncio
@pytest.mark.usefixtures("check_on")
async def test_an_unseen_password_is_accepted(
    monkeypatch: pytest.MonkeyPatch, db_async: AsyncSession
) -> None:
    _use(monkeypatch, _answer("0018A45C4D1DEF81644B54AB7F969B88D65:1\r\nFFFF:2\r\n"))
    await breached_passwords.refuse_if_breached(PASSWORD, session=db_async)


@pytest.mark.asyncio
@pytest.mark.usefixtures("check_on")
async def test_a_padding_entry_with_count_zero_is_not_a_breach(
    monkeypatch: pytest.MonkeyPatch, db_async: AsyncSession
) -> None:
    _use(monkeypatch, _answer(f"{SUFFIX}:0\r\n"))
    await breached_passwords.refuse_if_breached(PASSWORD, session=db_async)


@pytest.mark.asyncio
@pytest.mark.usefixtures("check_on")
async def test_only_the_prefix_leaves_the_server_with_padding(
    monkeypatch: pytest.MonkeyPatch, db_async: AsyncSession
) -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, text="")

    _use(monkeypatch, handler)
    await breached_passwords.refuse_if_breached(PASSWORD, session=db_async)
    [request] = seen
    assert request.url.host == "api.pwnedpasswords.com"
    assert request.url.path == f"/range/{PREFIX}"
    assert request.headers["Add-Padding"] == "true"
    assert request.content == b""
    # Neither the password, the rest of the hash nor the full hash is sent.
    sent = str(request.url) + str(request.headers)
    assert SUFFIX not in sent
    assert PASSWORD not in sent
    assert DIGEST not in sent


@pytest.mark.asyncio
@pytest.mark.usefixtures("check_on")
@pytest.mark.parametrize(
    "outcome",
    [
        _raise(httpx.ReadTimeout("slow")),
        _raise(httpx.ConnectError("refused")),
        _answer("not a range answer at all"),
    ],
    ids=["timeout", "connect-error", "unparseable-200"],
)
async def test_a_transport_failure_fails_open(
    monkeypatch: pytest.MonkeyPatch, outcome: Handler, db_async: AsyncSession
) -> None:
    _use(monkeypatch, outcome)
    await breached_passwords.refuse_if_breached(PASSWORD, session=db_async)


@pytest.mark.asyncio
@pytest.mark.usefixtures("check_on")
@pytest.mark.parametrize("status_code", [429, 500, 503], ids=["429", "500", "503"])
async def test_an_error_answer_fails_open(
    monkeypatch: pytest.MonkeyPatch, status_code: int, db_async: AsyncSession
) -> None:
    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(status_code, text=f"{SUFFIX}:9")

    _use(monkeypatch, handler)
    await breached_passwords.refuse_if_breached(PASSWORD, session=db_async)


@pytest.mark.asyncio
@pytest.mark.usefixtures("check_on")
async def test_failures_log_no_secret(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    db_async: AsyncSession,
) -> None:
    _use(monkeypatch, _raise(httpx.ReadTimeout("slow")))
    with caplog.at_level(logging.DEBUG):
        await breached_passwords.refuse_if_breached(PASSWORD, session=db_async)
    assert "Breached password check skipped" in caplog.text
    for secret in (PASSWORD, DIGEST, PREFIX, SUFFIX):
        assert secret not in caplog.text


@pytest.mark.asyncio
@pytest.mark.usefixtures("check_on")
async def test_a_refusal_logs_no_secret(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    db_async: AsyncSession,
) -> None:
    _use(monkeypatch, _answer(f"{SUFFIX}:5\r\n"))
    with caplog.at_level(logging.DEBUG), pytest.raises(BreachedPasswordError):
        await breached_passwords.refuse_if_breached(PASSWORD, session=db_async)
    for secret in (PASSWORD, DIGEST, PREFIX, SUFFIX):
        assert secret not in caplog.text


@pytest.mark.asyncio
async def test_disabled_setting_makes_no_request(
    monkeypatch: pytest.MonkeyPatch, db_async: AsyncSession
) -> None:
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(200, text=f"{SUFFIX}:5")

    _use(monkeypatch, handler)
    monkeypatch.setattr(auth_settings, "BREACH_CHECK_ENABLED", False)
    await breached_passwords.refuse_if_breached(PASSWORD, session=db_async)
    assert calls == []


@pytest.mark.parametrize(
    ("environment", "setting", "expected"),
    [
        ("production", None, True),
        ("staging", None, False),
        ("local", None, False),
        ("production", False, False),
        ("local", True, True),
    ],
    ids=[
        "production-default-on",
        "staging-default-off",
        "local-default-off",
        "production-turned-off",
        "local-turned-on",
    ],
)
def test_the_setting_defaults_on_in_production_only(
    monkeypatch: pytest.MonkeyPatch,
    environment: str,
    setting: bool | None,
    expected: bool,
) -> None:
    monkeypatch.setattr(auth_settings, "ENVIRONMENT", environment)
    monkeypatch.setattr(auth_settings, "BREACH_CHECK_ENABLED", setting)
    assert breached_passwords.enabled() is expected


class _SlowTransport(httpx.AsyncBaseTransport):
    """Answers only after a long wait, so the check's own timeout must end it."""

    async def handle_async_request(self, _request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(5)  # sleep-ok: stub that hangs
        return httpx.Response(200, text="")


@pytest.mark.asyncio
@pytest.mark.usefixtures("check_on")
async def test_a_slow_provider_is_cut_off_and_fails_open(
    monkeypatch: pytest.MonkeyPatch, db_async: AsyncSession
) -> None:
    monkeypatch.setattr(breached_passwords, "_transport", _SlowTransport())
    monkeypatch.setattr(breached_passwords, "TIMEOUT_SECONDS", 0.05)
    started = asyncio.get_running_loop().time()
    await breached_passwords.refuse_if_breached(PASSWORD, session=db_async)
    assert asyncio.get_running_loop().time() - started < 2


@pytest.mark.asyncio
@pytest.mark.usefixtures("check_on")
async def test_an_oversized_answer_fails_open(
    monkeypatch: pytest.MonkeyPatch, db_async: AsyncSession
) -> None:
    # The listing is at the top; the size cap still makes the answer unusable.
    body = f"{SUFFIX}:5\r\n" + "0" * (breached_passwords.MAX_BODY_BYTES + 10)
    _use(monkeypatch, _answer(body))
    await breached_passwords.refuse_if_breached(PASSWORD, session=db_async)


@pytest.mark.asyncio
@pytest.mark.usefixtures("check_on")
async def test_a_redirect_is_not_followed(
    monkeypatch: pytest.MonkeyPatch, db_async: AsyncSession
) -> None:
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(302, headers={"Location": "https://example.invalid/x"})

    _use(monkeypatch, handler)
    await breached_passwords.refuse_if_breached(PASSWORD, session=db_async)
    assert len(calls) == 1
