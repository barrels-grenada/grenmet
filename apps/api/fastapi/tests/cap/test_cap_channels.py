"""CAP dissemination channels: email fan-out and browser push worker jobs."""

import asyncio
import json
import threading
import uuid
from datetime import timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock
from urllib.parse import quote, urlsplit

import httpx
import pytest
from PIL import ImageDraw
from pydantic import SecretStr
from pywebpush import WebPushException
from resend import exceptions as resend_errors
from sqlalchemy import delete, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from src import email as email_module
from src import outbox, recipients, warning_sheets
from src.cap import delivery, events, mapping, notifications, public_queries
from src.cap import service as cap_service
from src.cap.models import (
    CapAlert,
    CapArea,
    CapCertainty,
    CapInfo,
    CapJobEvent,
    CapJobStatus,
    CapLifecycleState,
    CapMessageType,
    CapReference,
    CapScope,
    CapStatus,
    CapUrgency,
)
from src.cap.publish import content, email_channel, in_force, push_channel
from src.cap.publish.content import EVERY_AREA_CANCELLED, format_time
from src.cap.publish.dispatch import KIND_HANDLERS, process_due_jobs
from src.cap.schemas import CapAlertAction
from src.cap.tasks import NOT_CONFIGURED_CHANNELS, PUBLISH_JOB_KINDS
from src.email_config import email_settings
from src.hazard_library.cap_codes import CapSeverity
from src.notifications import dispatch as notification_dispatch
from src.notifications import service as notification_service
from src.notifications.dispatch import _render_outbound
from src.notifications.models import OutboundEmail, SuppressionReason
from src.push import service as push_service
from src.push.config import push_settings
from src.push.models import PushSubscription
from src.push.schemas import PushKeys, PushSubscribeRequest
from src.storage.service import storage_service
from src.subscriptions import list_hooks
from src.subscriptions import service as subscription_service
from src.subscriptions.models import ListSubscription, SubscriptionStatus
from src.utils.datetime import utc_now
from src.wxproducts.warning_pdf import warning_context
from tests.cap.parts import add_part, cancel_of_two, message, now_and_later, refer
from tests.cap.test_cap_lineage import (
    cancel_message_for,
    publish_new,
    publish_update_of,
)
from tests.cap.test_dispatch import _add_published_alert
from tests.factories import make_user
from tests.notifications.test_gms_cap_events import _gms_staff, _inbox

pytestmark = pytest.mark.usefixtures("production_delivery")

_LIST = "gms-alerts"


@pytest.fixture(autouse=True)
async def clean_lists(db_async: AsyncSession) -> None:
    await db_async.execute(
        delete(ListSubscription).where(ListSubscription.list_key == _LIST)
    )
    await db_async.execute(delete(PushSubscription))
    await db_async.commit()


async def _subscriber(
    db: AsyncSession, status: SubscriptionStatus = SubscriptionStatus.CONFIRMED
) -> ListSubscription:
    row = ListSubscription(
        list_key=_LIST,
        email=f"alerts-{uuid.uuid4().hex[:10]}@example.com",
        status=status.value,
        confirmed_at=utc_now(),
    )
    db.add(row)
    await db.commit()
    return row


async def _run(db: AsyncSession, alert: CapAlert, kind: str) -> CapJobEvent:
    await db.refresh(alert)
    job = CapJobEvent(alert_id=alert.id, kind=kind, payload={"alert_id": str(alert.id)})
    db.add(job)
    await db.commit()
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _r: httpx.Response(200))
    ) as client:
        await process_due_jobs(session=db, http_client=client)
    await db.refresh(job)
    return job


async def _mails(db: AsyncSession, identifier: str) -> list[OutboundEmail]:
    alert_id = await db.scalar(
        select(CapAlert.id).where(CapAlert.identifier == identifier)
    )
    return list(
        (
            await db.scalars(
                select(OutboundEmail).where(
                    OutboundEmail.dedupe_key.like(f"cap-mail:{alert_id}:%")
                )
            )
        ).all()
    )


def test_publish_enqueues_email_and_push_jobs() -> None:
    assert "publish.email" in PUBLISH_JOB_KINDS
    assert "publish.push" in PUBLISH_JOB_KINDS


def test_mqtt_and_wis2_are_not_in_the_always_queued_kinds() -> None:
    """No "skipped" rows for channels that are not configured: they are not queued.

    WIS2 has a handler, but it is queued only while its settings are set (see
    ``tests/cap/test_wis2_queue.py``).
    """
    for kind in ("publish.mqtt", "publish.wis2box"):
        assert kind not in PUBLISH_JOB_KINDS
    assert "publish.mqtt" not in KIND_HANDLERS
    assert "publish.wis2box" in KIND_HANDLERS


def test_unconfigured_channels_are_reported_as_not_configured() -> None:
    assert {item["kind"]: item["status"] for item in NOT_CONFIGURED_CHANNELS} == {
        "publish.wis2box": "not_configured",
        "publish.mqtt": "not_configured",
    }


@pytest.mark.parametrize("listed", [False, True])
async def test_held_warning_is_final_and_other_subscribers_still_get_mail(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    outbound_email_calls: list[dict[str, str]],
    listed: bool,
) -> None:
    monkeypatch.setattr(recipients.settings, "ENVIRONMENT", "staging")
    monkeypatch.setattr(email_settings, "EMAILS_FROM_EMAIL", "sender@example.test")
    monkeypatch.setattr(email_settings, "RESEND_API_KEY", "re_test")
    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", None)
    alert = await _add_published_alert(db_async)
    blocked = await _subscriber(db_async)
    other = await _subscriber(db_async)
    assert blocked.email
    assert other.email
    monkeypatch.setattr(
        email_settings, "NON_PRODUCTION_RECIPIENTS", other.email if listed else ""
    )
    job = await _run(db_async, alert, "publish.email")
    assert job.status == (CapJobStatus.SUCCEEDED if listed else CapJobStatus.SKIPPED)
    assert job.result is not None
    assert job.result["queued"] == int(listed)
    assert job.next_retry_at is None
    channel = delivery._from_job(key="email", label="Email", job=job)
    assert "Held: test environment" in channel.label
    topics = [notification_service.EMAIL_DELIVER]
    await outbox.drain(db_async, only_topics=topics)
    assert await outbox.drain(db_async, only_topics=topics) == 0
    mails = {m.to_email: m for m in await _mails(db_async, alert.identifier)}
    held = mails[blocked.email]
    assert held.status == "skipped"
    assert held.last_error == "Held: test environment"
    assert held.sent_at is held.next_retry_at is None
    assert held.props == {}
    assert [m["email_to"] for m in outbound_email_calls] == (
        [other.email] if listed else []
    )


