"""Delivery at the provider boundary and through both email outbox topics."""

import uuid
from typing import Any

import pytest
import resend
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import email, outbox, recipients
from src.email_config import email_settings
from src.notifications import dispatch, outbox_handlers, service
from src.notifications.models import OutboundEmail
from src.utils.datetime import utc_now

pytestmark = pytest.mark.usefixtures("production_delivery")

_send = email.send_email  # before the shared provider stub
HELD = "Held: test environment"


@pytest.fixture
def provider(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    sent: list[str] = []

    def capture(params: dict[str, Any], *_args: object) -> dict[str, str]:
        sent.extend(params["to"])
        return {"id": "captured"}

    monkeypatch.setattr(recipients.settings, "ENVIRONMENT", "staging")
    monkeypatch.setattr(email_settings, "NON_PRODUCTION_RECIPIENTS", "")
    monkeypatch.setattr(email_settings, "EMAILS_FROM_EMAIL", "sender@example.test")
    monkeypatch.setattr(email_settings, "RESEND_API_KEY", "re_test")
    monkeypatch.setattr(email, "send_email", _send)
    monkeypatch.setattr(resend.Emails, "send", capture)
    return sent


@pytest.mark.parametrize("environment", ["local", "staging", "production"])
def test_provider_defaults_to_holding_unclassified_mail(
    monkeypatch: pytest.MonkeyPatch, provider: list[str], environment: str
) -> None:
    monkeypatch.setattr(recipients.settings, "ENVIRONMENT", environment)
    _send(email_to="unknown@example.test")
    _send(email_to="list@example.test", kind="broadcast")
    _send(email_to="code@example.test", kind="requested")
    if environment == "production":
        assert provider == [
            "unknown@example.test",
            "list@example.test",
            "code@example.test",
        ]
    else:
        assert provider == ["code@example.test"]


def test_local_mail_capture_still_receives_broadcasts(
    monkeypatch: pytest.MonkeyPatch, provider: list[str]
) -> None:
    monkeypatch.setattr(recipients.settings, "ENVIRONMENT", "local")
    monkeypatch.setattr(email_settings, "RESEND_API_KEY", None)
    monkeypatch.setattr(email_settings, "SMTP_HOST", "127.0.0.1")
    monkeypatch.setattr(email_settings, "SMTP_PORT", 1025)
    assert not recipients.held("broadcast", email="list@example.test")
    assert recipients.held("push")
    assert provider == []


def test_only_whole_addresses_and_domains_match(
    monkeypatch: pytest.MonkeyPatch, provider: list[str]
) -> None:
    monkeypatch.setattr(
        email_settings,
        "NON_PRODUCTION_RECIPIENTS",
        " Inbox@example.test, TEAM.test , , *.invalid",
    )
    _send(email_to="inbox@example.test")
    for address in (
        "inbox@example.test",
        "other@example.test",
        "list@team.test",
        "list@sub.team.test",
        "list@otherteam.test",
        "list@team.test.invalid",
        "other@example.test, list@team.test",
    ):
        _send(email_to=address, kind="broadcast")
    assert provider == ["inbox@example.test", "list@team.test"]


async def test_untyped_mail_is_held_even_for_a_listed_domain(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch, provider: list[str]
) -> None:
    monkeypatch.setattr(email_settings, "NON_PRODUCTION_RECIPIENTS", "example.test")
    row = service.enqueue_email(
        session=db_async,
        to_email="inbox@example.test",
        subject="Untyped",
        transactional=True,
        html="content",
    )
    await db_async.commit()
    assert await outbox.drain(db_async, only_topics=[service.EMAIL_DELIVER]) == 1
    await db_async.refresh(row)
    assert (row.status, row.last_error) == ("skipped", HELD)
    assert provider == []


async def test_legacy_retry_stops_on_a_hold(
    db_async: AsyncSession, provider: list[str]
) -> None:
    row = OutboundEmail(
        to_email="inbox@example.test",
        subject="Retry",
        transactional=True,
        html="content",
        status="failed",
        next_retry_at=utc_now(),
        attempts=1,
    )
    db_async.add(row)
    await db_async.flush()
    await dispatch._deliver_outbound(db_async, row, _send)
    assert (row.status, row.last_error) == ("skipped", HELD)
    assert row.sent_at is row.next_retry_at is row.html is None
    assert provider == []


@pytest.mark.parametrize("environment", ["staging", "production"])
async def test_requested_mail_and_broadcasts_share_the_outbox(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    provider: list[str],
    environment: str,
) -> None:
    monkeypatch.setattr(recipients.settings, "ENVIRONMENT", environment)
    topics = [service.EMAIL_DELIVER, outbox_handlers.EMAIL_SEND]
    for topic, subject, requested in (
        ("deliver", "newsletter", False),
        ("deliver", "confirmation", True),
        ("send", "reminder", False),
        ("send", "order", True),
    ):
        address = f"{subject}-{uuid.uuid4().hex}@example.test"
        if topic == "deliver":
            service.enqueue_email(
                session=db_async,
                to_email=address,
                subject=subject,
                html="content",
                transactional=False,
                kind="requested" if requested else "broadcast",
            )
        else:
            await outbox_handlers.enqueue_email(
                db_async,
                to_email=address,
                subject=subject,
                dedupe_key=uuid.uuid4().hex,
                html="content",
                transactional=True,
                kind="requested" if requested else "broadcast",
            )
        await db_async.commit()
        await outbox.drain(db_async, only_topics=topics)
        row = await db_async.scalar(
            select(OutboundEmail)
            .where(OutboundEmail.to_email == address)
            .execution_options(populate_existing=True)
        )
        assert row is not None
        if requested or environment == "production":
            assert row.status == "sent"
            assert provider.count(address) == 1
        else:
            assert address not in provider
            assert (row.status, row.last_error) == ("skipped", HELD)
            assert row.sent_at is row.next_retry_at is row.html is None
            assert row.props == {}
    assert await outbox.drain(db_async, only_topics=topics) == 0
