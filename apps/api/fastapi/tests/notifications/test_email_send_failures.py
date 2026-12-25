"""A refused email fails once; everything else retries as before (#2727).

``email.classify_send_failure`` is the one place that decides. The outbox handlers
and the two legacy drains all read it, so they agree. Real ``outbox.drain`` runs on
private topics bound to the real handlers.
"""

import json
import logging
import smtplib
import uuid
from collections.abc import Callable, Iterator
from datetime import timedelta
from typing import Any

import pytest
import resend
from resend import exceptions as resend_errors
from resend import http_client_requests
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src import email as email_module
from src import operational_metrics, outbox, provider_health
from src.auth import devices
from src.email import SendFailure, classify_send_failure
from src.email_config import email_settings
from src.notifications import dispatch, outbox_handlers
from src.notifications import service as notification_service
from src.notifications.config import notification_settings
from src.notifications.models import (
    DeliveryStatus,
    Notification,
    NotificationDelivery,
    OutboundEmail,
    OutboundEmailStatus,
)
from src.outbox import Outbox, OutboxStatus
from src.utils.datetime import utc_now
from tests.factories import make_user

pytestmark = pytest.mark.usefixtures("production_delivery")

# Captured before conftest swaps both for recorders that never reach the SDK.
_real_send_email = email_module.send_email
_real_resend_send = resend.Emails.send

Failure = Callable[[str], Exception]


def _resend(code: int, name: str, text: str = "refused") -> resend_errors.ResendError:
    """The error the installed SDK raises for an API answer of ``code`` and ``name``."""
    with pytest.raises(resend_errors.ResendError) as caught:
        resend_errors.raise_for_code_and_type(code, name, text)
    return caught.value


def _validation(address: str) -> Exception:
    return _resend(422, "validation_error", f"Invalid `to` field: {address}")


def _timeout(_address: str) -> Exception:
    # What the SDK raises when its HTTP client times out or cannot connect.
    return _resend(500, "HttpClientError", "Request failed: read timed out")


def _rate_limit(_address: str) -> Exception:
    return _resend(429, "rate_limit_exceeded", "Too many requests")


def _quota(_address: str) -> Exception:
    return _resend(429, "daily_quota_exceeded", "Daily quota used up")


def _bad_key(_address: str) -> Exception:
    return _resend(403, "invalid_api_key", "API key is invalid")


@pytest.fixture
def counted(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, str]]:
    """The ``(source, error class)`` pairs sent to the refused-mail counter."""
    seen: list[tuple[str, str]] = []

    async def record(source: str, error_type: str) -> None:
        seen.append((source, error_type))

    monkeypatch.setattr(operational_metrics, "record_email_refused", record)
    return seen


# ── The classification ────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("code", "name", "expected_class", "kind"),
    [
        (400, "validation_error", "ValidationError", SendFailure.PERMANENT),
        (422, "validation_error", "ValidationError", SendFailure.PERMANENT),
        (
            422,
            "missing_required_field",
            "MissingRequiredFieldsError",
            SendFailure.PERMANENT,
        ),
        (
            422,
            "missing_required_fields",
            "MissingRequiredFieldsError",
            SendFailure.PERMANENT,
        ),
        (422, "invalid_attachment", "ResendError", SendFailure.PERMANENT),
        # Any other 4xx is not on the allow-list: it may be systemic (our code, our
        # account, a new API rule), so it is retried and stays loud.
        (422, "invalid_parameter", "ResendError", SendFailure.CONFIGURATION),
        # 400 is on the list for validation_error only.
        (400, "invalid_attachment", "ResendError", SendFailure.CONFIGURATION),
        (400, "missing_required_field", "ResendError", SendFailure.CONFIGURATION),
        (400, "invalid_idempotency_key", "ResendError", SendFailure.CONFIGURATION),
        (404, "not_found", "ResendError", SendFailure.CONFIGURATION),
        (405, "method_not_allowed", "ResendError", SendFailure.CONFIGURATION),
        (413, "payload_too_large", "ResendError", SendFailure.CONFIGURATION),
        (451, "security_error", "ResendError", SendFailure.CONFIGURATION),
        (422, "a_name_added_later", "ResendError", SendFailure.CONFIGURATION),
        (418, "a_code_added_later", "ResendError", SendFailure.CONFIGURATION),
        # The key, the sending domain or our own From address: a configuration fault.
        (401, "missing_api_key", "MissingApiKeyError", SendFailure.CONFIGURATION),
        (403, "invalid_api_key", "InvalidApiKeyError", SendFailure.CONFIGURATION),
        (400, "invalid_api_key", "ResendError", SendFailure.CONFIGURATION),
        (401, "restricted_api_key", "ResendError", SendFailure.CONFIGURATION),
        (401, "validation_error", "ValidationError", SendFailure.CONFIGURATION),
        (403, "validation_error", "ValidationError", SendFailure.CONFIGURATION),
        (422, "invalid_from_address", "ResendError", SendFailure.CONFIGURATION),
        # Worth another try.
        (429, "rate_limit_exceeded", "RateLimitError", SendFailure.RETRYABLE),
        (429, "daily_quota_exceeded", "RateLimitError", SendFailure.RETRYABLE),
        (429, "monthly_quota_exceeded", "RateLimitError", SendFailure.RETRYABLE),
        (500, "application_error", "ApplicationError", SendFailure.RETRYABLE),
        (500, "internal_server_error", "ResendError", SendFailure.RETRYABLE),
        (503, "application_error", "ResendError", SendFailure.RETRYABLE),
        (500, "HttpClientError", "ResendError", SendFailure.RETRYABLE),
        (409, "concurrent_idempotent_requests", "ResendError", SendFailure.RETRYABLE),
        (408, "request_timeout", "ResendError", SendFailure.RETRYABLE),
        # A proxy's non-JSON 4xx page reaches us as application_error.
        (400, "application_error", "ResendError", SendFailure.RETRYABLE),
    ],
)
def test_each_resend_error_is_classified(
    code: int, name: str, expected_class: str, kind: SendFailure
) -> None:
    error = _resend(code, name)
    assert type(error).__name__ == expected_class
    assert classify_send_failure(error) is kind


