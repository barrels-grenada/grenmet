"""Delivery at the provider boundary and through both email outbox topics."""

import sys
import uuid
from collections.abc import Awaitable, Callable
from typing import Any

import pytest
import resend
from fakeredis import FakeAsyncRedis
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.requests import Request

from src import email, outbox, recipients
from src.auth import (
    account_notices,
    app_service,
    devices,
    email_change,
    modern_service,
    totp_enrolment,
)
from src.auth import service as auth_service
from src.auth.lockout import LoginLockout, normalised_address
from src.auth.modern_models import AuthChallenge
from src.auth.modern_schemas import EmailRequest
from src.auth.routers import login, users
from src.auth.schemas import UserUpdate
from src.database import async_session_factory
from src.email_config import email_settings
from src.notifications import dispatch, outbox_handlers, service
from src.notifications.models import (
    Notification,
    NotificationDelivery,
    OutboundEmail,
)
from src.outbox import Outbox
from src.utils.datetime import utc_now
from tests.factories import make_user
from tests.utils.queued_mail import queued_kind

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


@pytest.fixture
def every_module_sends(
    monkeypatch: pytest.MonkeyPatch, provider: list[str], stub_email_sender: object
) -> list[str]:
    """The provider, for modules that hold the shared stub under their own name."""
    for module in tuple(sys.modules.values()):
        if (
            getattr(module, "__name__", "").startswith("src.")
            and getattr(module, "send_email", None) is stub_email_sender
        ):
            monkeypatch.setattr(module, "send_email", _send)
    return provider


async def _device_card() -> email.EmailData:
    return email.EmailData(html_content="<p>New device</p>", subject="New device")


# Everything a person waits for, by what they did. None of these may ever be held.
ASKED_FOR: dict[str, Callable[[str], Awaitable[None]]] = {
    "sign-in code": lambda to: app_service._deliver_code_email(
        email=to, app_label="Portal", code="123456"
    ),
    "address confirmation": lambda to: modern_service._deliver_setup_email(
        email=to, url="https://auth.example.test/verify-email"
    ),
    "password reset": lambda to: login._deliver_reset_email(
        email_to=to, email=to, token="token"
    ),
    "two-step code": lambda to: totp_enrolment._send_enrolment_code(
        email=to, code="123456"
    ),
    "sign-in on a new device": lambda to: devices._deliver_alert(
        _device_card, email_to=to, what="new device"
    ),
    "newsletter confirmation": lambda to: app_service._deliver_newsletter_email(
        email=to, link="https://example.test/confirm"
    ),
}


@pytest.mark.parametrize("message", ASKED_FOR)
async def test_what_a_person_asked_for_leaves_a_test_environment(
    every_module_sends: list[str], message: str
) -> None:
    await ASKED_FOR[message]("person@example.test")
    assert every_module_sends == ["person@example.test"]


@pytest.mark.parametrize("listed", [False, True])
async def test_an_account_made_by_an_administrator_writes_to_the_list_only(
    monkeypatch: pytest.MonkeyPatch, every_module_sends: list[str], listed: bool
) -> None:
    address = "new@example.test"
    monkeypatch.setattr(
        email_settings, "NON_PRODUCTION_RECIPIENTS", address if listed else ""
    )
    await users._deliver_welcome_email(email_to=address)
    assert every_module_sends == ([address] if listed else [])


