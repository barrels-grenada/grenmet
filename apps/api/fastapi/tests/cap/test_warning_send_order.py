"""A retried warning message never goes out after a later one (#4783)."""

import asyncio
import json
import uuid
from collections import Counter
from collections.abc import Awaitable, Callable
from datetime import timedelta
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
import requests
from pywebpush import WebPushException
from resend.exceptions import ResendError
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from src import email as email_module
from src import outbox, recipients
from src.cap.models import (
    CapAlert,
    CapInfo,
    CapJobEvent,
    CapJobStatus,
    CapLifecycleState,
    CapMessageType,
    CapReference,
)
from src.cap.publish import content, publishers
from src.cap.publish.dispatch import DEFAULT_MAX_ATTEMPTS, process_due_jobs
from src.email_config import email_settings
from src.monitoring import service as monitoring
from src.notifications import service as notification_service
from src.push import service as push_service
from src.push.models import PushSubscription
from src.push.schemas import PushKeys, PushSubscribeRequest
from src.subscriptions import list_hooks
from src.utils.datetime import utc_now
from tests.cap import test_cap_channels as channels
from tests.cap import test_dispatch as dispatched

pytestmark = pytest.mark.usefixtures("production_delivery")

_public_webhook_dns = dispatched._public_webhook_dns
clean_lists = channels.clean_lists
push_on = channels.push_on

HOUR = timedelta(hours=1)


async def _message(
    db: AsyncSession,
    *replaces: CapAlert,
    msg_type: CapMessageType = CapMessageType.ALERT,
    ends_in: timedelta = HOUR,
) -> CapAlert:
    """A published message, with what publishing writes on those it replaces."""
    alert = await dispatched._add_published_alert(db)
    now = utc_now()
    alert.msg_type = msg_type
    alert.published_at = now
    await db.execute(
        update(CapInfo)
        .where(CapInfo.alert_id == alert.id)
        .values(expires=now + ends_in)
    )
    for number, old in enumerate(replaces):
        db.add(
            CapReference(
                alert_id=alert.id,
                sequence=number,
                sender=old.sender,
                identifier=old.identifier,
                sent=old.sent,
            )
        )
        old.lifecycle_state = (
            CapLifecycleState.CANCELLED
            if msg_type == CapMessageType.CANCEL
            else CapLifecycleState.EXPIRED
        )
        old.expired_at = now
    await db.commit()
    return alert


async def _queue(db: AsyncSession, alert: CapAlert, kind: str) -> CapJobEvent:
    job = CapJobEvent(
        alert_id=alert.id,
        kind=kind,
        payload={"alert_id": str(alert.id), "event": "published"},
    )
    db.add(job)
    await db.commit()
    return job


async def _work(db: AsyncSession, job: CapJobEvent) -> CapJobEvent:
    """Run what is due, now, also when the job waits for its next try."""
    job.next_retry_at = None
    await db.commit()
    async with httpx.AsyncClient() as client:
        await process_due_jobs(session=db, http_client=client)
    await db.refresh(job)
    return job


async def _published(db: AsyncSession, alert: CapAlert) -> CapJobEvent:
    """One of the jobs that publishing queues besides the channel under test."""
    job = await _queue(db, alert, "publish.pdf")
    job.status = CapJobStatus.SUCCEEDED
    await db.commit()
    return job


async def _jobs(db: AsyncSession, alert_id: uuid.UUID, kind: str) -> list[CapJobEvent]:
    found = await db.scalars(
        select(CapJobEvent)
        .where(CapJobEvent.alert_id == alert_id, CapJobEvent.kind == kind)
        .execution_options(populate_existing=True)
    )
    return list(found.all())


class Receivers:
    """Two webhook receivers or two browsers that note what reaches them."""

    def __init__(self) -> None:
        self.got: list[str] = []
        self.answer = 200
        self.after_first: Callable[[], Awaitable[None]] | None = None

    async def _hit(self, name: str) -> bool:
        self.got.append(name)
        if self.after_first is not None and len(self.got) == 1:
            await self.after_first()
        return self.answer == 200

    async def post(self, request: httpx.Request) -> httpx.Response:
        await self._hit(request.url.path)
        return httpx.Response(self.answer)

    async def send(
        self, subscription: push_service.PushTarget, _payload: dict[str, str]
    ) -> push_service.SendOutcome:
        ok = await self._hit(subscription.endpoint)
        return push_service.SendOutcome(ok=ok, error=None if ok else "HTTP 503")