def test_a_missing_field_error_at_400_is_not_on_the_allow_list() -> None:
    """The SDK only builds this class at 422; built at 400 it is still not listed."""
    error = resend_errors.MissingRequiredFieldsError(
        message="x", error_type="missing_required_field", code=400
    )
    assert classify_send_failure(error) is SendFailure.CONFIGURATION


@pytest.mark.parametrize(
    "error",
    [
        email_module.EmailBusyError("busy"),
        TimeoutError("timed out"),
        ConnectionError("reset"),
        OSError("network unreachable"),
        resend_errors.NoContentError(),
        RuntimeError("anything else"),
    ],
)
def test_everything_that_is_not_a_refusal_is_retried(error: Exception) -> None:
    assert classify_send_failure(error) is SendFailure.RETRYABLE


def test_every_installed_resend_error_class_has_a_decision() -> None:
    """A new SDK error class must be classified here before it ships."""
    installed = {
        cls.__name__
        for cls in vars(resend_errors).values()
        if isinstance(cls, type) and issubclass(cls, Exception)
    }
    assert installed == {
        "ResendError",
        "MissingApiKeyError",
        "InvalidApiKeyError",
        "ValidationError",
        "MissingRequiredFieldsError",
        "ApplicationError",
        "RateLimitError",
        "NoContentError",
    }, (
        "The resend SDK's error classes changed. For each new class decide in "
        "src/email.py classify_send_failure: PERMANENT only if the refusal is about "
        "this one message or its recipient and can never succeed on a retry (add it "
        "to the allow-list); RETRYABLE if the provider or network was not ready; "
        "otherwise leave it CONFIGURATION (retried, error level). Then add a row to "
        "test_each_resend_error_is_classified and update this set."
    )


# ── The platform outbox ───────────────────────────────────────────────────────


def _address() -> str:
    return f"private-{uuid.uuid4().hex[:10]}@example.com"


