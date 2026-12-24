"""Resend sends are bounded, idempotent and do not log the address (audit 28 Nov 2026).

The real Resend SDK runs down to its HTTP client; ``requests.request`` is replaced,
so nothing leaves the process.
"""

import json
import logging
import threading
from collections.abc import Iterator
from typing import Any

import anyio
import pytest
import resend
from resend import http_client_requests
from resend.exceptions import ResendError

from src import email as email_module
from src.email_config import email_settings
from tests.utils.lock_waits import wait_until

pytestmark = pytest.mark.usefixtures("production_delivery")

# Captured before conftest swaps both for recorders that never reach the SDK.
_real_send_email = email_module.send_email
_real_resend_send = resend.Emails.send


class _Reply:
    def __init__(self, status: int, body: dict[str, Any]) -> None:
        self.status_code = status
        self.content = json.dumps(body).encode()
        self.headers = {"content-type": "application/json"}

    def iter_content(self, **_options: Any) -> Iterator[bytes]:
        yield self.content

    def close(self) -> None:
        pass


class _FakeHttp:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []
        self.replies: list[_Reply] = []

    def request(self, **kwargs: Any) -> _Reply:
        self.calls.append(kwargs)
        return self.replies.pop(0) if self.replies else _Reply(200, {"id": "re_1"})

    def reply(self, status: int, body: dict[str, Any]) -> None:
        self.replies.append(_Reply(status, body))


@pytest.fixture
def resend_http(monkeypatch: pytest.MonkeyPatch) -> _FakeHttp:
    """Run the real SDK against a fake HTTP layer that records each request."""
    fake = _FakeHttp()
    monkeypatch.setattr(email_settings, "RESEND_API_KEY", "re_test")
    monkeypatch.setattr(email_settings, "EMAILS_FROM_EMAIL", "noreply@example.com")
    monkeypatch.setattr(resend.Emails, "send", _real_resend_send)
    monkeypatch.setattr(http_client_requests.requests, "request", fake.request)
    return fake


def test_resend_calls_time_out_after_ten_seconds(
    resend_http: _FakeHttp,
) -> None:
    """The SDK default is 30 s; a hung Resend now frees its thread after 10 s."""
    _real_send_email(email_to="reader@example.com", subject="Hi", html_content="x")
    assert resend_http.calls[0]["timeout"] == email_module.RESEND_TIMEOUT_SECONDS == 10


def test_queued_and_direct_mail_share_the_send_pace_and_cooldown(
    resend_http: _FakeHttp, monkeypatch: pytest.MonkeyPatch
) -> None:
    now = 0.0

    def send(key: str | None = None) -> None:
        _real_send_email(
            email_to="reader@example.com",
            subject="Hello",
            html_content="x",
            idempotency_key=key,
        )

    def advance(seconds: float) -> None:
        nonlocal now
        now += seconds
        if now == 0.5:
            # A second run wins the slot before the waiting caller resumes.
            resend_http.reply(429, {"name": "rate_limit_exceeded", "message": "Busy"})
            with pytest.raises(ResendError):
                send("outbox/2")

    monkeypatch.setattr(email_settings, "RESEND_SENDS_PER_SECOND", 2)
    monkeypatch.setattr(email_module, "_send_clock", lambda: now)
    monkeypatch.setattr(email_module, "_send_sleep", advance)
    monkeypatch.setattr(resend.default_http_client, "_next_send", 0.0)

    send("outbox/1")
    assert now == 0.0
    now += 0.125
    send()
    assert now == 1.5
    now += 3.0
    send("outbox/3")
    assert now == 4.5
    assert len(resend_http.calls) == 4


def test_the_idempotency_key_reaches_resend(
    resend_http: _FakeHttp,
) -> None:
    _real_send_email(
        email_to="reader@example.com",
        subject="Hi",
        html_content="x",
        idempotency_key="outbound-email/abc",
    )
    _real_send_email(email_to="reader@example.com", subject="Hi", html_content="x")
    assert resend_http.calls[0]["headers"]["Idempotency-Key"] == "outbound-email/abc"
    assert "Idempotency-Key" not in resend_http.calls[1]["headers"]