@pytest.mark.parametrize("listed", [False, True])
async def test_a_link_that_an_administrator_sends_again_goes_to_the_list_only(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    every_module_sends: list[str],
    listed: bool,
) -> None:
    """The receiver did not ask. A held mail ends no link that they have already, and
    takes none of the few that they may ask for themselves."""
    one_link = LoginLockout(
        redis_url=None,
        max_attempts=1,
        lockout_seconds=60,
        window_seconds=60,
        client=FakeAsyncRedis(decode_responses=True),
        prefix="t-3041-send",
    )
    monkeypatch.setattr(modern_service, "password_setup_send_limit", one_link)
    person = await make_user(db_async)
    older = await modern_service.issue(
        db_async, "email", user_id=person.id, data={"email": person.email}
    )
    await db_async.commit()
    monkeypatch.setattr(
        email_settings, "NON_PRODUCTION_RECIPIENTS", person.email if listed else ""
    )
    async with async_session_factory() as session:
        send = modern_service.email_request(
            Request({"type": "http", "headers": [], "client": ("203.0.113.9", 1)}),
            session,
            EmailRequest(email=person.email),
            await_delivery=True,
        )
        if listed:
            await send
        else:
            with pytest.raises(modern_service.VerificationHeldError):
                await send
    links = list(
        await db_async.scalars(
            select(AuthChallenge.token_hash).where(
                AuthChallenge.user_id == person.id, AuthChallenge.purpose == "email"
            )
        )
    )
    assert len(links) == 1
    assert (links == [modern_service.digest(older)]) is not listed
    assert every_module_sends == ([person.email] if listed else [])
    assert await one_link.allow(normalised_address(person.email)) is not listed


async def test_a_change_by_the_holder_is_told_and_one_by_an_administrator_is_held(
    db_async: AsyncSession,
) -> None:
    holder = await make_user(db_async)
    old = f"old-{uuid.uuid4().hex}@example.test"
    account_notices.notify(
        db_async,
        email=holder.email,
        change=account_notices.Change.TWO_STEP_ON,
        kind="requested",
    )
    email_change.notify_old_address(db_async, old_email=old)
    await db_async.commit()
    await auth_service.update_user(
        session=db_async,
        db_user=holder,
        user_in=UserUpdate(password="Set-by-an-administrator-1"),
    )
    kinds = {
        (mail.to_email, mail.subject): await queued_kind(db_async, mail)
        for mail in await db_async.scalars(
            select(OutboundEmail).where(OutboundEmail.to_email.in_([holder.email, old]))
        )
    }
    subjects = account_notices.SUBJECTS
    assert kinds == {
        (holder.email, subjects[account_notices.Change.TWO_STEP_ON]): "requested",
        (old, email_change.NOTICE_SUBJECT): "requested",
        (holder.email, subjects[account_notices.Change.PASSWORD_CHANGED]): "broadcast",
    }


@pytest.mark.parametrize("by_administrator", [False, True])
async def test_a_deleted_account_is_told_when_its_holder_deleted_it(
    db_async: AsyncSession, by_administrator: bool
) -> None:
    holder = await make_user(db_async)
    actor = await make_user(db_async, superuser=True) if by_administrator else None
    await auth_service.delete_user(session=db_async, user=holder, actor=actor)
    payload = await db_async.scalar(
        select(Outbox.payload).where(
            Outbox.dedupe_key == f"account-deleted:{holder.id}"
        )
    )
    assert payload is not None
    assert payload["kind"] == ("broadcast" if by_administrator else "requested")


@pytest.mark.parametrize("listed", ["", "somebody.else@example.test"])
def test_production_ignores_the_list(
    monkeypatch: pytest.MonkeyPatch, provider: list[str], listed: str
) -> None:
    monkeypatch.setattr(recipients.settings, "ENVIRONMENT", "production")
    monkeypatch.setattr(email_settings, "NON_PRODUCTION_RECIPIENTS", listed)
    kinds: tuple[recipients.EmailKind | None, ...] = (None, "broadcast", "requested")
    for kind in kinds:
        _send(email_to="person@example.test", kind=kind)
    assert provider == ["person@example.test"] * 3
    for channel in ("push", "webhook", "social"):
        assert not recipients.held(channel)
    assert not recipients.uses_test_list()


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


