"""What happens to a mail to the sender that is overtaken by a later one (#1892)."""

import uuid
from collections.abc import Awaitable, Callable, Sequence
from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import String, cast, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src import email as email_module
from src import outbox
from src.email_config import email_settings
from src.notifications import outbox_handlers
from src.notifications.models import OutboundEmail
from src.notifications.service import EMAIL_DELIVER
from src.outbox import Outbox
from src.utils.datetime import utc_now
from tests.requests.support import API, Desk, open_desk


async def _mails(db: AsyncSession, request_id: str) -> Sequence[OutboundEmail]:
    rows = await db.scalars(
        select(OutboundEmail)
        .where(OutboundEmail.dedupe_key.startswith(f"request:{request_id}:"))
        .order_by(OutboundEmail.created_at)
        .execution_options(populate_existing=True)
    )
    return rows.all()


async def _states(db: AsyncSession, request_id: str) -> dict[str, str]:
    """State by the first words of the subject; the reference follows them."""
    return {
        mail.subject.split(":")[0].split(" REQ-")[0]: mail.status
        for mail in await _mails(db, request_id)
    }


def _steps(desk: Desk, request_id: str) -> Callable[..., Awaitable[None]]:
    """Takes a step as the owner. The headers are made once: running the queue rolls
    back, and the owner could not be read again after that."""
    headers = desk.owner_headers

    async def step(name: str, answer: str | None = None, **body: str) -> None:
        sent = {**body, "answer": answer} if answer else body or None
        done = await desk.post(f"/requests/{request_id}/{name}", headers, sent)
        assert done.status_code == 200, done.text

    return step


async def test_a_withdrawn_approval_never_follows_the_refusal(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(email_settings, "EMAILS_FROM_EMAIL", "noreply@example.com")
    monkeypatch.setattr(email_settings, "RESEND_API_KEY", "re_test")
    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", None)
    # A topic of its own, so the queue runs this request's mail and no other test's.
    topic = f"test.{uuid.uuid4().hex[:12]}"
    monkeypatch.setitem(outbox._HANDLERS, topic, outbox_handlers.deliver_email)
    monkeypatch.setitem(
        outbox._DEAD_HANDLERS, topic, outbox_handlers._email_deliver_dead
    )
    sent: list[str] = []
    down = True

    def send(**mail: Any) -> None:
        if down:
            raise RuntimeError("the provider is down")
        sent.append(mail["subject"])

    monkeypatch.setattr(email_module, "send_email", send)
    desk = await open_desk(db_async, async_client)
    request_id = await desk.request_id("filming")
    step = _steps(desk, request_id)
    headers = desk.owner_headers

    async def history() -> dict[str, str | None]:
        detail = await async_client.get(
            f"{API}/org/requests/{request_id}", headers=headers
        )
        return {line["action"]: line["mail"] for line in detail.json()["history"]}

    async def run_queue(later: timedelta) -> None:
        mine = select(cast(OutboundEmail.id, String)).where(
            OutboundEmail.dedupe_key.startswith(f"request:{request_id}:")
        )
        await db_async.execute(
            update(Outbox)
            .where(Outbox.topic == EMAIL_DELIVER, Outbox.dedupe_key.in_(mine))
            .values(topic=topic)
            .execution_options(synchronize_session=False)
        )
        await db_async.commit()
        # The worker starts each run with a session that remembers nothing.
        db_async.expire_all()
        await outbox.drain(db_async, now=utc_now() + later, only_topics=[topic])

    await step("approve", "You may film.")
    await run_queue(timedelta(0))
    assert (await _states(db_async, request_id))["Your request was approved"] == (
        "pending"
    )
    assert await history() == {"received": "not_sent", "approved": "waiting"}
    await step("reopen", reason="Approved by mistake")
    await step("reject", "The runway is closed.")
    assert (await history())["refused"] == "waiting"
    down = False
    await run_queue(timedelta(days=1))
    assert [subject.split(":")[0] for subject in sent] == ["Your request was declined"]
    assert await _states(db_async, request_id) == {
        "We received your request": "skipped",
        "Your request was approved": "skipped",
        "We are looking at your request again": "skipped",
        "Your request was declined": "sent",
    }
    # Staff see which of their answers left, not only which they wrote.
    assert await history() == {
        "received": "not_sent",
        "approved": "not_sent",
        "reopened": "not_sent",
        "refused": "sent",
    }


async def test_a_second_question_leaves_the_first_alone(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    desk = await open_desk(db_async, async_client)
    request_id, other = await desk.request_id(), await desk.request_id()
    step = _steps(desk, request_id)
    await step("wait", "What colour is it?")
    await step("start")
    await step("wait", "Which flight was it?")
    questions = [
        mail.status
        for mail in await _mails(db_async, request_id)
        if mail.subject.startswith("We have a question")
    ]
    assert questions == ["pending", "pending"]
    # Closing drops both, and nothing of another request.
    await step("complete", "We found it.")
    assert [mail.status for mail in await _mails(db_async, request_id)] == [
        "skipped",
        "skipped",
        "skipped",
        "pending",
    ]
    assert [mail.status for mail in await _mails(db_async, other)] == ["pending"]