@pytest.fixture(params=["publish.webhooks", "publish.push"])
async def channel(
    request: pytest.FixtureRequest,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[str, Receivers]:
    request.getfixturevalue("push_on")
    receivers = Receivers()
    dispatched._client(receivers.post)
    monkeypatch.setattr(push_service, "send", receivers.send)
    for name in ("one", "two"):
        await dispatched._add_webhook(db_async, f"https://example.test/{name}")
        await channels._browser(db_async, name)
    return request.param, receivers


@pytest.mark.parametrize("later", [CapMessageType.CANCEL, CapMessageType.UPDATE])
@pytest.mark.parametrize("first", [CapMessageType.ALERT, CapMessageType.UPDATE])
async def test_a_retry_after_a_later_message_sends_nothing(
    db_async: AsyncSession,
    channel: tuple[str, Receivers],
    first: CapMessageType,
    later: CapMessageType,
) -> None:
    kind, receivers = channel
    warning = await _message(db_async, msg_type=first)
    job = await _queue(db_async, warning, kind)
    receivers.answer = 503
    assert (await _work(db_async, job)).status == CapJobStatus.FAILED
    assert len(receivers.got) == 2

    receivers.answer = 200
    newer = await _message(db_async, warning, msg_type=later)
    other = await _published(db_async, newer)
    assert (await _work(db_async, job)).status == CapJobStatus.SKIPPED
    assert job.result is not None
    assert job.result["skipped"] is True
    assert str(job.result["reason"]).startswith("alert is ")
    # The job of the later message was lost: it got one, and that went to both.
    [sent] = await _jobs(db_async, newer.id, kind)
    assert (sent.status, sent.payload) == (CapJobStatus.SUCCEEDED, other.payload)
    assert len(receivers.got) == 4


async def test_a_message_in_force_is_still_retried(
    db_async: AsyncSession, channel: tuple[str, Receivers]
) -> None:
    kind, receivers = channel
    earlier = await _message(db_async)
    for warning in (
        await _message(db_async),
        await _message(db_async, earlier, msg_type=CapMessageType.UPDATE),
    ):
        receivers.answer = 503
        job = await _queue(db_async, warning, kind)
        await _work(db_async, job)
        receivers.answer = 200
        assert (await _work(db_async, job)).status == CapJobStatus.SUCCEEDED


@pytest.mark.parametrize("later", [CapMessageType.CANCEL, CapMessageType.UPDATE])
async def test_a_later_message_during_a_run_stops_the_rest(
    db_async: AsyncSession, channel: tuple[str, Receivers], later: CapMessageType
) -> None:
    kind, receivers = channel
    warning = await _message(db_async, msg_type=CapMessageType.UPDATE)
    job = await _queue(db_async, warning, kind)
    warning_id = warning.id

    async def publish_the_later_one() -> None:
        async with AsyncSession(bind=db_async.bind, expire_on_commit=False) as other:
            old = await other.get(CapAlert, warning_id)
            assert old is not None
            await _message(other, old, msg_type=later)

    receivers.after_first = publish_the_later_one
    assert (await _work(db_async, job)).status == CapJobStatus.SKIPPED
    assert len(receivers.got) == 1
    assert job.result is not None
    assert job.result["skipped"] is True
    assert len(job.result["delivered"]) == 1


@pytest.mark.parametrize("by_hand", [False, True])
@pytest.mark.parametrize(
    ("earlier_ends_in", "status"),
    [(HOUR, CapJobStatus.SUCCEEDED), (-HOUR, CapJobStatus.SKIPPED), (None, "SKIPPED")],
)
async def test_an_ended_update_goes_out_only_to_end_an_earlier_message(
    db_async: AsyncSession,
    channel: tuple[str, Receivers],
    earlier_ends_in: timedelta | None,
    status: str,
    by_hand: bool,
) -> None:
    kind, receivers = channel
    earlier = (
        []
        if earlier_ends_in is None
        else [await _message(db_async, ends_in=earlier_ends_in)]
    )
    ended = await _message(
        db_async,
        *earlier,
        msg_type=CapMessageType.UPDATE,
        ends_in=HOUR if by_hand else -HOUR,
    )
    if by_hand:
        ended.lifecycle_state = CapLifecycleState.EXPIRED
        await db_async.commit()
    job = await _work(db_async, await _queue(db_async, ended, kind))
    assert job.status == status
    assert len(receivers.got) == (2 if job.status == CapJobStatus.SUCCEEDED else 0)


async def test_a_replaced_update_still_gets_its_pdf(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from src.cap.publish.dispatch import KIND_HANDLERS

    async def drawn(**_kwargs: object) -> dict[str, object]:
        return {"stored": True}

    monkeypatch.setitem(KIND_HANDLERS, "publish.pdf", drawn)
    warning = await _message(db_async, msg_type=CapMessageType.UPDATE)
    await _message(db_async, warning, msg_type=CapMessageType.UPDATE)
    job = await _work(db_async, await _queue(db_async, warning, "publish.pdf"))
    assert job.status == CapJobStatus.SUCCEEDED


async def test_mail_waiting_in_the_queue_follows_the_same_rule(
    db_async: AsyncSession,
) -> None:
    reader = (await channels._subscriber(db_async)).id

    async def withdrawn(alert: CapAlert) -> str | None:
        return await list_hooks.mail_withdrawn(
            db_async, f"cap-mail:{alert.id}:{reader}"
        )

    first = await _message(db_async)
    second = await _message(db_async, first, msg_type=CapMessageType.UPDATE)
    assert await withdrawn(second) is None
    third = await _message(db_async, second, msg_type=CapMessageType.UPDATE)
    assert await withdrawn(second) == "alert is replaced"
    cancel = await _message(db_async, third, msg_type=CapMessageType.CANCEL)
    assert await withdrawn(third) == "alert is cancelled"
    assert await withdrawn(cancel) is None


@pytest.fixture
def outgoing(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    """Every email handed to the provider."""
    monkeypatch.setattr(email_settings, "EMAILS_FROM_EMAIL", "noreply@example.com")
    monkeypatch.setattr(email_settings, "RESEND_API_KEY", "re_test")
    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", None)
    mails: list[dict[str, Any]] = []
    monkeypatch.setattr(
        email_module, "send_email", lambda **mail: mails.append(dict(mail))
    )
    return mails


async def _send_mail(db: AsyncSession) -> None:
    await outbox.drain(
        db,
        now=utc_now() + timedelta(seconds=1),
        only_topics=[notification_service.EMAIL_DELIVER],
    )


@pytest.mark.parametrize("ending", ["ran out", "cancelled", "replaced", None])
async def test_a_warning_that_ended_during_an_outage_is_not_tried_again(
    db_async: AsyncSession,
    outgoing: list[dict[str, Any]],
    monkeypatch: pytest.MonkeyPatch,
    ending: str | None,
) -> None:
    """A warning mail has no time limit of its own: this check ends its tries. One
    still in force goes out, also after hours of failures."""
    accept = email_module.send_email

    def down(**_mail: Any) -> None:
        raise ResendError(500, "HttpClientError", "timed out", "")

    monkeypatch.setattr(email_module, "send_email", down)
    await channels._subscriber(db_async)
    warning = await _message(db_async, ends_in=timedelta(days=2))
    await _work(db_async, await _queue(db_async, warning, "publish.email"))
    [mail] = await channels._mails(db_async, warning.identifier)
    message = await db_async.scalar(
        select(outbox.Outbox).where(outbox.Outbox.dedupe_key == str(mail.id))
    )
    assert message is not None
    topics = [notification_service.EMAIL_DELIVER]
    for _try in range(30):
        await outbox.drain(db_async, now=message.next_attempt_at, only_topics=topics)
        await db_async.refresh(message)
    assert (message.status, message.attempts) == ("pending", 30)
    lost = await monitoring.email_backlog(db_async, now=utc_now())

    await db_async.refresh(warning)  # a failed try rolls the session back
    if ending == "ran out":
        await db_async.execute(
            update(CapInfo)
            .where(CapInfo.alert_id == warning.id)
            .values(expires=utc_now() - HOUR)
        )
        await db_async.commit()
    elif ending is not None:
        kind = CapMessageType.CANCEL if ending == "cancelled" else CapMessageType.UPDATE
        await _message(db_async, warning, msg_type=kind)
    monkeypatch.setattr(email_module, "send_email", accept)
    await outbox.drain(db_async, now=message.next_attempt_at, only_topics=topics)

    await db_async.refresh(message)
    await db_async.refresh(mail)
    assert message.status == "done"
    assert mail.status == ("skipped" if ending else "sent")
    assert len(outgoing) == (0 if ending else 1)
    # A warning that ended first is not a lost one.
    assert await monitoring.email_backlog(db_async, now=utc_now()) == lost.model_copy(
        update={"pending": lost.pending - 1}
    )


async def test_a_warning_mail_whose_last_try_failed_is_a_lost_warning(
    db_async: AsyncSession, outgoing: list[dict[str, Any]]
) -> None:
    await channels._subscriber(db_async)
    before = await monitoring.email_backlog(db_async, now=utc_now())
    warning = await _message(db_async)
    await _work(db_async, await _queue(db_async, warning, "publish.email"))
    [mail] = await channels._mails(db_async, warning.identifier)
    await db_async.execute(
        update(outbox.Outbox)
        .where(outbox.Outbox.dedupe_key == str(mail.id))
        .values(status="dead", updated_at=utc_now())
    )
    await db_async.commit()

    after = await monitoring.email_backlog(db_async, now=utc_now())

    assert outgoing == []
    assert after.lost_warnings == before.lost_warnings + 1
    assert after.dead_last_window == before.dead_last_window + 1


@pytest.mark.parametrize("ended", ["by its time", "by the desk"])
async def test_a_cancellation_that_ended_while_its_mail_waited_tells_past_advice(
    db_async: AsyncSession, outgoing: list[dict[str, Any]], ended: str
) -> None:
    await channels._subscriber(db_async)
    warning = await _message(db_async)
    cancel = await _message(db_async, warning, msg_type=CapMessageType.CANCEL)
    own_text = update(CapInfo).where(CapInfo.alert_id == cancel.id)
    await db_async.execute(own_text.values(instruction="Stay off the bridge."))
    await db_async.commit()
    job = await _work(db_async, await _queue(db_async, cancel, "publish.email"))
    assert job.status == CapJobStatus.SUCCEEDED

    if ended == "by the desk":
        cancel.lifecycle_state = CapLifecycleState.EXPIRED
    else:
        await db_async.execute(own_text.values(expires=utc_now() - HOUR))
    await db_async.commit()
    await _send_mail(db_async)

    [mail] = outgoing
    html = mail["html_content"]
    assert "What the message said to do:</strong> Stay off the bridge." in html
    assert "What to do" not in html


async def test_a_mail_that_cannot_be_written_again_goes_out_as_queued(
    db_async: AsyncSession,
    outgoing: list[dict[str, Any]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    await channels._subscriber(db_async)
    await _work(
        db_async, await _queue(db_async, await _message(db_async), "publish.email")
    )

    async def broken(**kwargs: Any) -> None:
        await kwargs["session"].execute(text("select 1/0"))

    monkeypatch.setattr(content, "load_content", broken)
    await _send_mail(db_async)
    assert [mail["subject"] for mail in outgoing] == [
        "Weather alert: Yellow heavy rain warning"
    ]


@pytest.mark.parametrize("later_job", [None, "QUEUED", "RUNNING", "FAILED", "SKIPPED"])
async def test_a_replaced_warning_is_never_mailed(
    db_async: AsyncSession, outgoing: list[dict[str, Any]], later_job: str | None
) -> None:
    """Also while the Update has sent nothing yet; and when its job is lost it gets one."""
    await channels._subscriber(db_async)
    warning = await _message(db_async)
    await _work(db_async, await _queue(db_async, warning, "publish.email"))
    newer = await _message(db_async, warning, msg_type=CapMessageType.UPDATE)
    other = await _published(db_async, newer)
    if later_job:
        job = await _queue(db_async, newer, "publish.email")
        job.status, job.attempts = CapJobStatus(later_job), DEFAULT_MAX_ATTEMPTS
        await db_async.commit()

    await _send_mail(db_async)

    assert outgoing == []
    [job] = await _jobs(db_async, newer.id, "publish.email")
    assert job.status == CapJobStatus(later_job or "QUEUED")
    if not later_job:
        assert job.payload == other.payload


async def test_an_ended_warning_is_the_reason_also_where_mail_is_held(
    db_async: AsyncSession,
    outgoing: list[dict[str, Any]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A test environment asks the list only about a mail that may still go out."""
    await channels._subscriber(db_async)
    warning = await _message(db_async)
    await _work(db_async, await _queue(db_async, warning, "publish.email"))
    await _message(db_async, warning, msg_type=CapMessageType.CANCEL)
    monkeypatch.setattr(recipients.settings, "ENVIRONMENT", "staging")
    monkeypatch.setattr(email_settings, "NON_PRODUCTION_RECIPIENTS", "")

    await _send_mail(db_async)

    assert outgoing == []
    [mail] = await channels._mails(db_async, warning.identifier)
    await db_async.refresh(mail)
    assert (mail.status, mail.last_error) == ("skipped", "alert is cancelled")


async def _browsers(db: AsyncSession, *names: str) -> list[str]:
    return [str((await channels._browser(db, name)).id) for name in names]


@pytest.mark.usefixtures("push_on")
async def test_a_push_run_out_of_time_goes_on_where_it_stopped(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    ids = sorted(await _browsers(db_async, "one", "two", "three"))
    now = [0.0]
    tried: list[str] = []

    async def slow(
        subscription: push_service.PushTarget, _payload: dict[str, str]
    ) -> push_service.SendOutcome:
        tried.append(str(subscription.id))
        now[0] += publishers.JOB_BUDGET_SECONDS / 2 - 1
        return push_service.SendOutcome(ok=False, error="HTTP 503")

    monkeypatch.setattr(publishers, "_clock", lambda: now[0])
    monkeypatch.setattr(push_service, "send", slow)
    job = await _queue(db_async, await _message(db_async), "publish.push")
    async with httpx.AsyncClient() as client:
        await process_due_jobs(session=db_async, http_client=client, limit=1)
    await db_async.refresh(job)

    # Two fit in one run. It moved on, so no attempt is used and it is due at once.
    assert tried == ids[:2]
    assert (job.status, job.attempts) == (CapJobStatus.FAILED, 0)
    assert job.result is not None
    assert job.result["next_hook"] == ids[2]
    async with httpx.AsyncClient() as client:
        await process_due_jobs(session=db_async, http_client=client, limit=1)
    assert tried[2:] == [ids[2], ids[0]]


@pytest.mark.usefixtures("push_on")
async def test_a_browser_that_renewed_during_the_send_is_sent_to_again(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    [browser] = await _browsers(db_async, "one")
    keys = PushKeys(p256dh="BPubKeyBBBBBBBBBB", auth="authsecretBBBB")
    used: list[str] = []

    async def send(
        subscription: push_service.PushTarget, _payload: dict[str, str]
    ) -> push_service.SendOutcome:
        used.append(subscription.p256dh)
        if len(used) == 1:
            async with AsyncSession(bind=db_async.bind) as other:
                await push_service.subscribe(
                    session=other,
                    body=PushSubscribeRequest(
                        endpoint=subscription.endpoint, keys=keys
                    ),
                )
        return push_service.SendOutcome(ok=True)

    monkeypatch.setattr(push_service, "send", send)
    job = await _queue(db_async, await _message(db_async), "publish.push")
    assert (await _work(db_async, job)).status == CapJobStatus.FAILED
    assert (await _work(db_async, job)).status == CapJobStatus.SUCCEEDED
    assert used == ["BPubKeyAAAAAAAAAA", keys.p256dh]
    assert job.result is not None
    assert job.result["delivered"] == [browser]


@pytest.mark.usefixtures("push_on")
async def test_a_browser_that_left_before_its_turn_is_not_sent_to(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, second, third = sorted(await _browsers(db_async, "one", "two", "three"))
    left = await db_async.get(PushSubscription, uuid.UUID(second))
    assert left is not None
    endpoint = left.endpoint
    sent: list[str] = []

    async def send(
        subscription: push_service.PushTarget, _payload: dict[str, str]
    ) -> push_service.SendOutcome:
        sent.append(str(subscription.id))
        async with AsyncSession(bind=db_async.bind) as other:
            await push_service.unsubscribe(session=other, endpoint=endpoint)
        return push_service.SendOutcome(ok=True)

    monkeypatch.setattr(push_service, "send", send)
    job = await _queue(db_async, await _message(db_async), "publish.push")
    assert (await _work(db_async, job)).status == CapJobStatus.SUCCEEDED
    assert sent == [first, third]


@pytest.mark.parametrize(
    "outcome",
    [
        push_service.SendOutcome(ok=True),
        push_service.SendOutcome(ok=False, gone=True, error="HTTP 410"),
        push_service.SendOutcome(ok=False, error="HTTP 503"),
    ],
    ids=["accepted", "gone", "refused"],
)
@pytest.mark.usefixtures("push_on")
async def test_a_browser_that_left_during_the_send_counts_as_removed(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    outcome: push_service.SendOutcome,
) -> None:
    await _browsers(db_async, "one")

    async def send(
        subscription: push_service.PushTarget, _payload: dict[str, str]
    ) -> push_service.SendOutcome:
        async with AsyncSession(bind=db_async.bind) as other:
            await push_service.unsubscribe(
                session=other, endpoint=subscription.endpoint
            )
        return outcome

    monkeypatch.setattr(push_service, "send", send)
    job = await _queue(db_async, await _message(db_async), "publish.push")
    assert (await _work(db_async, job)).status == CapJobStatus.SUCCEEDED
    assert job.result == {"delivered": [], "count": 0, "removed": 1}


@pytest.mark.usefixtures("push_on")
async def test_a_push_run_whose_worker_stopped_is_taken_over_for_the_others(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    first, second, third = sorted(await _browsers(db_async, "one", "two", "three"))
    sent: list[str] = []

    async def send(
        subscription: push_service.PushTarget, _payload: dict[str, str]
    ) -> push_service.SendOutcome:
        if str(subscription.id) == second and len(sent) == 1:
            sent.append("stopped")
            raise asyncio.CancelledError
        sent.append(str(subscription.id))
        return push_service.SendOutcome(ok=True)

    monkeypatch.setattr(push_service, "send", send)
    job = await _queue(db_async, await _message(db_async), "publish.push")
    job_id = job.id
    with pytest.raises(asyncio.CancelledError):
        await _work(db_async, job)
    await db_async.rollback()

    async def look() -> CapJobEvent:
        found = await db_async.scalar(
            select(CapJobEvent)
            .where(CapJobEvent.id == job_id)
            .execution_options(populate_existing=True)
        )
        assert found is not None
        return found

    async with httpx.AsyncClient() as client:
        await process_due_jobs(session=db_async, http_client=client)
        running = await look()
        assert running.status == CapJobStatus.RUNNING
        assert sent == [first, "stopped"]
        running.updated_at = utc_now() - timedelta(minutes=16)
        await db_async.commit()
        await process_due_jobs(session=db_async, http_client=client)
    assert (await look()).status == CapJobStatus.SUCCEEDED
    assert sorted(sent[2:]) == sorted([second, third])


class PushService:
    """The push service behind ``webpush``: every answer takes ten seconds."""

    def __init__(self) -> None:
        self.now = 0.0
        self.asked: list[str] = []
        self.bodies: list[str] = []
        self.answers: Callable[[str], Exception | None] = lambda _endpoint: None

    def __call__(self, **sent: Any) -> None:
        endpoint = sent["subscription_info"]["endpoint"]
        self.asked.append(endpoint)
        self.bodies.append(json.loads(sent["data"])["body"])
        self.now += 10
        failure = self.answers(endpoint)
        if failure is not None:
            raise failure


@pytest.fixture
def push_answers(push_on: None, monkeypatch: pytest.MonkeyPatch) -> PushService:
    del push_on
    answers = PushService()
    monkeypatch.setattr(push_service, "webpush", answers)
    monkeypatch.setattr(publishers, "_clock", lambda: answers.now)
    return answers


def _http(status: int) -> WebPushException:
    return WebPushException("no", response=SimpleNamespace(status_code=status))


async def _failure_counts(db: AsyncSession) -> dict[str, int]:
    rows = await db.execute(select(PushSubscription.id, PushSubscription.failure_count))
    return {str(browser): count for browser, count in rows}


async def _work_until_over(db: AsyncSession, job: CapJobEvent) -> None:
    while job.status != CapJobStatus.SUCCEEDED and job.attempts < DEFAULT_MAX_ATTEMPTS:
        await _work(db, job)


@pytest.mark.parametrize(
    ("failure", "had_one", "counted"),
    [
        (requests.ReadTimeout(), False, 0),
        (_http(503), False, 0),
        (_http(400), True, 1),
        (_http(401), False, 0),
        (_http(403), False, 0),
        (requests.ConnectionError(), False, 1),
        (requests.ConnectionError(), True, 0),
        (requests.exceptions.ChunkedEncodingError(), True, 0),
    ],
    ids=repr,
)
async def test_one_warning_never_signs_a_browser_off(
    db_async: AsyncSession,
    push_answers: PushService,
    failure: Exception,
    had_one: bool,
    counted: int,
) -> None:
    browsers = await _browsers(db_async, *(f"b{n}" for n in range(30)))
    if had_one:
        await db_async.execute(
            update(PushSubscription).values(last_success_at=utc_now())
        )
        await db_async.commit()
    push_answers.answers = lambda _endpoint: failure
    job = await _queue(db_async, await _message(db_async), "publish.push")

    await _work_until_over(db_async, job)

    assert job.status == CapJobStatus.FAILED
    assert await _failure_counts(db_async) == dict.fromkeys(browsers, counted)
    turns = Counter(push_answers.asked)
    assert len(turns) == len(browsers)
    # The first turn is free; after it each run uses one of the job's attempts.
    assert max(turns.values()) <= 1 + DEFAULT_MAX_ATTEMPTS


async def test_a_slow_push_service_reaches_every_browser_once(
    db_async: AsyncSession, push_answers: PushService
) -> None:
    browsers = await _browsers(db_async, *(f"b{n}" for n in range(100)))
    job = await _queue(db_async, await _message(db_async), "publish.push")

    await _work_until_over(db_async, job)

    assert job.status == CapJobStatus.SUCCEEDED
    assert job.result is not None
    assert sorted(job.result["delivered"]) == sorted(browsers)
    assert set(Counter(push_answers.asked).values()) == {1}


async def test_every_browser_has_a_turn_before_an_attempt_is_used(
    db_async: AsyncSession, push_answers: PushService
) -> None:
    await _browsers(db_async, *(f"b{n}" for n in range(100)))
    push_answers.answers = lambda _endpoint: requests.ReadTimeout()
    job = await _queue(db_async, await _message(db_async), "publish.push")

    while job.attempts == 0:
        await _work(db_async, job)

    assert job.status == CapJobStatus.FAILED
    assert len(set(push_answers.asked)) == 100


async def test_a_browser_that_is_gone_leaves_also_after_a_timeout(
    db_async: AsyncSession, push_answers: PushService
) -> None:
    gone, stays = await _browsers(db_async, "gone", "stays")
    push_answers.answers = lambda _endpoint: requests.ReadTimeout()
    job = await _queue(db_async, await _message(db_async), "publish.push")
    await _work(db_async, job)
    assert await _failure_counts(db_async) == {gone: 0, stays: 0}

    push_answers.answers = lambda endpoint: _http(410) if "gone" in endpoint else None
    await _work(db_async, job)

    assert job.status == CapJobStatus.SUCCEEDED
    assert await _failure_counts(db_async) == {stays: 0}


@pytest.mark.parametrize("broken", ["send", "save", "worker"])
async def test_a_browser_counts_once_also_when_a_run_breaks_off(
    db_async: AsyncSession,
    push_answers: PushService,
    monkeypatch: pytest.MonkeyPatch,
    broken: str,
) -> None:
    refused, other = sorted(await _browsers(db_async, "one", "two"))
    row = await db_async.get(PushSubscription, uuid.UUID(refused))
    assert row is not None
    address = row.endpoint
    push_answers.answers = lambda asked: _http(400) if asked == address else None
    name = "record_outcome" if broken == "save" else "send"
    real = getattr(push_service, name)
    stops = [asyncio.CancelledError() if broken == "worker" else RuntimeError("broken")]

    async def breaks_once(*args: Any, **kwargs: Any) -> Any:
        target = kwargs["subscription"] if broken == "save" else args[0]
        if stops and str(target.id) == other:
            raise stops.pop()
        return await real(*args, **kwargs)

    monkeypatch.setattr(push_service, name, breaks_once)
    job = await _queue(db_async, await _message(db_async), "publish.push")
    job_id = job.id
    if broken == "worker":
        with pytest.raises(asyncio.CancelledError):
            await _work(db_async, job)
        await db_async.rollback()
        # Its last attempt: the next run only notes that it failed.
        await db_async.execute(
            update(CapJobEvent)
            .where(CapJobEvent.id == job_id)
            .values(
                attempts=DEFAULT_MAX_ATTEMPTS,
                updated_at=utc_now() - timedelta(minutes=16),
            )
        )
        await db_async.commit()
        await db_async.refresh(job)
        await _work(db_async, job)
        assert job.status == CapJobStatus.FAILED
        job.attempts = 0  # The desk's own retry.
    else:
        await _work(db_async, job)
        assert job.status == CapJobStatus.FAILED
    assert not stops
    assert await _failure_counts(db_async) == {refused: 1, other: 0}

    await _work(db_async, job)

    assert push_answers.asked.count(address) == 2
    assert await _failure_counts(db_async) == {refused: 1, other: 0}


async def test_a_push_of_an_update_that_is_over_says_so(
    db_async: AsyncSession, push_answers: PushService
) -> None:
    await _browsers(db_async, "one")
    update_ = await _message(
        db_async,
        await _message(db_async),
        msg_type=CapMessageType.UPDATE,
        ends_in=-timedelta(minutes=1),
    )
    job = await _work(db_async, await _queue(db_async, update_, "publish.push"))
    assert job.status == CapJobStatus.SUCCEEDED
    assert push_answers.bodies == ["Ended. Grenada"]


@pytest.mark.usefixtures("push_on")
async def test_a_push_of_an_update_that_ends_during_a_run_says_so(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _browsers(db_async, "one", "two")
    ongoing = await _message(db_async)
    newer = await _message(db_async, ongoing, msg_type=CapMessageType.UPDATE)
    newer_id = newer.id
    bodies: list[str] = []

    async def send(
        _subscription: push_service.PushTarget, payload: dict[str, str]
    ) -> push_service.SendOutcome:
        bodies.append(payload["body"])
        async with AsyncSession(bind=db_async.bind) as other:
            await other.execute(
                update(CapAlert)
                .where(CapAlert.id == newer_id)
                .values(lifecycle_state=CapLifecycleState.EXPIRED)
            )
            await other.commit()
        return push_service.SendOutcome(ok=True)

    monkeypatch.setattr(push_service, "send", send)
    job = await _work(db_async, await _queue(db_async, newer, "publish.push"))
    assert job.status == CapJobStatus.SUCCEEDED
    assert bodies == ["Moderate: Grenada", "Ended. Grenada"]


# Point 3: the place does not depend on the saved browser.
@pytest.mark.usefixtures("push_on")
async def test_a_browser_that_left_does_not_send_a_run_back_to_the_front(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    a, b, c, d = sorted(await _browsers(db_async, "one", "two", "three", "four"))
    # Signed up in the order of their ids, so only the leaving decides.
    for seconds, browser in enumerate((a, b, c, d)):
        await db_async.execute(
            update(PushSubscription)
            .where(PushSubscription.id == uuid.UUID(browser))
            .values(created_at=utc_now() + timedelta(seconds=seconds))
        )
    await db_async.commit()
    now = [0.0]
    asked: list[str] = []

    async def slow(
        subscription: push_service.PushTarget, _payload: dict[str, str]
    ) -> push_service.SendOutcome:
        asked.append(str(subscription.id))
        now[0] += publishers.JOB_BUDGET_SECONDS / 2 - 1
        return push_service.SendOutcome(ok=False, error="HTTP 503")

    monkeypatch.setattr(publishers, "_clock", lambda: now[0])
    monkeypatch.setattr(push_service, "send", slow)
    await _queue(db_async, await _message(db_async), "publish.push")
    async with httpx.AsyncClient() as client:
        await process_due_jobs(session=db_async, http_client=client, limit=1)
    assert asked == [a, b]

    saved = await db_async.get(PushSubscription, uuid.UUID(c))
    assert saved is not None
    await push_service.unsubscribe(session=db_async, endpoint=saved.endpoint)
    async with httpx.AsyncClient() as client:
        await process_due_jobs(session=db_async, http_client=client, limit=1)

    # The one not tried yet comes first, then those that failed.
    assert asked[2:] == [d, a]


@pytest.mark.parametrize("msg_type", [CapMessageType.ALERT, CapMessageType.CANCEL])
@pytest.mark.usefixtures("push_on")
async def test_an_unexpected_error_at_one_browser_does_not_hold_up_the_others(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    msg_type: CapMessageType,
) -> None:
    first, second, third = sorted(await _browsers(db_async, "one", "two", "three"))
    asked: list[str] = []

    async def send(
        subscription: push_service.PushTarget, _payload: dict[str, str]
    ) -> push_service.SendOutcome:
        asked.append(str(subscription.id))
        if str(subscription.id) == first:
            raise RuntimeError("broken")  # Every time, not once.
        return push_service.SendOutcome(ok=True)

    monkeypatch.setattr(push_service, "send", send)
    message = await _message(db_async)
    if msg_type == CapMessageType.CANCEL:
        message = await _message(db_async, message, msg_type=msg_type)
    job = await _work(db_async, await _queue(db_async, message, "publish.push"))

    assert asked == [first, second, third]
    assert job.status == CapJobStatus.FAILED
    await _work(db_async, job)
    # The retry tries that one again, and nobody else twice.
    assert asked[3:] == [first]
    assert job.status == CapJobStatus.FAILED
    assert await _failure_counts(db_async) == {first: 0, second: 0, third: 0}