def test_only_a_whole_address_matches(
    monkeypatch: pytest.MonkeyPatch, provider: list[str]
) -> None:
    """A domain in the list lets nobody in, also not an address that is only a domain."""
    monkeypatch.setattr(
        email_settings,
        "NON_PRODUCTION_RECIPIENTS",
        " Inbox@example.test, TEAM.test , , *.invalid",
    )
    _send(email_to="inbox@example.test")
    for address in (
        " INBOX@example.test",
        "inbox@example.test.invalid",
        "Inbox <inbox@example.test>",
        "inbox@example.test, other@example.test",
        "other@example.test",
        "list@team.test",
        "list@sub.team.test",
        "list@otherteam.test",
        "list@team.test.invalid",
        "other@example.test, list@team.test",
        "other@example.test@team.test",
        "List <list@team.test>",
        "list @team.test",
        "l\u00edst@team.test",
        "@team.test",
        "list@",
        "team.test",
        " ",
    ):
        _send(email_to=address, kind="broadcast")
    assert provider == [" INBOX@example.test"]


async def test_untyped_mail_is_held_even_for_a_listed_address(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch, provider: list[str]
) -> None:
    monkeypatch.setattr(
        email_settings, "NON_PRODUCTION_RECIPIENTS", "inbox@example.test"
    )
    row = service.enqueue_email(
        session=db_async,
        to_email="inbox@example.test",
        subject="Untyped",
        transactional=True,
        html="content",
    )
    await db_async.commit()
    assert await outbox.drain(db_async, only_topics=[service.EMAIL_DELIVER]) == 0
    await db_async.refresh(row)
    assert (row.status, row.last_error) == ("skipped", HELD)
    assert provider == []


@pytest.mark.parametrize("environment", ["staging", "production"])
async def test_a_held_mail_waits_for_no_worker(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    provider: list[str],
    environment: str,
) -> None:
    """While a deploy goes on, the worker of the older release still runs, and it does
    not know the list. So it must find nothing that it could send."""
    monkeypatch.setattr(recipients.settings, "ENVIRONMENT", environment)
    address = f"unlisted-{uuid.uuid4().hex}@example.test"
    content: dict[str, Any] = {"template": "newsletter", "props": {"text": "content"}}
    key = uuid.uuid4().hex

    async def queue_all() -> list[bool]:
        return [
            await service.enqueue_email_once(
                session=db_async,
                to_email=address,
                subject="once",
                dedupe_key=key,
                **content,
            ),
            await outbox_handlers.enqueue_email(
                db_async,
                to_email=address,
                subject="outbox",
                dedupe_key=key,
                transactional=True,
                kind="broadcast",
                **content,
            ),
        ]

    assert await queue_all() == [True, True]
    assert await queue_all() == [False, False]
    service.enqueue_email(
        session=db_async,
        to_email=address,
        subject="plain",
        transactional=False,
        kind="broadcast",
        **content,
    )
    person = await make_user(db_async)
    await service.notify(
        db_async,
        event_key="notifications.notice",
        organisation_id="gaa",
        recipients=[person.id],
        context={"title": "Notice"},
    )
    await db_async.commit()

    waiting = await db_async.scalar(
        select(func.count(Outbox.id)).where(
            Outbox.status == "pending",
            Outbox.topic.in_([service.EMAIL_DELIVER, outbox_handlers.EMAIL_SEND]),
        )
    )
    mails = {
        mail.subject: (mail.status, mail.last_error, bool(mail.props))
        for mail in await db_async.scalars(
            select(OutboundEmail).where(OutboundEmail.to_email == address)
        )
    }
    delivery = await db_async.scalar(
        select(NotificationDelivery)
        .join(Notification, Notification.id == NotificationDelivery.notification_id)
        .where(Notification.recipient_user_id == person.id)
    )
    assert delivery is not None
    if environment == "production":
        assert waiting == 3
        assert mails == dict.fromkeys(["once", "plain"], ("pending", None, True))
        assert (delivery.status, delivery.last_error) == ("pending", None)
    else:
        assert waiting == 0
        held = ("skipped", HELD, False)
        assert mails == dict.fromkeys(["once", "outbox", "plain"], held)
        assert (delivery.status, delivery.last_error) == ("skipped", HELD)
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
    await dispatch._deliver_outbound(db_async, row, _send, max_attempts=5)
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