def test_a_reused_key_counts_as_sent(
    resend_http: _FakeHttp, caplog: pytest.LogCaptureFixture
) -> None:
    """On the reading that Resend stores only successful sends, a 409 for a changed
    body means the first attempt was accepted: the retry must not fail and send
    again later. That reading is not in Resend's docs, so it logs a WARNING with a
    structured field that makes each case visible."""
    resend_http.reply(
        409, {"name": "invalid_idempotent_request", "message": "Same key, new body"}
    )
    with caplog.at_level(logging.WARNING, logger="src.email"):
        _real_send_email(
            email_to="reader@example.com",
            subject="Hi",
            html_content="re-rendered",
            idempotency_key="notification-delivery/1",
        )
    assert len(resend_http.calls) == 1
    [record] = [
        r
        for r in caplog.records
        if getattr(r, "event", None) == "resend_idempotent_replay"
    ]
    assert record.levelno == logging.WARNING
    assert record.__dict__["key_kind"] == "notification-delivery"
    assert record.__dict__["area"] == "email.resend_idempotent_replay"
    assert "reader@example.com" not in record.getMessage()


def test_other_resend_errors_still_raise(resend_http: _FakeHttp) -> None:
    resend_http.reply(
        409, {"name": "concurrent_idempotent_requests", "message": "In progress"}
    )
    with pytest.raises(ResendError):
        _real_send_email(
            email_to="reader@example.com",
            subject="Hi",
            html_content="x",
            idempotency_key="notification-delivery/1",
        )
    resend_http.reply(409, {"name": "invalid_idempotent_request", "message": "x"})
    with pytest.raises(ResendError):
        # Without a key of ours, a 409 is not ours to explain away.
        _real_send_email(email_to="reader@example.com", subject="Hi", html_content="x")


def test_send_logs_never_name_the_address(
    resend_http: _FakeHttp, caplog: pytest.LogCaptureFixture
) -> None:
    _ = resend_http
    with caplog.at_level(logging.INFO, logger="src.email"):
        _real_send_email(
            email_to="private.person@example.com", subject="Hi", html_content="x"
        )
    assert "Email sent via Resend" in caplog.text
    assert "private.person" not in caplog.text


