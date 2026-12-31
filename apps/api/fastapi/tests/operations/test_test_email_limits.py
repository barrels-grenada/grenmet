"""Limits and failures of ``POST /utils/test-email/`` (#3424).

The route can mail any address, so one mailbox takes at most five test emails an hour,
whoever sends them. A failed send names the account that asked, never the address.
"""

import logging
from unittest.mock import MagicMock

import httpx
import pytest
from fakeredis import FakeAsyncRedis
from resend.exceptions import ResendError
from sqlalchemy.ext.asyncio import AsyncSession

from src import email as email_module
from src.auth.lockout import LoginLockout
from src.operations import router as operations_router
from tests.auth.test_sign_in_setup import encryption_keys as encryption_keys
from tests.auth.test_sign_in_setup import mfa_headers
from tests.factories import make_role_with_permission, make_user

URL = "/api/v1/utils/test-email/"
LOGGER = "src.operations.router"
REFUSED = "secret-mailbox@example.com is not accepted"

pytestmark = pytest.mark.usefixtures("encryption_keys", "production_delivery")


# Both read at import, before the fixtures replace them.
REAL_SEND_EMAIL = email_module.send_email
REAL_CAP = operations_router.TEST_EMAIL_MAILBOX_LIMIT


@pytest.fixture(autouse=True)
def mailbox_cap(monkeypatch: pytest.MonkeyPatch, no_mailbox_cap: None) -> None:
    """The real numbers on a private store, so tests never share counters."""
    _ = no_mailbox_cap  # runs first, so this one wins
    real = REAL_CAP
    monkeypatch.setattr(
        operations_router,
        "TEST_EMAIL_MAILBOX_LIMIT",
        LoginLockout(
            redis_url=None,
            max_attempts=real._max,
            lockout_seconds=real._lock_ttl,
            window_seconds=real._window,
            client=FakeAsyncRedis(decode_responses=True),
            prefix=real._prefix,
        ),
    )


@pytest.fixture(autouse=True)
def sent(monkeypatch: pytest.MonkeyPatch) -> MagicMock:
    mail = MagicMock(return_value=None)
    monkeypatch.setattr(operations_router, "send_email", mail)
    return mail


async def _holder(db: AsyncSession) -> tuple[str, dict[str, str]]:
    user = await make_user(db)
    role, _ = await make_role_with_permission(db, "operations.test_email.send")
    user.roles = [role]
    await db.commit()
    return str(user.id), await mfa_headers(db, user)


async def _send(
    client: httpx.AsyncClient, headers: dict[str, str], address: str
) -> httpx.Response:
    return await client.post(URL, params={"email_to": address}, headers=headers)


def test_the_real_cap_is_the_password_recovery_one() -> None:
    from src.auth.lockout import password_recovery_send_limit as recovery

    cap = REAL_CAP
    assert (cap._max, cap._window) == (recovery._max, recovery._window) == (5, 3600)
    assert cap._prefix != recovery._prefix


async def test_the_sixth_mail_to_one_mailbox_is_refused_whoever_sends_it(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
    sent: MagicMock,
) -> None:
    _, holder = await _holder(db_async)
    senders = [holder, superuser_token_headers_async] * 3
    replies = [await _send(async_client, h, "one@example.com") for h in senders]
    assert [r.status_code for r in replies] == [201] * 5 + [429]
    assert replies[5].json()["detail"] == operations_router.ERROR_MAILBOX_CAPPED
    assert "one@example.com" not in replies[5].text
    assert sent.call_count == 5
    # Another mailbox is not affected.
    other = await _send(async_client, holder, "two@example.com")
    assert other.status_code == 201


