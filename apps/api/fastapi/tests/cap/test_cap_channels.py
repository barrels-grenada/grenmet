"""CAP dissemination channels: email fan-out and browser push worker jobs."""

import uuid
from types import SimpleNamespace
from typing import Any
from urllib.parse import quote

import httpx
import pytest
from pydantic import SecretStr
from pywebpush import WebPushException
from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox, recipients
from src.cap import delivery
from src.cap.models import CapAlert, CapJobEvent, CapJobStatus
from src.cap.publish.dispatch import KIND_HANDLERS, process_due_jobs
from src.cap.tasks import NOT_CONFIGURED_CHANNELS, PUBLISH_JOB_KINDS
from src.email_config import email_settings
from src.notifications import service as notification_service
from src.notifications.models import OutboundEmail, SuppressionReason
from src.push import service as push_service
from src.push.config import push_settings
from src.push.models import PushSubscription
from src.push.schemas import PushKeys, PushSubscribeRequest
from src.subscriptions.models import ListSubscription, SubscriptionStatus
from src.utils.datetime import utc_now
from tests.cap.test_dispatch import _add_published_alert
from tests.factories import make_user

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
    return list(
        (
            await db.scalars(
                select(OutboundEmail).where(
                    OutboundEmail.dedupe_key.like(f"cap-alert:{identifier}:%")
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
    assert flaky.failure_count == 1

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
    first = await _browser(db_async, "first")
    second = await _browser(db_async, "second")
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
    assert sent == [str(first.id), str(second.id), str(third.id)]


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
    assert job.result["delivered"] == [str(gone.id)]
    assert sent[1]["subscription_info"]["keys"] == old_keys
    async with AsyncSession(bind=db_async.bind) as reader:
        assert await reader.get(PushSubscription, gone.id) is None
        current = await reader.get(PushSubscription, renewed.id)
        assert current is not None
        assert (current.p256dh, current.auth) == (keys.p256dh, keys.auth)
        assert current.failure_count == 0


@pytest.mark.parametrize("prior_count", [1, 2])
@pytest.mark.usefixtures("push_on")
async def test_push_failure_increments_the_current_count(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch, prior_count: int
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
        return push_service.SendOutcome(ok=False, error="HTTP 503")

    monkeypatch.setattr(push_service, "send", send)
    job = await _run(db_async, alert, "publish.push")

    async with AsyncSession(bind=db_async.bind) as reader:
        current = await reader.get(PushSubscription, browser.id)
        if prior_count == 1:
            assert job.status == CapJobStatus.FAILED
            assert current is not None
            assert current.failure_count == 2
        else:
            assert job.status == CapJobStatus.SUCCEEDED
            assert current is None
            assert job.result is not None
            assert job.result["removed"] == 1