def test_smtp_send_logs_never_name_the_address(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    class FakeSMTP:
        def __init__(self, *_args: object, **_kwargs: object) -> None: ...

        def send_message(self, _msg: object) -> None: ...

        def quit(self) -> None: ...

    monkeypatch.setattr(email_settings, "RESEND_API_KEY", None)
    monkeypatch.setattr(email_settings, "SMTP_HOST", "mailpit")
    monkeypatch.setattr(email_settings, "SMTP_PORT", 1025)
    monkeypatch.setattr(email_settings, "SMTP_TLS", False)
    monkeypatch.setattr(email_settings, "SMTP_SSL", False)
    monkeypatch.setattr(email_settings, "EMAILS_FROM_EMAIL", "noreply@example.com")
    monkeypatch.setattr(email_module.smtplib, "SMTP", FakeSMTP)
    with caplog.at_level(logging.INFO, logger="src.email"):
        _real_send_email(
            email_to="private.person@example.com", subject="Hi", html_content="x"
        )
    assert "Email sent via SMTP" in caplog.text
    assert "private.person" not in caplog.text


def _limit(monkeypatch: pytest.MonkeyPatch, slots: int) -> anyio.CapacityLimiter:
    limiter = anyio.CapacityLimiter(slots)
    monkeypatch.setattr(email_module, "_slots", lambda: limiter)
    return limiter


async def test_run_send_runs_at_most_the_slot_count_at_once(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A hung provider holds at most MAX_CONCURRENT_SENDS threads; the rest wait on
    the event loop and give up after SEND_SLOT_WAIT_SECONDS without sending."""
    _limit(monkeypatch, 2)
    monkeypatch.setattr(email_module, "SEND_SLOT_WAIT_SECONDS", 0.2)
    release = threading.Event()
    started: list[str] = []

    def hung(**kwargs: str) -> None:
        started.append(kwargs["email_to"])
        release.wait(5)

    outcomes: list[str] = []

    async def one(address: str) -> None:
        try:
            await email_module.run_send(hung, email_to=address)
            outcomes.append("sent")
        except email_module.EmailBusyError:
            outcomes.append("busy")

    async with anyio.create_task_group() as group:
        group.start_soon(one, "a@example.com")
        group.start_soon(one, "b@example.com")
        await wait_until(lambda: len(started) == 2)
        group.start_soon(one, "c@example.com")
        await wait_until(lambda: "busy" in outcomes)
        release.set()

    assert sorted(started) == ["a@example.com", "b@example.com"]
    assert sorted(outcomes) == ["busy", "sent", "sent"]


async def test_run_send_frees_the_slot_when_the_send_fails(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    limiter = _limit(monkeypatch, 1)

    def boom(**_kwargs: object) -> None:
        raise RuntimeError("provider down")

    with pytest.raises(RuntimeError):
        await email_module.run_send(boom, email_to="a@example.com")
    assert limiter.borrowed_tokens == 0
    sent: list[object] = []

    def record(**kwargs: object) -> None:
        sent.append(kwargs)

    await email_module.run_send(record, email_to="a@example.com", subject="s")
    assert sent == [{"email_to": "a@example.com", "subject": "s"}]


def test_a_slow_dribbling_answer_hits_the_total_deadline(
    resend_http: _FakeHttp, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Every read is inside the per-operation timeout, yet the send as a whole is cut
    off: the failure is the retryable HttpClientError, not an endless wait (#2065)."""
    now = [1000.0]
    monkeypatch.setattr("src.email.time.monotonic", lambda: now[0])

    class _Dribble(_Reply):
        def iter_content(self, **_options: Any) -> Iterator[bytes]:
            for _ in range(10_000):
                now[0] += 5.0  # a byte every 5 s: never a 10 s read timeout
                yield b" "

    resend_http.replies.append(_Dribble(200, {}))

    with pytest.raises(ResendError) as caught:
        _real_send_email(email_to="reader@example.com", subject="Hi", html_content="x")

    assert caught.value.error_type == "HttpClientError"
    assert email_module.classify_send_failure(caught.value) is (
        email_module.SendFailure.RETRYABLE
    )
    assert now[0] < 1000.0 + email_module.RESEND_TOTAL_DEADLINE_SECONDS + 10


@pytest.mark.parametrize(
    ("name", "key", "calls"),
    [
        ("rate_limit_exceeded", None, 2),
        ("rate_limit_exceeded", "outbox/1", 1),
        ("daily_quota_exceeded", None, 1),
    ],
)
def test_only_direct_mail_is_tried_again_after_a_short_refusal(
    resend_http: _FakeHttp,
    monkeypatch: pytest.MonkeyPatch,
    name: str,
    key: str | None,
    calls: int,
) -> None:
    now = 0.0

    def advance(seconds: float) -> None:
        nonlocal now
        now += seconds

    monkeypatch.setattr(email_module, "_send_clock", lambda: now)
    monkeypatch.setattr(email_module, "_send_sleep", advance)
    monkeypatch.setattr(resend.default_http_client, "_next_send", 0.0)
    resend_http.reply(429, {"name": name, "message": "Busy"})

    def send() -> None:
        _real_send_email(
            email_to="reader@example.com",
            subject="Code",
            html_content="x",
            idempotency_key=key,
        )

    if calls == 2:
        send()
    else:
        with pytest.raises(ResendError):
            send()
    assert len(resend_http.calls) == calls