async def test_delivery_list_includes_holds_decided_after_fan_out(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    alert = await _add_published_alert(db_async)
    await _subscriber(db_async)
    job = await _run(db_async, alert, "publish.email")
    assert job.status == CapJobStatus.SUCCEEDED
    monkeypatch.setattr(recipients.settings, "ENVIRONMENT", "staging")
    monkeypatch.setattr(email_settings, "NON_PRODUCTION_RECIPIENTS", "")
    await outbox.drain(db_async, only_topics=[notification_service.EMAIL_DELIVER])
    user = await make_user(db_async, superuser=True)
    view = await delivery.get_delivery(
        session=db_async, current_user=user, alert_id=alert.id
    )
    channel = next(row for row in view.channels if row.key == "email")
    assert channel.status == "skipped"
    assert "Held: test environment" in channel.label


async def test_email_fans_out_to_confirmed_subscribers_only(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    outbound_email_calls: list[dict[str, str]],
) -> None:
    monkeypatch.setattr(email_settings, "NON_PRODUCTION_RECIPIENTS", "")
    monkeypatch.setattr(email_settings, "EMAILS_FROM_EMAIL", "sender@example.test")
    monkeypatch.setattr(email_settings, "RESEND_API_KEY", "re_test")
    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", None)
    alert = await _add_published_alert(db_async)
    ident = alert.identifier
    confirmed = await _subscriber(db_async)
    await _subscriber(db_async, SubscriptionStatus.PENDING)
    await _subscriber(db_async, SubscriptionStatus.UNSUBSCRIBED)

    job = await _run(db_async, alert, "publish.email")

    assert job.status == CapJobStatus.SUCCEEDED
    mails = await _mails(db_async, ident)
    assert [m.to_email for m in mails] == [confirmed.email]
    mail = mails[0]
    assert mail.transactional is False
    assert mail.template == "cap-alert"
    assert mail.subject == "Weather alert: Yellow heavy rain warning"
    assert mail.props["areas"] == "Grenada"
    assert mail.props["severity"] == "Moderate"
    assert mail.props["alertLink"].endswith(f"/alerts/{quote(ident, safe='')}")
    assert mail.props["capLink"].endswith(f"/api/cap/{quote(ident, safe='')}.xml")
    assert "/subscriptions/unsubscribe?token=" in mail.props["unsubscribeLink"]
    await outbox.drain(db_async, only_topics=[notification_service.EMAIL_DELIVER])
    assert [call["email_to"] for call in outbound_email_calls] == [confirmed.email]
    await db_async.refresh(mail)
    assert mail.status == "sent"


async def test_warning_email_has_one_click_unsubscribe_and_names_the_met_service(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    async_client: httpx.AsyncClient,
) -> None:
    monkeypatch.setattr(email_settings, "NON_PRODUCTION_RECIPIENTS", "")
    monkeypatch.setattr(email_settings, "EMAILS_FROM_EMAIL", "sender@example.test")
    monkeypatch.setattr(email_settings, "RESEND_API_KEY", "re_test")
    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", None)
    sent: list[dict[str, Any]] = []
    monkeypatch.setattr(email_module, "send_email", lambda **kw: sent.append(kw))
    alert = await _add_published_alert(db_async)
    ident = alert.identifier
    subscriber = await _subscriber(db_async)

    await _run(db_async, alert, "publish.email")
    (mail,) = await _mails(db_async, ident)
    link = mail.props["unsubscribeLink"]
    await outbox.drain(db_async, only_topics=[notification_service.EMAIL_DELIVER])

    (call,) = sent
    assert call["headers"] == {
        "List-Unsubscribe": f"<{link}>",
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    }
    assert call["from_name"] == "Grenada Meteorological Service via Barrels"

    # What a mail app does with that header: one POST, no page, no sign-in.
    url = urlsplit(link)
    stopped = await async_client.post(
        f"{url.path}?{url.query}", data={"List-Unsubscribe": "One-Click"}
    )
    assert stopped.is_success or stopped.is_redirect
    await db_async.refresh(subscriber)
    assert subscriber.status == SubscriptionStatus.UNSUBSCRIBED.value


async def test_warning_email_queued_without_a_link_has_no_unsubscribe_headers(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(email_settings, "NON_PRODUCTION_RECIPIENTS", "")
    monkeypatch.setattr(email_settings, "EMAILS_FROM_EMAIL", "sender@example.test")
    monkeypatch.setattr(email_settings, "RESEND_API_KEY", "re_test")
    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", None)
    sent: list[dict[str, Any]] = []
    monkeypatch.setattr(email_module, "send_email", lambda **kw: sent.append(kw))
    alert = await _add_published_alert(db_async)
    ident = alert.identifier
    await _subscriber(db_async)
    await _run(db_async, alert, "publish.email")
    (mail,) = await _mails(db_async, ident)
    mail.props = {k: v for k, v in mail.props.items() if k != "unsubscribeLink"}
    await db_async.commit()

    await outbox.drain(db_async, only_topics=[notification_service.EMAIL_DELIVER])

    (call,) = sent
    assert "headers" not in call


@pytest.mark.parametrize("look_up_fails", [False, True])
async def test_queued_warning_with_an_old_link_is_sent_with_a_current_one(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch, look_up_fails: bool
) -> None:
    monkeypatch.setattr(email_settings, "NON_PRODUCTION_RECIPIENTS", "")
    monkeypatch.setattr(email_settings, "EMAILS_FROM_EMAIL", "sender@example.test")
    monkeypatch.setattr(email_settings, "RESEND_API_KEY", "re_test")
    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", None)
    sent: list[dict[str, Any]] = []
    monkeypatch.setattr(email_module, "send_email", lambda **kw: sent.append(kw))
    alert = await _add_published_alert(db_async)
    ident = alert.identifier
    subscriber = await _subscriber(db_async)
    await _run(db_async, alert, "publish.email")
    (mail,) = await _mails(db_async, ident)
    old = mail.props["unsubscribeLink"]
    # The reader signs up again while the warning waits.
    subscriber.requested_at = utc_now()
    await db_async.commit()
    if look_up_fails:

        async def broken(session: AsyncSession, _link: str) -> str | None:
            await session.execute(text("SELECT 1 / 0"))
            return None

        monkeypatch.setattr(subscription_service, "renewed_unsubscribe_link", broken)

    await outbox.drain(db_async, only_topics=[notification_service.EMAIL_DELIVER])

    (call,) = sent
    header = call["headers"]["List-Unsubscribe"].strip("<>")
    if look_up_fails:
        assert header == old
    else:
        assert header != old
        assert await subscription_service.unsubscribe_context(
            session=db_async, token=header.split("token=")[1]
        )


async def test_email_carries_the_most_severe_block(db_async: AsyncSession) -> None:
    alert = await _add_published_alert(db_async)
    ident = alert.identifier
    db_async.add(
        CapInfo(
            alert_id=alert.id,
            sequence=1,
            event="Heavy rain",
            urgency=CapUrgency.EXPECTED,
            severity=CapSeverity.EXTREME,
            certainty=CapCertainty.LIKELY,
            headline="Red heavy rain warning",
            description="Dangerous flooding expected.",
        )
    )
    await db_async.commit()
    await _subscriber(db_async)

    await _run(db_async, alert, "publish.email")

    (mail,) = await _mails(db_async, ident)
    assert mail.subject == "Weather alert: Red heavy rain warning"
    assert mail.props["severity"] == "Extreme"


@pytest.mark.parametrize("kind", ["publish.pdf", "publish.last_known_good"])
async def test_both_warnings_have_queued_mail_when_storage_hangs(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch, kind: str
) -> None:
    await _subscriber(db_async)
    first = await _add_published_alert(db_async)
    second = await _add_published_alert(db_async)
    db_async.add(CapJobEvent(alert_id=first.id, kind=kind))
    for alert in (first, second):
        db_async.add(CapJobEvent(alert_id=alert.id, kind="publish.email"))
    await db_async.commit()

    loop = asyncio.get_running_loop()
    entered = asyncio.Event()
    release = threading.Event()

    def stalled_write(*_args: object, **_kwargs: object) -> None:
        loop.call_soon_threadsafe(entered.set)
        release.wait()

    monkeypatch.setattr(storage_service, "put_object", stalled_write)
    run = asyncio.create_task(process_due_jobs(session=db_async))
    run.add_done_callback(lambda _: entered.set())
    try:
        await entered.wait()
        assert not run.done()
        async with AsyncSession(bind=db_async.bind) as reader:
            for alert in (first, second):
                ident = alert.identifier
                [mail] = await _mails(reader, ident)
                path = f"/alerts/{quote(ident, safe='')}"
                assert mail.props["alertLink"].endswith(path)
                public = await public_queries.public_alert_by_identifier(
                    session=reader, identifier=ident
                )
                assert public.id == alert.id
    finally:
        release.set()
        await run


async def test_email_is_idempotent_per_alert_and_subscriber(
    db_async: AsyncSession,
) -> None:
    alert = await _add_published_alert(db_async)
    ident = alert.identifier
    await _subscriber(db_async)
    await _run(db_async, alert, "publish.email")
    second = await _run(db_async, alert, "publish.email")

    assert len(await _mails(db_async, ident)) == 1
    assert second.result is not None
    assert second.result["queued"] == 0
    assert second.result["already_queued"] == 1

    late = await _subscriber(db_async)
    await _run(db_async, alert, "publish.email")
    assert {m.to_email for m in await _mails(db_async, ident)} >= {late.email}
    assert len(await _mails(db_async, ident)) == 2


async def test_email_skips_suppressed_addresses(db_async: AsyncSession) -> None:
    alert = await _add_published_alert(db_async)
    ident = alert.identifier
    blocked = await _subscriber(db_async)
    ok = await _subscriber(db_async)
    await notification_service.suppress_email(
        session=db_async,
        email=blocked.email,
        reason=SuppressionReason.HARD_BOUNCE,
        source_event_id=None,
    )
    await db_async.commit()

    await _run(db_async, alert, "publish.email")

    assert [m.to_email for m in await _mails(db_async, ident)] == [ok.email]


@pytest.fixture
def push_on(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(push_settings, "WEBPUSH_VAPID_PUBLIC_KEY", "pub-key")
    monkeypatch.setattr(
        push_settings, "WEBPUSH_VAPID_PRIVATE_KEY", SecretStr("priv-key")
    )
    monkeypatch.setattr(push_settings, "WEBPUSH_CONTACT", "mailto:ops@example.test")


async def _browser(db: AsyncSession, name: str) -> PushSubscription:
    row = PushSubscription(
        list_key=_LIST,
        endpoint=f"https://fcm.googleapis.com/fcm/send/{name}-{uuid.uuid4().hex}",
        p256dh="BPubKeyAAAAAAAAAA",
        auth="authsecretAAAA",
    )
    db.add(row)
    await db.commit()
    return row


def _fake_webpush(
    monkeypatch: pytest.MonkeyPatch, statuses: dict[str, int]
) -> list[dict[str, Any]]:
    sent: list[dict[str, Any]] = []

    def fake(**kw: Any) -> None:
        endpoint = kw["subscription_info"]["endpoint"]
        sent.append(kw)
        for marker, status in statuses.items():
            if marker in endpoint:
                raise WebPushException(
                    "fail", response=SimpleNamespace(status_code=status)
                )

    monkeypatch.setattr(push_service, "webpush", fake)
    return sent


async def test_push_skipped_when_disabled(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(push_settings, "WEBPUSH_VAPID_PRIVATE_KEY", None)
    alert = await _add_published_alert(db_async)
    await _browser(db_async, "a")
    job = await _run(db_async, alert, "publish.push")
    assert job.status == CapJobStatus.SKIPPED
    assert job.result is not None
    assert job.result["skipped"] is True


@pytest.mark.usefixtures("push_on")
async def test_warning_push_is_held_without_touching_the_browser(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(recipients.settings, "ENVIRONMENT", "staging")
    alert = await _add_published_alert(db_async)
    browser = await _browser(db_async, "held")
    sent = _fake_webpush(monkeypatch, {})
    job = await _run(db_async, alert, "publish.push")
    assert sent == []
    assert job.status == CapJobStatus.SKIPPED
    assert job.result is not None
    assert job.result["reason"] == "Held: test environment"
    assert job.next_retry_at is None
    await db_async.refresh(browser)
    assert browser.last_success_at is None
    assert browser.failure_count == 0


@pytest.mark.usefixtures("push_on")
async def test_push_success_updates_state_and_payload(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    alert = await _add_published_alert(db_async)
    ident = alert.identifier
    browser = await _browser(db_async, "ok")
    sent = _fake_webpush(monkeypatch, {})

    job = await _run(db_async, alert, "publish.push")

    assert job.status == CapJobStatus.SUCCEEDED
    assert len(sent) == 1
    assert '"title": "Yellow heavy rain warning"' in sent[0]["data"]
    assert f"/alerts/{quote(ident, safe='')}" in sent[0]["data"]
    await db_async.refresh(browser)
    assert browser.last_success_at is not None
    assert browser.failure_count == 0


OLD_INSTRUCTION = "Leave the low ground now."
OWN_TEXT = {
    "headline": "Flood warning for the south lifted",
    "event": "Flooding is over",
    "instruction": "You can go home. Keep away from the river.",
    "areas": "Carriacou",
}


async def _set_text(db: AsyncSession, alert: CapAlert, text: dict[str, str]) -> None:
    info = (await db.scalars(select(CapInfo).where(CapInfo.alert_id == alert.id))).one()
    area = (await db.scalars(select(CapArea).where(CapArea.info_id == info.id))).one()
    info.headline = text.get("headline", info.headline)
    info.event = text.get("event", info.event)
    info.instruction = text["instruction"]
    area.area_desc = text.get("areas", area.area_desc)


@pytest.mark.usefixtures("push_on")
@pytest.mark.parametrize("own_text", [False, True])
async def test_a_cancellation_is_sent_with_its_own_text_and_never_the_old_instructions(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch, own_text: bool
) -> None:
    warning = await _add_published_alert(db_async)
    await _set_text(db_async, warning, {"instruction": OLD_INSTRUCTION})
    cancel = await _add_published_alert(db_async, with_info=own_text)
    if own_text:
        await _set_text(db_async, cancel, OWN_TEXT)
    cancel.msg_type = CapMessageType.CANCEL
    cancel.note = "Issued in error"
    db_async.add(
        CapReference(
            alert_id=cancel.id,
            sender=warning.sender,
            identifier=warning.identifier,
            sent=warning.sent,
        )
    )
    # Its own page when it has a text; else that of the warning, which says cancelled.
    shown = cancel if own_text else warning
    page = f"/alerts/{quote(shown.identifier, safe='')}"
    own_xml = f"/api/cap/{quote(cancel.identifier, safe='')}.xml"
    cancel_identifier = cancel.identifier
    await db_async.commit()
    await _browser(db_async, "ok")
    await _subscriber(db_async)
    sent = _fake_webpush(monkeypatch, {})

    await _run(db_async, cancel, "publish.push")
    await _run(db_async, cancel, "publish.email")

    pushed = json.loads(sent[0]["data"])
    (mail,) = await _mails(db_async, cancel_identifier)
    assert pushed["url"].endswith(page)
    assert mail.props["alertLink"].endswith(page)
    assert mail.props["capLink"].endswith(own_xml)
    assert mail.props["reason"] == "Issued in error"
    text = {key: mail.props[key] for key in OWN_TEXT}
    if own_text:
        assert text == OWN_TEXT
        assert pushed["title"] == OWN_TEXT["headline"]
        assert pushed["body"] == "Cancelled. Carriacou"
    else:
        assert text == {
            "headline": "Yellow heavy rain warning",
            "event": "Heavy rain",
            "instruction": None,
            "areas": "Grenada",
        }

    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", None)
    _subject, html, _text = await _render_outbound(mail)
    assert "<strong>Reason:</strong> Issued in error" in html
    assert OLD_INSTRUCTION not in html
    assert (OWN_TEXT["instruction"] in html) is own_text


@pytest.mark.parametrize(
    ("msg_type", "starts", "ends", "words"),
    [
        (CapMessageType.CANCEL, -5, -1, "What the message said to do"),
        (CapMessageType.CANCEL, -1, 6, "What to do until {end}"),
        (CapMessageType.CANCEL, 4, 9, "What to do from {start} until {end}"),
        # An Alert that is over is not sent any more; an Update is, to end the
        # warning it names, which would still be running (#4783).
        (CapMessageType.UPDATE, -5, -1, "What the warning said to do"),
        # Its times stand in the email; what to do before it starts counts now.
        (CapMessageType.ALERT, 4, 9, "What to do"),
    ],
)
async def test_an_email_that_goes_out_late_gives_no_advice_that_is_over(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    msg_type: CapMessageType,
    starts: int,
    ends: int,
    words: str,
) -> None:
    row = await message(db_async, msg_type)
    start = await add_part(db_async, row, "North", CapSeverity.SEVERE, starts, ends)
    info = (await db_async.scalars(select(CapInfo).filter_by(alert_id=row.id))).one()
    info.instruction = "Keep away from the river."
    end = start + timedelta(hours=ends - starts)
    identifier = row.identifier
    if msg_type == CapMessageType.UPDATE:
        earlier = await message(db_async)
        await add_part(db_async, earlier, "North", CapSeverity.SEVERE, -6, 6)
        await refer(
            db_async, row, earlier, hours_ago=5, state=CapLifecycleState.EXPIRED
        )
    await db_async.commit()
    await _subscriber(db_async)

    await _run(db_async, row, "publish.email")

    (mail,) = await _mails(db_async, identifier)
    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", None)
    _subject, html, _text = await _render_outbound(mail)
    advice = words.format(start=format_time(start), end=format_time(end))
    assert f"<strong>{advice}:</strong> Keep away from the river." in html


async def test_a_cancellation_that_the_desk_ended_gives_no_advice_for_now(
    db_async: AsyncSession,
) -> None:
    """Ended by hand before its email left; by its own times the text still counts."""
    cancel = await message(
        db_async, CapMessageType.CANCEL, lifecycle_state=CapLifecycleState.EXPIRED
    )
    await add_part(db_async, cancel, "North", CapSeverity.SEVERE, -1, 6)
    identifier = cancel.identifier
    await _subscriber(db_async)

    await _run(db_async, cancel, "publish.email")

    (mail,) = await _mails(db_async, identifier)
    assert mail.props["advice"] == "What the message said to do"


@pytest.mark.usefixtures("push_on")
async def test_an_all_clear_is_never_sent_with_a_severity(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    update = await message(db_async, CapMessageType.UPDATE)
    await add_part(
        db_async, update, "North", CapSeverity.EXTREME, -1, 6, all_clear=True
    )
    identifier = update.identifier
    await _browser(db_async, "ok")
    await _subscriber(db_async)
    sent = _fake_webpush(monkeypatch, {})

    await _run(db_async, update, "publish.push")
    await _run(db_async, update, "publish.email")

    assert json.loads(sent[0]["data"])["body"] == "All clear: North"
    (mail,) = await _mails(db_async, identifier)
    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", None)
    _subject, html, _text = await _render_outbound(mail)
    assert "Severity: All clear." in html


async def test_only_a_cancellation_has_a_reason(db_async: AsyncSession) -> None:
    """The note of a warning is for the CAP file: the email does not repeat it."""
    alert = await _add_published_alert(db_async)
    alert.note = "Issued after the morning sounding"
    identifier = alert.identifier
    await db_async.commit()
    await _subscriber(db_async)

    await _run(db_async, alert, "publish.email")

    (mail,) = await _mails(db_async, identifier)
    assert mail.props["reason"] is None


@pytest.mark.usefixtures("push_on")
async def test_a_message_sent_once_tells_the_strongest_part_also_before_its_start(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Moderate in the north now, Extreme in the south this evening: nobody writes again
    when the evening comes."""
    warning, start = await now_and_later(db_async)
    identifier = warning.identifier
    await _browser(db_async, "ok")
    await _subscriber(db_async)
    sent = _fake_webpush(monkeypatch, {})

    await _run(db_async, warning, "publish.push")
    await _run(db_async, warning, "publish.email")

    more = "Other parts have their own area, level or time. Read the full warning."
    (mail,) = await _mails(db_async, identifier)
    assert mail.subject == "Weather alert: Extreme rain in the South"
    assert mail.props["severity"] == "Extreme"
    assert mail.props["areas"] == "South"
    assert mail.props["effective"] == format_time(start)
    assert mail.props["otherParts"] == more
    pushed = json.loads(sent[0]["data"])
    assert pushed["title"] == "Extreme rain in the South"
    assert pushed["body"] == f"Extreme from {format_time(start)}: South. {more}"

    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", None)
    _subject, html, _text = await _render_outbound(mail)
    assert more in html


@pytest.mark.usefixtures("push_on")
@pytest.mark.parametrize(
    ("has_effective", "delay", "separate"),
    [
        pytest.param(True, timedelta(), False, id="same-instant"),
        pytest.param(True, timedelta(seconds=30), False, id="same-minute"),
        pytest.param(True, timedelta(hours=4), True, id="later-than-effective"),
        pytest.param(False, timedelta(hours=4), True, id="later-than-issue"),
    ],
)
async def test_email_and_push_show_the_expected_hazard_time_when_it_is_later(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    has_effective: bool,
    delay: timedelta,
    separate: bool,
) -> None:
    warning = await message(db_async)
    effective = await add_part(db_async, warning, "North", CapSeverity.MODERATE, -1, 9)
    start = effective if has_effective else warning.sent
    onset = start + delay
    await db_async.execute(
        update(CapInfo)
        .where(CapInfo.alert_id == warning.id)
        .values(effective=effective if has_effective else None, onset=onset)
    )
    await db_async.commit()
    await _browser(db_async, "ok")
    await _subscriber(db_async)
    sent = _fake_webpush(monkeypatch, {})

    await _run(db_async, warning, "publish.push")
    await _run(db_async, warning, "publish.email")

    (mail,) = await _mails(db_async, warning.identifier)
    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", None)
    _subject, html, _text = await _render_outbound(mail)
    body = json.loads(sent[0]["data"])["body"]
    assert mail.props["effective"] == format_time(start)
    if separate:
        told = format_time(onset)
        assert mail.props["expectedFrom"] == told
        assert f"Expected from: {told}" in html
        assert f"Warning valid from: {format_time(start)}" in html
        assert body == f"Moderate, expected from {told}: North"
    else:
        assert mail.props["expectedFrom"] is None
        assert f"Effective: {format_time(start)}" in html
        assert "Expected from" not in html
        assert body == "Moderate: North"


@pytest.mark.usefixtures("push_on")
async def test_push_keeps_both_times_and_the_note_about_other_parts(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    warning, start = await now_and_later(db_async)
    onset = start + timedelta(hours=1)
    await db_async.execute(
        update(CapInfo)
        .where(CapInfo.alert_id == warning.id, CapInfo.effective == start)
        .values(onset=onset)
    )
    await db_async.commit()
    await _browser(db_async, "ok")
    sent = _fake_webpush(monkeypatch, {})

    await _run(db_async, warning, "publish.push")

    body = json.loads(sent[0]["data"])["body"]
    assert body.startswith(
        f"Extreme from {format_time(start)}, expected from {format_time(onset)}"
    )
    assert body.endswith("Read the full warning.")
    assert len(body) <= 140


@pytest.mark.usefixtures("push_on")
async def test_a_long_list_of_areas_never_hides_that_there_are_other_parts(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    warning = await message(db_async)
    names = ", ".join(f"Made-up place {number}" for number in range(12))
    await add_part(db_async, warning, names, CapSeverity.EXTREME, 4, 9)
    await add_part(db_async, warning, "North", CapSeverity.MODERATE, -1, 6)
    await _browser(db_async, "ok")
    sent = _fake_webpush(monkeypatch, {})

    await _run(db_async, warning, "publish.push")

    body = json.loads(sent[0]["data"])["body"]
    assert len(body) <= 140
    assert body.startswith("Extreme from ")
    assert body.endswith(
        "Other parts have their own area, level or time. Read the full warning."
    )


@pytest.mark.usefixtures("push_on")
async def test_an_all_clear_for_one_area_does_not_hide_a_later_warning(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    warning = await message(db_async)
    await add_part(db_async, warning, "North", CapSeverity.MINOR, -1, 6, all_clear=True)
    await add_part(db_async, warning, "South", CapSeverity.SEVERE, 4, 9)
    await _browser(db_async, "ok")
    sent = _fake_webpush(monkeypatch, {})

    await _run(db_async, warning, "publish.push")

    assert json.loads(sent[0]["data"])["title"] == "Severe rain in the South"


@pytest.mark.usefixtures("push_on")
async def test_a_late_cancellation_names_what_was_in_effect_when_it_was_cancelled(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Cancelled two hours ago, while the north had its warning; that of the south would
    have started since."""
    warning = await message(db_async)
    await add_part(db_async, warning, "North", CapSeverity.SEVERE, -4, -1)
    await add_part(db_async, warning, "South", CapSeverity.SEVERE, -1, 6)
    cancel = await message(db_async, CapMessageType.CANCEL, note="Issued in error")
    await refer(db_async, cancel, warning, hours_ago=2)
    identifier = cancel.identifier
    await _browser(db_async, "ok")
    await _subscriber(db_async)
    sent = _fake_webpush(monkeypatch, {})

    await _run(db_async, cancel, "publish.push")
    await _run(db_async, cancel, "publish.email")

    (mail,) = await _mails(db_async, identifier)
    assert mail.props["headline"] == "Severe rain in the North"
    assert mail.props["areas"] == "North"
    assert mail.props["effective"] is None
    whole = "The warning is cancelled for all its areas."
    assert mail.props["otherParts"] == whole
    assert json.loads(sent[0]["data"])["body"] == f"Cancelled. North. {whole}"


@pytest.mark.usefixtures("push_on")
async def test_a_cancellation_of_two_warnings_names_both(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    cancel = await cancel_of_two(db_async)
    identifier = cancel.identifier
    await _browser(db_async, "ok")
    await _subscriber(db_async)
    sent = _fake_webpush(monkeypatch, {})

    await _run(db_async, cancel, "publish.push")
    await _run(db_async, cancel, "publish.email")

    (mail,) = await _mails(db_async, identifier)
    both = "Severe rain in the South; Moderate rain in the North"
    assert mail.subject == f"2 weather alerts cancelled: {both}"
    assert mail.props["headline"] == both
    # The strongest in the first line, each other one with its own area.
    assert (mail.props["event"], mail.props["areas"]) == ("Heavy rain", "South")
    assert mail.props["otherParts"] == "Also cancelled: Heavy rain for North."
    assert mail.props["reason"] == "Issued in error"
    # Neither page tells both; the list of past warnings does.
    assert mail.props["alertLink"].endswith("/alerts/past")
    pushed = json.loads(sent[0]["data"])
    assert pushed["title"] == "2 weather alerts cancelled"
    assert pushed["body"] == "Heavy rain for South; Heavy rain for North"
    assert pushed["url"] == mail.props["alertLink"]
    assert "East" not in str(mail.props) + str(pushed)


async def test_cancellation_mail_refresh_keeps_both_headlines(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(email_settings, "EMAILS_FROM_EMAIL", "noreply@example.com")
    monkeypatch.setattr(email_settings, "RESEND_API_KEY", "re_test")
    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", None)
    cancel = await message(db_async, CapMessageType.CANCEL)
    south = await message(db_async)
    north = await message(db_async)
    await add_part(db_async, south, "South", CapSeverity.SEVERE, -1, 6)
    await add_part(db_async, north, "North", CapSeverity.MODERATE, -1, 6)
    await refer(db_async, cancel, south, hours_ago=0)
    await refer(db_async, cancel, north, hours_ago=0, sequence=1)
    identifier = cancel.identifier
    await _subscriber(db_async)
    await _run(db_async, cancel, "publish.email")

    headlines = ("South warning ".ljust(150, "S"), "North warning ".ljust(150, "N"))
    for warning, headline in zip((south, north), headlines, strict=True):
        await db_async.execute(
            update(CapInfo)
            .where(CapInfo.alert_id == warning.id)
            .values(headline=headline)
        )
    await db_async.commit()

    rendered_headlines: list[str] = []
    sent: list[str] = []

    async def render(row: OutboundEmail) -> tuple[str, str, str | None]:
        rendered_headlines.append(row.props["headline"])
        return await _render_outbound(row)

    def accept(**kwargs: Any) -> None:
        sent.append(kwargs["subject"])

    monkeypatch.setattr(notification_dispatch, "_render_outbound", render)
    monkeypatch.setattr(email_module, "send_email", accept)
    await outbox.drain(
        db_async,
        now=utc_now() + timedelta(seconds=1),
        only_topics=[notification_service.EMAIL_DELIVER],
    )

    [mail] = await _mails(db_async, identifier)
    await db_async.refresh(mail)
    both = "; ".join(headlines)
    full_subject = f"2 weather alerts cancelled: {both}"
    assert mail.status == "sent"
    assert mail.subject == f"{full_subject[:299]}…"
    assert sent == [mail.subject]
    assert rendered_headlines == [both]


@pytest.mark.parametrize("long_hazards", [False, True])
@pytest.mark.usefixtures("push_on")
async def test_browser_cancellation_of_two_warnings_covers_every_area(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch, long_hazards: bool
) -> None:
    cancel = await message(db_async, CapMessageType.CANCEL)
    north = await message(db_async)
    south = await message(db_async)
    await add_part(db_async, north, "North", CapSeverity.MODERATE, -1, 6)
    await add_part(db_async, north, "East", CapSeverity.MINOR, -2, 6)
    await add_part(db_async, south, "South", CapSeverity.SEVERE, -1, 6)
    if long_hazards:
        for warning, hazard in (
            (north, "Flooding " * 10),
            (south, "Heavy rain " * 8),
        ):
            await db_async.execute(
                update(CapInfo)
                .where(CapInfo.alert_id == warning.id)
                .values(event=hazard)
            )
    await refer(db_async, cancel, north, hours_ago=0)
    await refer(db_async, cancel, south, hours_ago=0, sequence=1)
    await _browser(db_async, "ok")
    sent = _fake_webpush(monkeypatch, {})

    await _run(db_async, cancel, "publish.push")

    body = json.loads(sent[0]["data"])["body"]
    assert len(body) <= 140
    assert body.endswith(EVERY_AREA_CANCELLED)
    assert "Also cancelled:" not in body
    if long_hazards:
        assert body.startswith("Heavy rain ")
        assert "…" in body
    else:
        assert (
            body
            == f"Heavy rain for South; Heavy rain for North. {EVERY_AREA_CANCELLED}"
        )


@pytest.mark.usefixtures("push_on")
async def test_a_browser_alert_too_small_for_every_area_still_names_every_hazard(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    cancel = await message(db_async, CapMessageType.CANCEL, note="Issued in error")
    for sequence in range(3):
        warning = await message(db_async)
        area = f"Area {sequence} " + "with a long name " * 5
        await add_part(db_async, warning, area, CapSeverity.SEVERE, -1, 6)
        await refer(db_async, cancel, warning, hours_ago=0, sequence=sequence)
        info = await db_async.scalar(
            select(CapInfo).where(CapInfo.alert_id == warning.id)
        )
        assert info is not None
        info.event = f"Hazard {sequence}"
        await db_async.commit()
    await _browser(db_async, "ok")
    sent = _fake_webpush(monkeypatch, {})

    await _run(db_async, cancel, "publish.push")

    body = json.loads(sent[0]["data"])["body"]
    # Equally strong warnings have no fixed order.
    assert sorted(body.split("; ")) == ["Hazard 0", "Hazard 1", "Hazard 2"]


NOT_PUBLIC = [
    pytest.param({"scope": CapScope.RESTRICTED}, id="restricted"),
    pytest.param({"scope": CapScope.PRIVATE}, id="private"),
    pytest.param({"status": CapStatus.EXERCISE}, id="practice"),
    pytest.param({"lifecycle_state": CapLifecycleState.APPROVED}, id="not published"),
]


@pytest.mark.usefixtures("push_on")
@pytest.mark.parametrize("kind", ["publish.email", "publish.push"])
@pytest.mark.parametrize("hidden", NOT_PUBLIC)
async def test_a_cancel_never_borrows_a_text_that_the_public_could_not_read(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    kind: str,
    hidden: dict[str, object],
) -> None:
    secret = await message(db_async)
    await add_part(db_async, secret, "South", CapSeverity.SEVERE, -1, 6)
    cancel = await message(db_async, CapMessageType.CANCEL, note="Issued in error")
    await refer(db_async, cancel, secret, hours_ago=0)
    for name, value in hidden.items():
        setattr(secret, name, value)
    identifier = cancel.identifier
    await db_async.commit()
    await _browser(db_async, "ok")
    await _subscriber(db_async)
    sent = _fake_webpush(monkeypatch, {})

    await _run(db_async, cancel, kind)

    assert sent == []
    assert await _mails(db_async, identifier) == []


@pytest.mark.usefixtures("push_on")
@pytest.mark.parametrize("kind", ["publish.email", "publish.push"])
@pytest.mark.parametrize("msg_type", [CapMessageType.ACK, CapMessageType.ERROR])
@pytest.mark.parametrize("scope", [CapScope.PUBLIC, CapScope.RESTRICTED])
async def test_an_ack_or_error_without_a_text_tells_the_public_nothing(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    kind: str,
    msg_type: CapMessageType,
    scope: CapScope,
) -> None:
    """Its reference is not checked when it is published, and it warns nobody."""
    named = await message(db_async, scope=scope)
    await add_part(db_async, named, "South", CapSeverity.SEVERE, -1, 6)
    answer = await message(db_async, msg_type)
    await refer(db_async, answer, named, hours_ago=0, state=CapLifecycleState.PUBLISHED)
    identifier = answer.identifier
    await _browser(db_async, "ok")
    await _subscriber(db_async)
    sent = _fake_webpush(monkeypatch, {})

    job = await _run(db_async, answer, kind)

    assert sent == []
    assert await _mails(db_async, identifier) == []
    # Not a failed delivery either: nobody is called for it.
    assert job.status == CapJobStatus.SKIPPED


@pytest.mark.usefixtures("push_on")
async def test_push_removes_gone_subscriptions(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    alert = await _add_published_alert(db_async)
    await _browser(db_async, "gone")
    keep = await _browser(db_async, "keep")
    _fake_webpush(monkeypatch, {"gone": 410})

    job = await _run(db_async, alert, "publish.push")

    assert job.status == CapJobStatus.SUCCEEDED
    assert job.result is not None
    assert job.result["removed"] == 1
    db_async.expire_all()
    remaining = (await db_async.scalars(select(PushSubscription))).all()
    assert [r.id for r in remaining] == [keep.id]


@pytest.mark.usefixtures("push_on")
async def test_push_skips_and_removes_a_row_off_the_allowlist(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A row written around the API schema is never sent to (#2389)."""
    alert = await _add_published_alert(db_async)
    db_async.add(
        PushSubscription(
            list_key=_LIST,
            endpoint="https://169.254.169.254/latest/meta-data",
            p256dh="BPubKeyAAAAAAAAAA",
            auth="authsecretAAAA",
        )
    )
    await db_async.commit()
    keep = await _browser(db_async, "keep")
    sent = _fake_webpush(monkeypatch, {})

    job = await _run(db_async, alert, "publish.push")

    assert job.status == CapJobStatus.SUCCEEDED
    assert [kw["subscription_info"]["endpoint"] for kw in sent] == [keep.endpoint]
    assert job.result is not None
    assert job.result["removed"] == 1
    db_async.expire_all()
    remaining = (await db_async.scalars(select(PushSubscription))).all()
    assert [r.id for r in remaining] == [keep.id]


@pytest.mark.usefixtures("push_on")
async def test_push_failure_retries_only_undelivered_browsers(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    alert = await _add_published_alert(db_async)
    ok = await _browser(db_async, "ok")
    flaky = await _browser(db_async, "flaky")
    _fake_webpush(monkeypatch, {"flaky": 503})

    job = await _run(db_async, alert, "publish.push")

    assert job.status == CapJobStatus.FAILED
    assert job.result is not None
    assert job.result["delivered"] == [str(ok.id)]
    await db_async.refresh(flaky)
    # A push service that is down says nothing about the browser.
    assert flaky.failure_count == 0

    # The browser recovers; the retry must not push to the first one again.
    _fake_webpush(monkeypatch, {})
    job.next_retry_at = None
    await db_async.commit()
    async with httpx.AsyncClient() as client:
        await process_due_jobs(session=db_async, http_client=client)
    await db_async.refresh(job)
    assert job.status == CapJobStatus.SUCCEEDED
    assert job.result is not None
    assert job.result["delivered"] == [
        str(ok.id),
        str(flaky.id),
    ]


@pytest.mark.usefixtures("push_on")
async def test_every_push_runs_without_an_open_transaction(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    alert = await _add_published_alert(db_async)
    await _browser(db_async, "first")
    await _browser(db_async, "second")
    transactions: list[bool] = []

    def fake(**_kwargs: object) -> None:
        transactions.append(db_async.in_transaction())

    monkeypatch.setattr(push_service, "webpush", fake)
    job = await _run(db_async, alert, "publish.push")

    assert transactions == [False, False]
    assert job.status == CapJobStatus.SUCCEEDED


@pytest.mark.usefixtures("push_on")
async def test_push_retry_skips_committed_deliveries(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    alert = await _add_published_alert(db_async)
    rows = [await _browser(db_async, "first"), await _browser(db_async, "second")]
    first, second = sorted(rows, key=lambda row: str(row.id))
    first_id, second_id = str(first.id), str(second.id)
    second_endpoint = second.endpoint
    record = push_service.record_outcome

    async def stop_before_commit(
        *,
        session: AsyncSession,
        subscription: push_service.PushTarget,
        outcome: push_service.SendOutcome,
    ) -> str:
        state = await record(
            session=session, subscription=subscription, outcome=outcome
        )
        if str(subscription.id) == second_id:
            raise RuntimeError("worker stopped")
        return state

    _fake_webpush(monkeypatch, {})
    monkeypatch.setattr(push_service, "record_outcome", stop_before_commit)
    job = await _run(db_async, alert, "publish.push")

    assert job.status == CapJobStatus.FAILED
    assert job.result is not None
    assert job.result["error_class"] == "RuntimeError"
    assert job.result["delivered"] == [first_id]
    await db_async.refresh(second)
    assert second.last_success_at is None

    monkeypatch.setattr(push_service, "record_outcome", record)
    sent = _fake_webpush(monkeypatch, {})
    job.next_retry_at = None
    await db_async.commit()
    async with httpx.AsyncClient() as client:
        await process_due_jobs(session=db_async, http_client=client)
    await db_async.refresh(job)

    assert [kw["subscription_info"]["endpoint"] for kw in sent] == [second_endpoint]
    assert job.status == CapJobStatus.SUCCEEDED
    assert job.result is not None
    assert job.result["delivered"] == [first_id, second_id]


@pytest.mark.usefixtures("push_on")
async def test_push_commits_progress_after_each_browser(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    alert = await _add_published_alert(db_async)
    first = await _browser(db_async, "first")
    second = await _browser(db_async, "second")
    third = await _browser(db_async, "third")
    sent: list[str] = []

    async def send(
        subscription: push_service.PushTarget, _payload: dict[str, str]
    ) -> push_service.SendOutcome:
        async with AsyncSession(bind=db_async.bind) as reader:
            running = await reader.scalar(
                select(CapJobEvent).where(
                    CapJobEvent.alert_id == alert.id, CapJobEvent.kind == "publish.push"
                )
            )
            assert running is not None
            assert running.status == CapJobStatus.RUNNING
            if sent:
                assert running.result is not None
                assert running.result["delivered"] == sent
                previous = await reader.get(PushSubscription, uuid.UUID(sent[-1]))
                assert previous is not None
                assert previous.last_success_at is not None
        sent.append(str(subscription.id))
        return push_service.SendOutcome(ok=True)

    monkeypatch.setattr(push_service, "send", send)
    job = await _run(db_async, alert, "publish.push")

    assert job.status == CapJobStatus.SUCCEEDED
    assert sent == sorted([str(first.id), str(second.id), str(third.id)])


@pytest.mark.parametrize("status", [404, 410, 503])
@pytest.mark.usefixtures("push_on")
async def test_push_outcome_preserves_a_concurrent_subscription_change(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch, status: int
) -> None:
    alert = await _add_published_alert(db_async)
    gone = await _browser(db_async, "gone")
    renewed = await _browser(db_async, "renewed")
    old_keys = {"p256dh": renewed.p256dh, "auth": renewed.auth}
    keys = PushKeys(p256dh="BPubKeyBBBBBBBBBB", auth="authsecretBBBB")
    real_send = push_service.send
    sent = _fake_webpush(monkeypatch, {"renewed": status})

    async def send(
        subscription: push_service.PushTarget, payload: dict[str, str]
    ) -> push_service.SendOutcome:
        async with AsyncSession(bind=db_async.bind) as other:
            if subscription.id == gone.id:
                await push_service.unsubscribe(
                    session=other, endpoint=subscription.endpoint
                )
            else:
                await push_service.subscribe(
                    session=other,
                    body=PushSubscribeRequest(
                        endpoint=subscription.endpoint, keys=keys
                    ),
                )
        return await real_send(subscription, payload)

    monkeypatch.setattr(push_service, "send", send)
    job = await _run(db_async, alert, "publish.push")

    # Also for 404 and 410: the retry must reach the renewed subscription.
    assert job.status == CapJobStatus.FAILED
    assert job.result is not None
    # The one that left is removed, neither served nor failed (#4783).
    assert job.result["delivered"] == []
    assert job.result["removed"] == 1
    assert [f["subscription_id"] for f in job.result["failures"]] == [str(renewed.id)]
    used = {
        kw["subscription_info"]["endpoint"]: kw["subscription_info"]["keys"]
        for kw in sent
    }
    assert used[renewed.endpoint] == old_keys
    async with AsyncSession(bind=db_async.bind) as reader:
        assert await reader.get(PushSubscription, gone.id) is None
        current = await reader.get(PushSubscription, renewed.id)
        assert current is not None
        assert (current.p256dh, current.auth) == (keys.p256dh, keys.auth)
        assert current.failure_count == 0


@pytest.mark.parametrize(
    ("prior_count", "counts", "left"),
    [(1, True, 2), (2, True, None), (2, False, 2), (3, False, 3)],
)
@pytest.mark.usefixtures("push_on")
async def test_push_failure_increments_the_current_count(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    prior_count: int,
    counts: bool,
    left: int | None,
) -> None:
    monkeypatch.setattr(push_settings, "WEBPUSH_MAX_FAILURES", 3)
    alert = await _add_published_alert(db_async)
    browser = await _browser(db_async, "flaky")

    async def send(
        subscription: push_service.PushTarget, _payload: dict[str, str]
    ) -> push_service.SendOutcome:
        async with AsyncSession(bind=db_async.bind) as other:
            await other.execute(
                update(PushSubscription)
                .where(PushSubscription.id == subscription.id)
                .values(failure_count=prior_count)
            )
            await other.commit()
        return push_service.SendOutcome(ok=False, counts=counts, error="no")

    monkeypatch.setattr(push_service, "send", send)
    job = await _run(db_async, alert, "publish.push")

    async with AsyncSession(bind=db_async.bind) as reader:
        current = await reader.get(PushSubscription, browser.id)
        if left is not None:
            assert job.status == CapJobStatus.FAILED
            assert current is not None
            assert current.failure_count == left
        else:
            assert job.status == CapJobStatus.SUCCEEDED
            assert current is None
            assert job.result is not None
            assert job.result["removed"] == 1


@pytest.mark.parametrize(
    ("ending", "reason"),
    [("cancelled", "alert is cancelled"), ("ran out", "alert has expired")],
)
async def test_a_held_warning_mail_is_dropped_once_its_warning_ends(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    ending: str,
    reason: str,
) -> None:
    monkeypatch.setattr(email_settings, "EMAILS_FROM_EMAIL", "noreply@example.com")
    monkeypatch.setattr(email_settings, "RESEND_API_KEY", "re_test")
    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", None)
    await _subscriber(db_async)
    alert = await _add_published_alert(db_async)
    await _run(db_async, alert, "publish.email")

    def refuse(**_kwargs: object) -> None:
        resend_errors.raise_for_code_and_type(429, "rate_limit_exceeded", "Busy")

    monkeypatch.setattr(email_module, "send_email", refuse)
    topics = [notification_service.EMAIL_DELIVER]
    moment = utc_now() + timedelta(seconds=1)
    assert await outbox.drain(db_async, now=moment, only_topics=topics) == 0

    await db_async.refresh(alert)
    cancel = await _add_published_alert(db_async)
    cancel.msg_type = CapMessageType.CANCEL
    if ending == "cancelled":
        alert.lifecycle_state = CapLifecycleState.CANCELLED
    else:
        past = utc_now() - timedelta(minutes=1)
        await db_async.execute(
            update(CapInfo)
            .where(CapInfo.alert_id.in_([alert.id, cancel.id]))
            .values(expires=past)
        )
    await db_async.commit()
    await _run(db_async, cancel, "publish.email")

    sent: list[str] = []

    def accept(**kwargs: Any) -> None:
        sent.append(kwargs["subject"])

    monkeypatch.setattr(email_module, "send_email", accept)
    later = moment + timedelta(hours=1)
    await outbox.drain(db_async, now=later, only_topics=topics)

    [held] = await _mails(db_async, alert.identifier)
    [withdrawal] = await _mails(db_async, cancel.identifier)
    await db_async.refresh(held)
    await db_async.refresh(withdrawal)
    assert (held.status, held.last_error) == ("skipped", reason)
    assert withdrawal.status == "sent"
    assert len(sent) == 1


async def test_a_reader_who_unsubscribed_gets_no_held_warning_mail(
    db_async: AsyncSession,
) -> None:
    alert = await _add_published_alert(db_async)
    stays = await _subscriber(db_async)
    leaves = await _subscriber(db_async)
    leaves.status = SubscriptionStatus.UNSUBSCRIBED.value
    await db_async.commit()

    reasons = [
        await list_hooks.mail_withdrawn(db_async, f"cap-mail:{alert.id}:{row.id}")
        for row in (stays, leaves)
    ]

    assert reasons == [None, "No longer subscribed to this list"]


async def test_every_reader_is_mailed_whatever_the_identifier_length(
    db_async: AsyncSession,
) -> None:
    readers = {(await _subscriber(db_async)).email for _ in range(2)}
    alert = await _add_published_alert(db_async)
    alert.identifier = uuid.uuid4().hex.ljust(200, "x")
    await db_async.commit()

    await _run(db_async, alert, "publish.email")

    queued = await db_async.scalars(
        select(OutboundEmail.to_email).where(OutboundEmail.to_email.in_(readers))
    )
    assert set(queued) == readers


@pytest.mark.parametrize(
    ("ending", "reason"),
    [("cancelled", "alert is cancelled"), ("replaced", "alert is replaced")],
)
async def test_a_held_update_is_dropped_once_it_is_withdrawn(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    ending: str,
    reason: str,
) -> None:
    monkeypatch.setattr(email_settings, "EMAILS_FROM_EMAIL", "noreply@example.com")
    monkeypatch.setattr(email_settings, "RESEND_API_KEY", "re_test")
    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", None)
    await _subscriber(db_async)
    user = await make_user(db_async, superuser=True)
    alert, _ = await publish_new(db_async, user)
    update_message, _ = await publish_update_of(db_async, user, alert.id)
    row = await db_async.get(CapAlert, update_message.id)
    assert row is not None
    await _run(db_async, row, "publish.email")

    def refuse(**_kwargs: object) -> None:
        resend_errors.raise_for_code_and_type(429, "rate_limit_exceeded", "Busy")

    monkeypatch.setattr(email_module, "send_email", refuse)
    topics = [notification_service.EMAIL_DELIVER]
    moment = utc_now() + timedelta(seconds=1)
    # The replaced warning was never mailed. The Update's mail is refused and held.
    assert await outbox.drain(db_async, now=moment, only_topics=topics) == 0
    assert await _mails(db_async, alert.identifier) == []
    [held] = await _mails(db_async, update_message.identifier)
    assert held.status == "pending"

    await db_async.refresh(user)
    if ending == "cancelled":
        await cap_service.cancel_alert(
            session=db_async,
            current_user=user,
            alert_id=update_message.id,
            payload=CapAlertAction(note="Hazard has ended"),
        )
        later_message = await cancel_message_for(db_async, update_message.identifier)
    else:
        later_message, _ = await publish_update_of(db_async, user, update_message.id)
    later_row = await db_async.get(CapAlert, later_message.id)
    assert later_row is not None
    await _run(db_async, later_row, "publish.email")

    monkeypatch.setattr(email_module, "send_email", lambda **_kwargs: None)
    later = moment + timedelta(hours=1)
    await outbox.drain(db_async, now=later, only_topics=topics)

    await db_async.refresh(held)
    assert (held.status, held.last_error) == ("skipped", reason)
    [newer] = await _mails(db_async, later_message.identifier)
    await db_async.refresh(newer)
    assert newer.status == "sent"


async def test_a_new_form_key_is_checked_too(db_async: AsyncSession) -> None:
    reader = await _subscriber(db_async)
    alert = await _add_published_alert(db_async)
    alert.lifecycle_state = CapLifecycleState.CANCELLED
    await db_async.commit()

    key = f"cap-mail:{alert.id}:{reader.id}"

    assert await list_hooks.mail_withdrawn(db_async, key) == "alert is cancelled"


async def test_a_warning_mail_is_sent_when_its_check_fails(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    reader = await _subscriber(db_async)
    alert = await _add_published_alert(db_async)

    async def broken(**kwargs: Any) -> str | None:
        session: AsyncSession = kwargs["session"]
        await session.execute(text("select 1/0"))
        return "not reached"

    monkeypatch.setattr(in_force, "reason_not_to_send", broken)
    alert_id = alert.id
    key = f"cap-mail:{alert_id}:{reader.id}"

    assert await list_hooks.mail_withdrawn(db_async, key) is None
    # The transaction is still usable for the send that follows.
    assert await db_async.scalar(select(CapAlert.id).where(CapAlert.id == alert_id))


async def test_a_draft_named_like_an_alert_id_changes_nothing(
    db_async: AsyncSession,
) -> None:
    reader = await _subscriber(db_async)
    alert = await _add_published_alert(db_async)
    alert.lifecycle_state = CapLifecycleState.CANCELLED
    draft = await _add_published_alert(db_async)
    draft.identifier = str(alert.id)
    draft.lifecycle_state = CapLifecycleState.DRAFT
    await db_async.commit()

    key = f"cap-mail:{alert.id}:{reader.id}"

    assert await list_hooks.mail_withdrawn(db_async, key) == "alert is cancelled"


async def test_a_mail_with_the_old_key_is_sent_once_and_unchecked(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(email_settings, "EMAILS_FROM_EMAIL", "noreply@example.com")
    monkeypatch.setattr(email_settings, "RESEND_API_KEY", "re_test")
    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", None)
    reader = await _subscriber(db_async)
    alert = await _add_published_alert(db_async)
    await _run(db_async, alert, "publish.email")
    [queued] = await _mails(db_async, alert.identifier)
    queued.dedupe_key = f"cap-alert:{alert.identifier}:{reader.id}"
    alert.lifecycle_state = CapLifecycleState.CANCELLED
    await db_async.commit()
    sent: list[str] = []

    def accept(**kwargs: Any) -> None:
        sent.append(kwargs["email_to"])

    monkeypatch.setattr(email_module, "send_email", accept)
    later = utc_now() + timedelta(seconds=1)
    topics = [notification_service.EMAIL_DELIVER]
    for _ in range(2):
        await outbox.drain(db_async, now=later, only_topics=topics)

    assert sent == [reader.email]


@pytest.mark.usefixtures("push_on")
@pytest.mark.parametrize("case", ["clear", "mixed", "parts", "own", "ordinary"])
async def test_cancellation_words_in_mail_and_push(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch, case: str
) -> None:
    cancel = await message(db_async, CapMessageType.CANCEL, note="Issued in error")
    north = await message(db_async)
    await add_part(
        db_async, north, "North", CapSeverity.MINOR, -1, 6, all_clear=case != "ordinary"
    )
    await refer(db_async, cancel, north, hours_ago=0)
    if case == "parts":
        await add_part(db_async, north, "South", CapSeverity.SEVERE, -2, 6)
    if case == "mixed":
        south = await message(db_async)
        await add_part(db_async, south, "South", CapSeverity.SEVERE, -1, 6)
        await refer(db_async, cancel, south, hours_ago=0, sequence=1)
    if case == "own":
        await add_part(db_async, cancel, "North", CapSeverity.SEVERE, -1, 6)
    identifier = cancel.identifier
    await _browser(db_async, "ok")
    await _subscriber(db_async)
    sent = _fake_webpush(monkeypatch, {})

    await _run(db_async, cancel, "publish.push")
    await _run(db_async, cancel, "publish.email")

    (mail,) = await _mails(db_async, identifier)

    pushed = json.loads(sent[0]["data"])
    if case == "ordinary":
        assert mail.subject == "Weather alert cancelled: Minor rain in the North"
        assert pushed["body"] == "Cancelled. North"
        return
    assert "All Clear withdrawn" in mail.subject
    assert "All Clear withdrawn" in mail.props["label"]
    assert "All Clear withdrawn" in str(pushed)
    assert "Minor rain" not in str(mail.props) + mail.subject + str(pushed)
    if case == "own":
        publish = AsyncMock()
        monkeypatch.setattr(events.integration_events, "publish", publish)
        await events.publish_alert_step(
            db_async, await mapping._to_public(session=db_async, alert=cancel)
        )
        assert publish.call_args.kwargs["data"].headline == mail.subject
        assert mail.props["headline"] == pushed["title"] == "Severe rain in the North"
        return
    assert mail.props["instruction"] == "Check the warnings now in force"
    assert mail.props["advice"] == "What to do"
    assert "Check the warnings now in force" in pushed["body"]
    if case in ("mixed", "parts"):
        assert "Severe rain in the South" in mail.props["headline"]
        assert "All Clear withdrawn: Heavy rain for North" in mail.props["otherParts"]
        assert "Also cancelled" not in mail.props["otherParts"]
        assert "South" in pushed["body"]
        assert "North" in pushed["body"]
    else:
        assert "cancelled" not in mail.subject.lower()
        assert mail.props["severity"] != "All clear"


@pytest.mark.usefixtures("push_on")
@pytest.mark.parametrize(
    ("warning_end", "clear_start", "clear_end", "withdrawn"),
    [
        (-1, -1, 6, True),
        (6, 1, 8, False),
        (6, -3, 0, False),
        (None, 1, 8, True),
        (None, -3, 0, True),
        (-1, -3, 0, False),
    ],
)
async def test_cancel_words_across_channels(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    warning_end: int | None,
    clear_start: int,
    clear_end: int,
    withdrawn: bool,
) -> None:
    at = utc_now().replace(second=0, microsecond=0) - timedelta(days=1)
    original = await message(db_async, sent=at - timedelta(hours=6))
    if warning_end is not None:
        await add_part(
            db_async, original, "Grenada", CapSeverity.SEVERE, -6, warning_end, now=at
        )
    await add_part(
        db_async,
        original,
        "Grenada",
        CapSeverity.MINOR,
        clear_start,
        clear_end,
        all_clear=True,
        now=at,
    )
    cancel = await message(db_async, CapMessageType.CANCEL)
    await refer(db_async, cancel, original, hours_ago=0)
    cancel.sent = original.expired_at = at
    await db_async.commit()

    author = await make_user(db_async, superuser=True)
    staff = await _gms_staff(db_async)
    await notifications.notify_warning_changed(
        session=db_async, alert=cancel, actor=author, about=original
    )
    (notice,) = await _inbox(db_async, staff, notifications.gms.WARNING_CHANGED)
    seen = {"staff": f"{notice.title} {notice.body}"}
    await _subscriber(db_async)
    await _browser(db_async, "ok")
    sent = _fake_webpush(monkeypatch, {})
    await _run(db_async, cancel, "publish.push")
    await _run(db_async, cancel, "publish.email")
    (mail,) = await _mails(db_async, cancel.identifier)
    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", None)
    seen["subject"], seen["email"], _ = await _render_outbound(mail)
    seen["push"] = sent[0]["data"]

    publish = AsyncMock()
    monkeypatch.setattr(events.integration_events, "publish", publish)
    await events.publish_alert_step(
        db_async,
        await mapping._to_public(session=db_async, alert=cancel),
        about=await mapping._to_public(session=db_async, alert=original),
    )
    event = publish.call_args.kwargs["data"]
    seen["event"] = event.headline

    def sheet(warning: warning_sheets.PublishedWarning) -> None:
        context = warning_context(warning)
        seen["pdf"] = str(
            (
                context["title"],
                context["subtitle"],
                [part["alert"]["card"] for part in context["parts"]],
            )
        )

    def plain(**values: Any) -> bytes:
        seen["plain"] = str(
            (values["title"], [part["headline"] for part in values["info_blocks"]])
        )
        return b"%PDF"

    monkeypatch.setattr(storage_service, "put_object", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(warning_sheets, "draw", sheet)
    monkeypatch.setattr("src.cap.pdf.render_alert_pdf", plain)
    await _run(db_async, cancel, "publish.pdf")
    drawn: list[str] = []
    real = ImageDraw.ImageDraw.text

    def record(
        self: ImageDraw.ImageDraw, xy: tuple[float, float], text: str, **kwargs: Any
    ) -> None:
        drawn.append(text)
        real(self, xy, text, **kwargs)

    monkeypatch.setattr(ImageDraw.ImageDraw, "text", record)
    for row in (cancel, original):
        for kind in ("social_image", "static_map"):
            drawn.clear()
            await _run(db_async, row, f"publish.{kind}")
            seen[f"{row.msg_type.value} {kind}"] = " ".join(drawn)

    assert "pdf" in seen
    assert "plain" in seen
    wrong = [
        name
        for name, words in seen.items()
        if not words
        or ("all clear withdrawn" in words.lower()) != withdrawn
        or (withdrawn and ("cancel" in words.lower() or "Severe rain" in words))
        or "Minor rain" in words
        or (not withdrawn and name != "event" and "cancel" not in words.lower())
    ]
    assert not wrong, ", ".join(wrong)
    assert not event.has_other_parts


@pytest.mark.parametrize("delay", [0, 1])
async def test_translated_clear_onset_across_references(
    db_async: AsyncSession, delay: int
) -> None:
    cancel = await message(db_async, CapMessageType.CANCEL)
    warning = await message(db_async)
    clear = await message(db_async)
    await add_part(db_async, warning, "South", CapSeverity.SEVERE, -2, 6)
    for language in ("en", "fr"):
        await add_part(
            db_async,
            clear,
            "North",
            CapSeverity.MINOR,
            -1,
            6,
            all_clear=True,
            language=language,
            now=cancel.sent,
        )
    await refer(db_async, cancel, warning, hours_ago=0)
    await refer(db_async, cancel, clear, hours_ago=0, sequence=1)
    await db_async.execute(
        update(CapInfo)
        .where(CapInfo.alert_id == clear.id)
        .values(onset=cancel.sent + timedelta(seconds=delay))
    )
    await db_async.execute(
        update(CapInfo)
        .where(CapInfo.alert_id == warning.id)
        .values(event="Heavy rain " * 10)
    )
    loaded = await content.load_content(session=db_async, alert=cancel)
    assert loaded
    body = push_channel.build_payload(loaded)["body"]
    if delay:
        assert body == "Cancelled. South"
        return
    assert (
        body
        == "Cancelled: South; All Clear withdrawn: North. Check the warnings now in force."
    )
    assert loaded.other_parts
    assert loaded.other_parts.count("All Clear withdrawn") == 1
    _, more, _ = await notifications._what_changed(db_async, cancel, None)
    assert more.count("All Clear withdrawn") == 1


@pytest.mark.parametrize("case", ["single", "two", "chain", "expired", "parts", "own"])
async def test_ordinary_cancel_matches_dev(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch, case: str
) -> None:
    """Compare the words on the Cancel and on each original redrawn after it."""
    db = db_async
    at = utc_now().replace(second=0, microsecond=0)
    cancel = await message(db, CapMessageType.CANCEL, identifier="C")
    first = await message(db, identifier="A")
    await add_part(
        db,
        first,
        "North",
        CapSeverity.MINOR,
        -6,
        -3 if case == "expired" else 6,
        now=at,
    )
    rows = [cancel, first]
    about = first
    if case in ("two", "chain", "expired"):
        chain = case == "chain"
        second = await message(
            db, CapMessageType.UPDATE if chain else CapMessageType.ALERT, identifier="B"
        )
        rows.append(second)
        await add_part(db, second, "South", CapSeverity.SEVERE, -4, 6, now=at)
        await db.execute(
            update(CapInfo).where(CapInfo.alert_id == second.id).values(event="Flood")
        )
        if chain:
            await refer(db, second, first, hours_ago=3, state=CapLifecycleState.EXPIRED)
        await refer(db, cancel, second, hours_ago=0, sequence=0 if chain else 1)
        about = second if chain else None
    if case == "parts":
        await add_part(db, first, "East", CapSeverity.EXTREME, -4, -1, now=at)
    if case == "own":
        await add_part(db, cancel, "West", CapSeverity.MODERATE, -1, 6, now=at)
        about = None
    await refer(
        db,
        cancel,
        first,
        hours_ago=0,
        sequence=int(case == "chain"),
        state=CapLifecycleState.EXPIRED
        if case == "chain"
        else CapLifecycleState.CANCELLED,
    )
    cancel.sent = at - timedelta(hours=2)
    await db.commit()

    loaded = await content.load_content(session=db, alert=cancel)
    assert loaded
    subject, props = email_channel.written(loaded)
    push = push_channel.build_payload(loaded)
    staff = await _gms_staff(db)
    await notifications.notify_warning_changed(
        session=db, alert=cancel, actor=await make_user(db, superuser=True), about=about
    )
    (notice,) = await _inbox(db, staff, notifications.gms.WARNING_CHANGED)
    publish = AsyncMock()
    monkeypatch.setattr(events.integration_events, "publish", publish)
    await events.publish_alert_step(
        db,
        await mapping._to_public(session=db, alert=cancel),
        about=await mapping._to_public(session=db, alert=about) if about else None,
    )
    event = publish.call_args.kwargs["data"]
    seen = {
        "email": [subject, props["headline"], props["areas"], props["otherParts"]],
        "push": [push["title"], push["body"]],
        "staff": [notice.title, notice.body],
        "event": [
            event.headline,
            event.area_desc,
            event.severity,
            event.has_other_parts,
        ],
    }

    def sheet(warning: warning_sheets.PublishedWarning) -> bytes:
        context = warning_context(warning)
        seen["pdf"] = [
            context["title"],
            list(context["ended"]),
            *[
                [part["alert"]["card"], part["headline"], dict(part["facts"])["Where"]]
                for part in context["parts"]
            ],
        ]
        return b"%PDF"

    monkeypatch.setattr(storage_service, "put_object", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(warning_sheets, "draw", sheet)
    await _run(db, cancel, "publish.pdf")
    drawn: list[str] = []
    real = ImageDraw.ImageDraw.text

    def record(
        self: ImageDraw.ImageDraw, xy: tuple[float, float], text: str, **kwargs: Any
    ) -> None:
        drawn.append(text)
        real(self, xy, text, **kwargs)

    monkeypatch.setattr(ImageDraw.ImageDraw, "text", record)
    for row in rows:
        for kind in ("social_image", "static_map"):
            drawn.clear()
            await _run(db, row, f"publish.{kind}")
            start = drawn.index("CANCELLED")
            seen[f"{row.identifier} {kind}"] = drawn[
                start : start + (4 if kind == "static_map" else 3)
            ]
    fixture = Path(__file__).with_name("fixtures") / "ordinary_cancel.json"
    expected = json.loads(fixture.read_text())[case]
    assert seen == expected