@pytest.fixture
def configured(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(email_settings, "EMAILS_FROM_EMAIL", "noreply@example.com")
    monkeypatch.setattr(email_settings, "RESEND_API_KEY", "re_test")
    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", None)


def _fail_sends(monkeypatch: pytest.MonkeyPatch, failure: Failure) -> list[str]:
    calls: list[str] = []

    def failing(**kwargs: Any) -> None:
        calls.append(kwargs["email_to"])
        raise failure(kwargs["email_to"])

    monkeypatch.setattr(email_module, "send_email", failing)
    return calls


def _bind(monkeypatch: pytest.MonkeyPatch, topic: str, kind: str) -> None:
    handlers = {
        "deliver": (
            outbox_handlers.deliver_email,
            outbox_handlers._email_deliver_dead,
        ),
        "send": (outbox_handlers.send_email, outbox_handlers._email_send_dead),
    }
    handle, dead = handlers[kind]
    monkeypatch.setitem(outbox._HANDLERS, topic, handle)
    monkeypatch.setitem(outbox._DEAD_HANDLERS, topic, dead)


async def _queued_deliver(
    db: AsyncSession, monkeypatch: pytest.MonkeyPatch, address: str
) -> tuple[uuid.UUID, str]:
    """An ``email.deliver`` mail on a private topic: ``(outbound_email id, topic)``."""
    row = notification_service.enqueue_email(
        session=db,
        to_email=address,
        subject="Hello",
        transactional=True,
        template="subscription-confirm",
        props={
            "projectName": "Barrels Grenada",
            "listName": "Alerts",
            "confirmLink": "https://example.test/confirm?token=secret-token",
        },
    )
    await db.commit()
    topic = f"test.{uuid.uuid4().hex[:12]}"
    _bind(monkeypatch, topic, "deliver")
    await db.execute(
        update(Outbox)
        .where(
            Outbox.topic == notification_service.EMAIL_DELIVER,
            Outbox.dedupe_key == str(row.id),
        )
        .values(topic=topic)
    )
    await db.commit()
    return row.id, topic


async def _queued_send(
    db: AsyncSession, monkeypatch: pytest.MonkeyPatch, address: str
) -> str:
    """An ``email.send`` mail (whole message in the payload) on a private topic."""
    topic = f"test.{uuid.uuid4().hex[:12]}"
    _bind(monkeypatch, topic, "send")
    await outbox.enqueue(
        db,
        topic=topic,
        dedupe_key="k",
        payload={
            "to_email": address,
            "subject": "Booked",
            "html": "<p>manage link</p>",
            "transactional": True,
        },
    )
    await db.commit()
    return topic


async def _outbox_row(db: AsyncSession, topic: str) -> Outbox:
    found = await db.scalar(
        select(Outbox)
        .where(Outbox.topic == topic)
        .execution_options(populate_existing=True)
    )
    assert found is not None
    return found


async def _email(db: AsyncSession, row_id: uuid.UUID) -> OutboundEmail:
    found = await db.scalar(
        select(OutboundEmail)
        .where(OutboundEmail.id == row_id)
        .execution_options(populate_existing=True)
    )
    assert found is not None
    return found


async def _logged(db: AsyncSession, address: str) -> list[OutboundEmail]:
    return list(
        await db.scalars(
            select(OutboundEmail)
            .where(OutboundEmail.to_email == address)
            .execution_options(populate_existing=True)
        )
    )


def _loud(caplog: pytest.LogCaptureFixture) -> list[logging.LogRecord]:
    return [r for r in caplog.records if r.levelno >= logging.WARNING]


@pytest.mark.usefixtures("configured")
async def test_a_refused_outbound_email_fails_once_and_is_never_retried(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    counted: list[tuple[str, str]],
) -> None:
    address = _address()
    calls = _fail_sends(monkeypatch, _validation)
    email_id, topic = await _queued_deliver(db_async, monkeypatch, address)
    moment = utc_now() + timedelta(seconds=1)

    with caplog.at_level(logging.INFO):
        await outbox.drain(db_async, now=moment, only_topics=[topic])

    assert counted == [("email.deliver", "ValidationError")]
    mail = await _email(db_async, email_id)
    assert mail.status == OutboundEmailStatus.FAILED.value
    assert mail.last_error == "Delivery failed: ValidationError"
    assert (mail.attempts, mail.next_retry_at) == (1, None)
    assert (mail.props, mail.html) == ({}, None)
    # The mail is settled, so the outbox has nothing left to retry or dead-letter.
    queued = await _outbox_row(db_async, topic)
    assert (queued.status, queued.payload) == (OutboxStatus.DONE.value, {})

    [record] = _loud(caplog)
    assert record.levelno == logging.WARNING
    assert record.__dict__["error_type"] == "ValidationError"
    assert address not in caplog.text
    assert "Invalid `to` field" not in caplog.text

    # Nothing sends it again: not the next drains, not the legacy drain.
    for hours in (1, 2, 48):
        await outbox.drain(
            db_async, now=moment + timedelta(hours=hours), only_topics=[topic]
        )
    await dispatch.process_outbound_emails(session=db_async, limit=10_000)
    assert calls == [address]
    assert not dispatch.is_unsent(await _email(db_async, email_id))


@pytest.mark.usefixtures("configured")
async def test_a_refused_email_send_message_logs_one_failed_row(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    counted: list[tuple[str, str]],
) -> None:
    address = _address()
    calls = _fail_sends(monkeypatch, _validation)
    topic = await _queued_send(db_async, monkeypatch, address)
    moment = utc_now() + timedelta(seconds=1)

    with caplog.at_level(logging.INFO):
        await outbox.drain(db_async, now=moment, only_topics=[topic])
        await outbox.drain(
            db_async, now=moment + timedelta(hours=2), only_topics=[topic]
        )
        # The log row has no outbox row of its own: the legacy drain must leave it.
        await dispatch.process_outbound_emails(session=db_async, limit=10_000)

    assert calls == [address]
    assert counted == [("email.send", "ValidationError")]
    logs = await _logged(db_async, address)
    assert [(m.status, m.last_error, m.html, m.props, m.attempts) for m in logs] == [
        ("failed", "Delivery failed: ValidationError", None, {}, 1)
    ]
    queued = await _outbox_row(db_async, topic)
    assert (queued.status, queued.payload) == (OutboxStatus.DONE.value, {})
    [record] = _loud(caplog)
    assert record.levelno == logging.WARNING
    assert address not in caplog.text


def _queue_warnings(db: AsyncSession, count: int) -> None:
    for _ in range(count):
        notification_service.enqueue_email(
            session=db,
            to_email=_address(),
            subject="Warning",
            template="cap-alert",
            html="<p>Warning</p>",
            transactional=False,
        )


@pytest.mark.usefixtures("configured")
async def test_one_rate_limit_does_not_hold_the_rest_of_the_warning(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[str] = []

    def refuse_first(**kwargs: Any) -> None:
        calls.append(kwargs["email_to"])
        if len(calls) == 1:
            raise _rate_limit(kwargs["email_to"])

    monkeypatch.setattr(email_module, "send_email", refuse_first)
    _queue_warnings(db_async, 3)
    await db_async.commit()

    topic = notification_service.EMAIL_DELIVER
    assert await outbox.drain(db_async, only_topics=[topic]) == 2
    assert len(calls) == 3


@pytest.mark.usefixtures("configured")
async def test_repeated_rate_limits_stop_mail_but_not_other_work(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls = _fail_sends(monkeypatch, _rate_limit)
    _queue_warnings(db_async, 5)

    async def handle(_session: AsyncSession, _message: outbox.OutboxMessage) -> None:
        return None

    other = f"test.{uuid.uuid4().hex}"
    monkeypatch.setitem(outbox._HANDLERS, other, handle)
    await outbox.enqueue(db_async, topic=other, dedupe_key="other", payload={})
    await db_async.commit()

    topic = notification_service.EMAIL_DELIVER
    assert await outbox.drain(db_async, only_topics=[topic, other]) == 1

    assert len(calls) == 3
    attempts = await db_async.scalars(
        select(Outbox.attempts).where(Outbox.topic == topic)
    )
    assert list(attempts) == [0] * 5


@pytest.mark.usefixtures("configured")
async def test_a_skipped_mail_does_not_reset_the_refusals_in_a_row(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls = _fail_sends(monkeypatch, _rate_limit)
    _queue_warnings(db_async, 2)
    notification_service.enqueue_email(
        session=db_async,
        to_email=_address(),
        subject="Withdrawn",
        template="cap-alert",
        html="<p>Warning</p>",
        transactional=False,
    )

    async def withdrawn(_session: AsyncSession, row: OutboundEmail) -> str | None:
        return "withdrawn" if row.subject == "Withdrawn" else None

    monkeypatch.setattr(dispatch, "_withdrawn_reason", withdrawn)
    _queue_warnings(db_async, 3)
    await db_async.commit()

    topic = notification_service.EMAIL_DELIVER
    assert await outbox.drain(db_async, only_topics=[topic]) == 1
    assert len(calls) == 3


@pytest.mark.usefixtures("configured")
async def test_rate_limits_leave_a_warning_all_its_attempts(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls = _fail_sends(monkeypatch, _rate_limit)
    _queue_warnings(db_async, 1)
    await db_async.commit()
    topic = notification_service.EMAIL_DELIVER
    moment = utc_now()

    for _ in range(6):
        assert await outbox.drain(db_async, now=moment, only_topics=[topic]) == 0
        pending = await _outbox_row(db_async, topic)
        assert (pending.status, pending.attempts) == (OutboxStatus.PENDING.value, 0)
        assert pending.next_attempt_at > moment
        moment = pending.next_attempt_at

    assert len(calls) == 6
    monkeypatch.setattr(email_module, "send_email", lambda **_kwargs: None)
    assert await outbox.drain(db_async, now=moment, only_topics=[topic]) == 1
    assert (await _outbox_row(db_async, topic)).attempts == 1


@pytest.mark.usefixtures("configured")
async def test_a_rate_limit_spends_attempts_of_other_mail(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls = _fail_sends(monkeypatch, _rate_limit)
    email_id, topic = await _queued_deliver(db_async, monkeypatch, _address())
    moment = utc_now()

    for _ in range(outbox.MAX_ATTEMPTS):
        await outbox.drain(db_async, now=moment, only_topics=[topic])
        moment = (await _outbox_row(db_async, topic)).next_attempt_at

    assert len(calls) == outbox.MAX_ATTEMPTS
    assert (await _outbox_row(db_async, topic)).status == OutboxStatus.DEAD.value
    assert (await _email(db_async, email_id)).status == OutboundEmailStatus.FAILED.value


@pytest.mark.usefixtures("configured")
async def test_a_warning_throttled_for_an_hour_spends_attempts(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    _fail_sends(monkeypatch, _rate_limit)
    _queue_warnings(db_async, 1)
    await db_async.commit()
    topic = notification_service.EMAIL_DELIVER
    moment = (await _outbox_row(db_async, topic)).created_at + timedelta(minutes=61)

    await outbox.drain(db_async, now=moment, only_topics=[topic])

    assert (await _outbox_row(db_async, topic)).attempts == 1


@pytest.mark.usefixtures("configured")
async def test_a_used_up_quota_spends_attempts(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    _fail_sends(monkeypatch, _quota)
    _queue_warnings(db_async, 1)
    await db_async.commit()
    topic = notification_service.EMAIL_DELIVER
    moment = utc_now() + timedelta(seconds=1)

    await outbox.drain(db_async, now=moment, only_topics=[topic])

    assert (await _outbox_row(db_async, topic)).attempts == 1


@pytest.mark.usefixtures("configured")
async def test_a_timeout_is_retried_as_before(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    address = _address()
    calls = _fail_sends(monkeypatch, _timeout)
    email_id, topic = await _queued_deliver(db_async, monkeypatch, address)
    moment = utc_now() + timedelta(seconds=1)

    await outbox.drain(db_async, now=moment, only_topics=[topic])
    pending = await _outbox_row(db_async, topic)
    assert (pending.status, pending.attempts) == (OutboxStatus.PENDING.value, 1)
    assert pending.next_attempt_at == moment + timedelta(seconds=60)
    assert (await _email(db_async, email_id)).status == "pending"

    await outbox.drain(
        db_async, now=moment + timedelta(seconds=61), only_topics=[topic]
    )
    assert calls == [address, address]
    assert (await _outbox_row(db_async, topic)).attempts == 2


@pytest.mark.usefixtures("configured")
async def test_a_bad_api_key_is_retried_and_logged_as_an_error(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    address = _address()
    calls = _fail_sends(monkeypatch, _bad_key)
    email_id, topic = await _queued_deliver(db_async, monkeypatch, address)
    moment = utc_now() + timedelta(seconds=1)

    with caplog.at_level(logging.INFO):
        await outbox.drain(db_async, now=moment, only_topics=[topic])

    assert any(
        r.levelno == logging.ERROR and r.name == "src.outbox" for r in caplog.records
    )
    pending = await _outbox_row(db_async, topic)
    assert (pending.status, pending.attempts, pending.last_error) == (
        OutboxStatus.PENDING.value,
        1,
        "InvalidApiKeyError",
    )
    assert (await _email(db_async, email_id)).status == "pending"
    await outbox.drain(
        db_async, now=moment + timedelta(seconds=61), only_topics=[topic]
    )
    assert calls == [address, address]


def _unlisted(address: str) -> Exception:
    return _resend(404, "not_found", f"No mailbox for {address}: provider text")


@pytest.mark.usefixtures("configured")
async def test_a_retried_mail_failure_is_logged_without_the_provider_text(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """An unlisted 4xx is retried and logged as an error by the outbox drain. The
    provider's message quotes the address, so neither it nor a traceback is
    logged: only the class."""
    address = _address()
    _fail_sends(monkeypatch, _unlisted)
    _email_id, topic = await _queued_deliver(db_async, monkeypatch, address)

    with caplog.at_level(logging.INFO):
        await outbox.drain(db_async, only_topics=[topic])

    [error] = [r for r in caplog.records if r.levelno >= logging.ERROR]
    assert error.name == "src.outbox"
    assert not error.exc_info
    assert error.__dict__["error_type"] == "ResendError"
    assert error.__dict__["topic"] == topic
    for record in caplog.records:
        assert address not in str(record.__dict__)
        assert "provider text" not in str(record.__dict__)
    assert address not in caplog.text
    assert "provider text" not in caplog.text
    assert (await _outbox_row(db_async, topic)).status == OutboxStatus.PENDING.value


async def test_another_handler_failure_keeps_its_traceback(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    topic = f"test.{uuid.uuid4().hex[:12]}"

    async def broken(_session: AsyncSession, _message: outbox.OutboxMessage) -> None:
        raise RuntimeError("a bug in a handler")

    monkeypatch.setitem(outbox._HANDLERS, topic, broken)
    await outbox.enqueue(db_async, topic=topic, dedupe_key="k", payload={})
    await db_async.commit()

    with caplog.at_level(logging.INFO, logger="src.outbox"):
        await outbox.drain(db_async, only_topics=[topic])

    [error] = [r for r in caplog.records if r.levelno >= logging.ERROR]
    assert error.exc_info
    assert isinstance(error.exc_info[1], RuntimeError)
    assert "a bug in a handler" in caplog.text


@pytest.mark.parametrize(
    ("error", "expected"),
    [
        (_resend(422, "validation_error"), True),
        (smtplib.SMTPRecipientsRefused({"reader@example.com": (550, b"no")}), True),
        (RuntimeError("bug"), False),
        (TimeoutError("timed out"), False),
    ],
)
def test_which_errors_may_quote_the_address(error: Exception, expected: bool) -> None:
    assert email_module.is_mail_provider_error(error) is expected


def test_a_wrapped_provider_error_may_quote_the_address_too() -> None:
    try:
        try:
            raise _resend(422, "validation_error")
        except resend_errors.ResendError as inner:
            raise RuntimeError("wrapped") from inner
    except RuntimeError as outer:
        quotes_address = email_module.is_mail_provider_error(outer)
        assert quotes_address is True


class _Reply:
    def __init__(self, status: int, body: dict[str, Any]) -> None:
        self.status_code = status
        self.content = json.dumps(body).encode()
        self.headers = {"content-type": "application/json"}

    def iter_content(self, **_options: Any) -> Iterator[bytes]:
        yield self.content

    def close(self) -> None:
        pass


@pytest.mark.usefixtures("configured")
async def test_an_already_sent_409_still_counts_as_sent(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Resend answers 409 ``invalid_idempotent_request`` when the key was used by an
    accepted send: the real sender treats it as sent, so it is never classified."""
    requests_made: list[dict[str, Any]] = []

    def request(**kwargs: Any) -> _Reply:
        requests_made.append(kwargs)
        return _Reply(
            409, {"name": "invalid_idempotent_request", "message": "Same key, new body"}
        )

    monkeypatch.setattr(resend.Emails, "send", _real_resend_send)
    monkeypatch.setattr(http_client_requests.requests, "request", request)
    monkeypatch.setattr(email_module, "send_email", _real_send_email)
    address = _address()
    email_id, topic = await _queued_deliver(db_async, monkeypatch, address)

    assert await outbox.drain(db_async, only_topics=[topic]) == 1

    assert len(requests_made) == 1
    mail = await _email(db_async, email_id)
    assert (mail.status, mail.last_error) == (OutboundEmailStatus.SENT.value, None)
    assert (await _outbox_row(db_async, topic)).status == OutboxStatus.DONE.value


# ── Provider health: a refusal is not a provider failure ──────────────────────


class _FakeHttp:
    """Stands in for ``requests.request`` under the real SDK and real sender."""

    def __init__(self) -> None:
        self.calls = 0
        self.replies: list[_Reply] = []

    def request(self, **_kwargs: Any) -> _Reply:
        self.calls += 1
        return self.replies.pop(0) if self.replies else _Reply(200, {"id": "re_1"})

    def reply(self, status: int, name: str, message: str = "refused") -> None:
        self.replies.append(_Reply(status, {"name": name, "message": message}))


@pytest.fixture
def resend_http(monkeypatch: pytest.MonkeyPatch) -> _FakeHttp:
    fake = _FakeHttp()
    provider_health.reset()
    monkeypatch.setattr(email_settings, "RESEND_API_KEY", "re_test")
    monkeypatch.setattr(email_settings, "EMAILS_FROM_EMAIL", "noreply@example.com")
    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", None)
    monkeypatch.setattr(resend.Emails, "send", _real_resend_send)
    monkeypatch.setattr(http_client_requests.requests, "request", fake.request)
    monkeypatch.setattr(email_module, "send_email", _real_send_email)
    return fake


def _streak() -> int:
    streak = provider_health._streaks.get(("resend", "send"))
    return streak.count if streak else 0


async def test_a_real_refusal_is_one_warning_and_not_a_provider_failure(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    resend_http: _FakeHttp,
) -> None:
    """Through the real sender and SDK: Resend answering "this address is invalid"
    is the provider working. It must not log the provider-failure warning or count
    towards the "provider failing repeatedly" error."""
    addresses = [_address() for _ in range(provider_health.ALERT_STREAK)]
    topics = []
    for address in addresses:
        resend_http.reply(422, "validation_error", f"Invalid `to` field: {address}")
        topics.append((await _queued_deliver(db_async, monkeypatch, address))[1])

    with caplog.at_level(logging.INFO):
        for topic in topics:
            await outbox.drain(db_async, only_topics=[topic])

    assert resend_http.calls == len(addresses)
    loud = _loud(caplog)
    assert [r.__dict__.get("area") for r in loud] == ["email.refused"] * len(addresses)
    assert all(r.levelno == logging.WARNING for r in loud)
    assert [r for r in caplog.records if r.name == "src.provider_health"] == []
    assert _streak() == 0
    for address in addresses:
        assert address not in caplog.text


@pytest.mark.parametrize(
    ("status", "name"),
    [(500, "application_error"), (403, "invalid_api_key"), (404, "not_found")],
)
def test_retryable_and_configuration_failures_still_trip_the_provider_error(
    resend_http: _FakeHttp, caplog: pytest.LogCaptureFixture, status: int, name: str
) -> None:
    with caplog.at_level(logging.INFO, logger="src.provider_health"):
        for _ in range(provider_health.ALERT_STREAK):
            resend_http.reply(status, name)
            with pytest.raises(resend_errors.ResendError):
                _real_send_email(
                    email_to="reader@example.com", subject="Hi", html_content="x"
                )
    assert _streak() == provider_health.ALERT_STREAK
    messages = [r.getMessage() for r in caplog.records]
    assert messages.count(provider_health.FAILED) == provider_health.ALERT_STREAK
    assert messages.count(provider_health.REPEATED) == 1


def test_a_refusal_ends_a_failure_streak_like_a_success(
    resend_http: _FakeHttp, caplog: pytest.LogCaptureFixture
) -> None:
    """The provider answered, and correctly: it is up."""

    def send() -> None:
        with pytest.raises(resend_errors.ResendError):
            _real_send_email(
                email_to="reader@example.com", subject="Hi", html_content="x"
            )

    with caplog.at_level(logging.INFO, logger="src.provider_health"):
        for _ in range(provider_health.ALERT_STREAK - 1):
            resend_http.reply(500, "application_error")
            send()
        resend_http.reply(422, "validation_error")
        send()
        assert _streak() == 0
        resend_http.reply(500, "application_error")
        send()
    assert _streak() == 1
    assert provider_health.REPEATED not in [r.getMessage() for r in caplog.records]


# ── The legacy drains ─────────────────────────────────────────────────────────


async def _legacy_row(db: AsyncSession, address: str) -> OutboundEmail:
    """An ``outbound_email`` row queued before the outbox move (no outbox row)."""
    row = OutboundEmail(
        id=uuid.uuid4(),
        to_email=address,
        subject="Queued before the move",
        html="<p>legacy</p>",
        transactional=True,
    )
    db.add(row)
    await db.commit()
    return row


def _only(address: str, failure: Failure, calls: list[str]) -> Callable[..., None]:
    """A sender that fails for ``address`` and ignores other tests' mail."""

    def send(**kwargs: Any) -> None:
        if kwargs["email_to"] != address:
            return
        calls.append(address)
        raise failure(address)

    return send


@pytest.mark.usefixtures("configured")
async def test_the_legacy_drain_fails_a_refused_email_once(
    db_async: AsyncSession,
    caplog: pytest.LogCaptureFixture,
    counted: list[tuple[str, str]],
) -> None:
    address = _address()
    row = await _legacy_row(db_async, address)
    calls: list[str] = []
    send = _only(address, _validation, calls)

    with caplog.at_level(logging.INFO, logger="src.notifications.dispatch"):
        for _ in range(2):
            await dispatch.process_outbound_emails(
                session=db_async, limit=10_000, sender=send
            )

    assert calls == [address]
    assert counted == [("outbound_email.legacy", "ValidationError")]
    mail = await _email(db_async, row.id)
    assert mail.status == OutboundEmailStatus.FAILED.value
    assert mail.last_error == "Delivery failed: ValidationError"
    assert (mail.next_retry_at, mail.props, mail.html) == (None, {}, None)
    [record] = _loud(caplog)
    assert record.levelno == logging.WARNING
    assert record.__dict__["error_type"] == "ValidationError"
    assert address not in caplog.text


@pytest.mark.usefixtures("configured")
async def test_the_legacy_drain_still_retries_a_timeout(
    db_async: AsyncSession,
) -> None:
    address = _address()
    row = await _legacy_row(db_async, address)
    calls: list[str] = []
    send = _only(address, _timeout, calls)

    await dispatch.process_outbound_emails(session=db_async, limit=10_000, sender=send)
    mail = await _email(db_async, row.id)
    assert mail.status == OutboundEmailStatus.FAILED.value
    assert mail.next_retry_at is not None
    assert mail.html == "<p>legacy</p>"
    mail.next_retry_at = utc_now() - timedelta(seconds=1)
    await db_async.commit()
    await dispatch.process_outbound_emails(session=db_async, limit=10_000, sender=send)
    assert calls == [address, address]


@pytest.fixture
def notification_email_on(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(email_settings, "EMAILS_FROM_EMAIL", "noreply@barrels.gd")
    monkeypatch.setattr(email_settings, "SMTP_HOST", "mailpit")
    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", None)
    monkeypatch.setattr(
        notification_settings, "NOTIFICATIONS_EMAIL_ALLOWED_DOMAINS", ""
    )


async def _notification_delivery(db: AsyncSession) -> tuple[str, NotificationDelivery]:
    user = await make_user(db)
    await notification_service.notify(
        db,
        event_key="workflow.approved",
        organisation_id="gaa",
        recipients=(user.id,),
        context={"request_type": "Leave request", "summary": "12 Oct"},
        link_path="/hr/leave",
    )
    await db.commit()
    delivery = await db.scalar(
        select(NotificationDelivery)
        .join(Notification, Notification.id == NotificationDelivery.notification_id)
        .where(Notification.recipient_user_id == user.id)
    )
    assert delivery is not None
    return user.email, delivery


@pytest.mark.usefixtures("notification_email_on")
async def test_a_refused_notification_email_fails_once(
    db_async: AsyncSession,
    caplog: pytest.LogCaptureFixture,
    counted: list[tuple[str, str]],
) -> None:
    address, delivery = await _notification_delivery(db_async)
    calls: list[str] = []
    send = _only(address, _validation, calls)

    with caplog.at_level(logging.INFO, logger="src.notifications.dispatch"):
        for _ in range(2):
            await dispatch.process_due_deliveries(
                session=db_async, limit=10_000, sender=send
            )

    assert calls == [address]
    assert counted == [("notification_delivery", "ValidationError")]
    await db_async.refresh(delivery)
    assert delivery.status == DeliveryStatus.FAILED.value
    assert delivery.last_error == "Delivery failed: ValidationError"
    assert delivery.next_retry_at is None
    [record] = _loud(caplog)
    assert record.levelno == logging.WARNING
    assert record.__dict__["error_type"] == "ValidationError"
    assert address not in caplog.text


@pytest.mark.usefixtures("notification_email_on")
async def test_a_notification_email_that_timed_out_is_still_retried(
    db_async: AsyncSession,
) -> None:
    address, delivery = await _notification_delivery(db_async)
    calls: list[str] = []
    send = _only(address, _timeout, calls)

    await dispatch.process_due_deliveries(session=db_async, limit=10_000, sender=send)
    await db_async.refresh(delivery)
    assert delivery.status == DeliveryStatus.FAILED.value
    assert delivery.next_retry_at is not None
    delivery.next_retry_at = utc_now() - timedelta(seconds=1)
    await db_async.commit()
    await dispatch.process_due_deliveries(session=db_async, limit=10_000, sender=send)
    assert calls == [address, address]


@pytest.mark.usefixtures("configured")
async def test_the_legacy_drain_logs_a_configuration_fault_as_an_error(
    db_async: AsyncSession, caplog: pytest.LogCaptureFixture
) -> None:
    address = _address()
    row = await _legacy_row(db_async, address)
    calls: list[str] = []
    send = _only(address, _bad_key, calls)

    with caplog.at_level(logging.INFO, logger="src.notifications.dispatch"):
        await dispatch.process_outbound_emails(
            session=db_async, limit=10_000, sender=send
        )

    [record] = _loud(caplog)
    assert record.levelno == logging.ERROR
    assert record.__dict__["error_type"] == "InvalidApiKeyError"
    assert address not in caplog.text
    mail = await _email(db_async, row.id)
    assert mail.status == OutboundEmailStatus.FAILED.value
    assert mail.next_retry_at is not None


# ── Refusals in bulk ──────────────────────────────────────────────────────────


@pytest.mark.usefixtures("configured", "counted")
async def test_refusals_of_many_different_emails_raise_one_error(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """One bad address is a warning. Several different mails refused close together
    is a fault of ours (a template, the sender, an imported list): one error."""
    _fail_sends(monkeypatch, _validation)
    burst = operational_metrics.EMAIL_REFUSED_BURST
    addresses = [_address() for _ in range(burst + 2)]
    topics = [
        (await _queued_deliver(db_async, monkeypatch, address))[1]
        for address in addresses
    ]

    with caplog.at_level(logging.INFO):
        for topic in topics[: burst - 1]:
            await outbox.drain(db_async, only_topics=[topic])
        assert [r for r in caplog.records if r.levelno >= logging.ERROR] == []
        for topic in topics[burst - 1 :]:
            await outbox.drain(db_async, only_topics=[topic])

    [error] = [r for r in caplog.records if r.levelno >= logging.ERROR]
    assert error.name == "src.operational_metrics"
    assert error.msg == operational_metrics.EMAIL_REFUSED_BULK_MESSAGE
    assert error.args == (burst, int(operational_metrics.EMAIL_REFUSED_WINDOW_SECONDS))
    assert error.__dict__["area"] == "email.refused_bulk"
    for address in addresses:
        assert address not in caplog.text
    assert len([r for r in caplog.records if r.levelno == logging.WARNING]) == burst + 2


# ── Mail sent straight from a request ─────────────────────────────────────────


_ALERT_USER = uuid.uuid4()


async def _alert(monkeypatch: pytest.MonkeyPatch, failure: Failure) -> None:
    address = "private.person@example.com"

    def failing(**_kwargs: Any) -> None:
        raise failure(address)

    monkeypatch.setattr(devices, "send_email", failing)

    async def build() -> email_module.EmailData:
        return email_module.EmailData(html_content="<p>x</p>", subject="New sign-in")

    await devices._deliver_alert(
        build, email_to=address, what="New sign-in alert", user_id=_ALERT_USER
    )


async def test_a_refused_alert_email_is_a_warning_without_the_address(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.INFO, logger="src.auth.devices"):
        await _alert(monkeypatch, _validation)
    [record] = _loud(caplog)
    assert record.levelno == logging.WARNING
    assert record.__dict__["error_type"] == "ValidationError"
    assert record.__dict__["user_id"] == str(_ALERT_USER)
    assert "private.person" not in caplog.text


async def test_an_alert_email_with_a_bad_key_is_still_an_error(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.INFO, logger="src.auth.devices"):
        await _alert(monkeypatch, _bad_key)
    [record] = _loud(caplog)
    assert record.levelno == logging.ERROR


@pytest.mark.parametrize(
    ("status", "name"),
    [
        (404, "not_found"),
        (403, "invalid_api_key"),
        (500, "HttpClientError"),
        (429, "rate_limit_exceeded"),
    ],
)
async def test_an_alert_provider_error_is_logged_by_class_only(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    status: int,
    name: str,
) -> None:
    """Not refused for good, so still an error, but a provider's message can quote
    the address: no traceback and no message text reach any record."""

    def quoting(address: str) -> Exception:
        return _resend(status, name, f"{address}: provider text")

    with caplog.at_level(logging.INFO, logger="src.auth.devices"):
        await _alert(monkeypatch, quoting)
    [record] = _loud(caplog)
    assert record.levelno == logging.ERROR
    assert not record.exc_info
    assert record.__dict__["error_type"].endswith("Error")
    assert record.__dict__["user_id"] == str(_ALERT_USER)
    for line in (str(record.__dict__), record.getMessage(), caplog.text):
        assert "private.person" not in line
        assert "provider text" not in line


async def test_an_alert_that_fails_for_another_reason_keeps_its_traceback(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    def bug(_address: str) -> Exception:
        return RuntimeError("a bug in our code")

    with caplog.at_level(logging.INFO, logger="src.auth.devices"):
        await _alert(monkeypatch, bug)
    [record] = _loud(caplog)
    assert record.levelno == logging.ERROR
    assert record.exc_info
    assert isinstance(record.exc_info[1], RuntimeError)
    assert record.__dict__["user_id"] == str(_ALERT_USER)