async def test_the_cap_counts_one_mailbox_whatever_its_spelling(
    async_client: httpx.AsyncClient, db_async: AsyncSession, sent: MagicMock
) -> None:
    _, headers = await _holder(db_async)
    for n in range(5):
        spelled = await _send(async_client, headers, f"Some.One+{n}@gmail.com")
        assert spelled.status_code == 201, spelled.text
    capped = await _send(async_client, headers, "someone@googlemail.com")
    assert capped.status_code == 429
    # Mail still goes to the address as typed.
    assert sent.call_args.kwargs["email_to"].startswith("Some.One+4@")


@pytest.mark.usefixtures("db_async")
async def test_a_refused_caller_does_not_use_up_the_cap(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
    normal_user_token_headers_async: dict[str, str],
) -> None:
    for _ in range(6):
        refused = await _send(
            async_client, normal_user_token_headers_async, "one@example.com"
        )
        assert refused.status_code == 403
    allowed = await _send(
        async_client, superuser_token_headers_async, "one@example.com"
    )
    assert allowed.status_code == 201


async def test_a_failed_send_names_the_sender_and_never_the_address(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    sent: MagicMock,
    caplog: pytest.LogCaptureFixture,
) -> None:
    sender, headers = await _holder(db_async)
    sent.side_effect = RuntimeError(REFUSED)
    with caplog.at_level(logging.INFO):
        response = await _send(async_client, headers, "secret-mailbox@example.com")
    assert response.status_code == 502
    assert response.json()["detail"] == operations_router.ERROR_TEST_EMAIL_FAILED
    [record] = [r for r in caplog.records if r.name == LOGGER]
    assert record.levelno == logging.ERROR
    assert record.__dict__["actor_id"] == sender
    assert record.__dict__["error_type"] == "RuntimeError"
    assert record.exc_info is None
    # No log line at all, whatever logger wrote it.
    assert "secret-mailbox" not in repr([r.__dict__ for r in caplog.records])


async def test_the_real_mail_code_never_logs_the_address_of_a_refused_mail(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    sent: MagicMock,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """The provider quotes the address in its refusal; neither layer may log it."""
    _, headers = await _holder(db_async)

    def refuse(*_: object) -> None:
        raise ResendError(
            code=422,
            error_type="validation_error",
            message=REFUSED,
            suggested_action="",
        )

    settings = email_module.email_settings
    monkeypatch.setattr(settings, "RESEND_API_KEY", "re_test")
    monkeypatch.setattr(settings, "EMAILS_FROM_EMAIL", "noreply@example.com")
    monkeypatch.setattr(email_module, "_resend_send", refuse)
    sent.side_effect = REAL_SEND_EMAIL
    with caplog.at_level(logging.INFO):
        response = await _send(async_client, headers, "secret-mailbox@example.com")
    assert response.status_code == 502, response.text
    [record] = [r for r in caplog.records if r.name == LOGGER]
    assert record.__dict__["error_type"] == "ResendError"
    assert "secret-mailbox" not in repr([r.__dict__ for r in caplog.records])


async def test_a_failed_send_uses_the_cap_and_is_reported_once(
    async_client: httpx.AsyncClient, db_async: AsyncSession, sent: MagicMock
) -> None:
    _, headers = await _holder(db_async)
    sent.side_effect = RuntimeError(REFUSED)
    replies = [await _send(async_client, headers, "one@example.com") for _ in range(5)]
    assert {r.status_code for r in replies} == {502}
    # The same count as password recovery: an attempt, not a delivery.
    sent.side_effect = None
    capped = await _send(async_client, headers, "one@example.com")
    assert capped.status_code == 429
    # The log line is the report; the 502 is not a second one.
    assert operations_router.SendFailedError.report_to_sentry is False


async def test_without_redis_the_cap_lets_mail_through(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        operations_router,
        "TEST_EMAIL_MAILBOX_LIMIT",
        LoginLockout(
            redis_url=None, max_attempts=1, lockout_seconds=60, window_seconds=60
        ),
    )
    _, headers = await _holder(db_async)
    for _ in range(2):
        reply = await _send(async_client, headers, "one@example.com")
        assert reply.status_code == 201, reply.text
