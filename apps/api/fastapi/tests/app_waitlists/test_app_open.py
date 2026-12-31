"""The "now open" mail for a launched app's notify list (#2495).

Covers the rules: confirmed rows only, once only, concurrent claims that never
overlap, suppressed addresses skipped, a working one-click unsubscribe, a dry run
that sends nothing, the list name surviving launch, and the admin route.
"""

import json
import uuid
from datetime import timedelta
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox, recipients
from src.app_waitlists import app_open, app_waitlist
from src.app_waitlists import service as app_waitlists_service
from src.audit.models import AuditEntry
from src.auth import closures
from src.database import async_session_factory
from src.email_config import email_settings
from src.email_layout import CARD_TEMPLATE
from src.notifications import address_log, dispatch
from src.notifications import service as notification_service
from src.notifications.models import (
    OutboundEmail,
    OutboundEmailStatus,
    SuppressionReason,
)
from src.subscriptions import constants, service
from src.subscriptions.config import subscriptions_settings
from src.subscriptions.models import ListSubscription, SubscriptionStatus
from src.utils.datetime import utc_now
from src.utils.email_hash import hash_email
from src.utils.retry_state import RetryTransitionError
from tests.factories import make_user

_ADMIN = "/api/v1/subscriptions/admin/app-open"
APP = "hr"
LAUNCHED = app_waitlist.LaunchedApp(
    name="HR and payroll", url="https://hr.example.test"
)


@pytest.fixture(autouse=True)
def _launched(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(app_waitlist.LAUNCHED_APPS, APP, LAUNCHED)
    monkeypatch.setattr(subscriptions_settings, "APP_OPEN_SEND_SPACING_SECONDS", 0.0)


def _address() -> str:
    return f"reader-{uuid.uuid4().hex[:10]}@example.com"


async def _seed(
    db: AsyncSession,
    address: str,
    status: SubscriptionStatus = SubscriptionStatus.CONFIRMED,
    *,
    app_id: str = APP,
) -> ListSubscription:
    now = utc_now()
    row = ListSubscription(
        id=uuid.uuid4(),
        list_key=app_waitlist.list_key(app_id),
        email=None if status == SubscriptionStatus.UNSUBSCRIBED else address,
        email_hash=hash_email(address),
        status=status.value,
        requested_at=now,
        confirmed_at=now if status == SubscriptionStatus.CONFIRMED else None,
        created_at=now,
        updated_at=now,
    )
    db.add(row)
    await db.flush()
    return row


def _message(app_id: str = APP, **payload: Any) -> outbox.OutboxMessage:
    return outbox.OutboxMessage(
        id=uuid.uuid4(),
        organisation_id=None,
        topic=app_open.REQUEST_TOPIC,
        payload={"app_id": app_id, "requested_by": str(uuid.uuid4()), **payload},
        dedupe_key="test",
        attempts=0,
    )


async def _mails(db: AsyncSession, address: str) -> list[OutboundEmail]:
    db.expire_all()
    return list(
        (
            await db.scalars(
                select(OutboundEmail).where(
                    OutboundEmail.to_email == address,
                    OutboundEmail.template == CARD_TEMPLATE,
                )
            )
        ).all()
    )


async def _queued_count(db: AsyncSession, row_id: uuid.UUID) -> int:
    db.expire_all()
    return int(
        await db.scalar(
            select(func.count(OutboundEmail.id)).where(
                OutboundEmail.dedupe_key == _key(row_id)
            )
        )
        or 0
    )


async def _row(db: AsyncSession, address: str) -> ListSubscription:
    db.expire_all()
    row = await db.scalar(
        select(ListSubscription).where(
            ListSubscription.list_key == app_waitlist.list_key(APP),
            ListSubscription.email_hash == hash_email(address),
        )
    )
    assert row is not None
    return row


async def test_only_confirmed_rows_are_mailed_and_marked(
    db_async: AsyncSession,
) -> None:
    confirmed, pending, unsubscribed = _address(), _address(), _address()
    await _seed(db_async, confirmed)
    await _seed(db_async, pending, SubscriptionStatus.PENDING)
    await _seed(db_async, unsubscribed, SubscriptionStatus.UNSUBSCRIBED)

    await app_open.send_batch(db_async, _message())
    await db_async.commit()

    assert len(await _mails(db_async, confirmed)) == 1
    assert await _mails(db_async, pending) == []
    assert await _mails(db_async, unsubscribed) == []
    assert (await _row(db_async, confirmed)).notified_at is not None
    assert (await _row(db_async, pending)).notified_at is None


async def test_somebody_whose_mail_is_held_does_not_count_as_told(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    listed, other = _address(), _address()
    for address in (listed, other):
        await _seed(db_async, address)
    monkeypatch.setattr(recipients.settings, "ENVIRONMENT", "staging")
    monkeypatch.setattr(email_settings, "NON_PRODUCTION_RECIPIENTS", listed)

    await app_open.send_batch(db_async, _message())
    await db_async.commit()

    told = await _row(db_async, listed)
    assert (told.notified_at is not None, told.set_aside) == (True, None)
    row = await _row(db_async, other)
    assert (row.notified_at, row.set_aside) == (None, "held")
    [mail] = await _mails(db_async, other)
    assert (mail.status, mail.last_error) == ("skipped", recipients.HELD)


async def test_each_address_is_mailed_once_across_runs(db_async: AsyncSession) -> None:
    address = _address()
    await _seed(db_async, address)

    await app_open.send_batch(db_async, _message())
    await app_open.send_batch(db_async, _message())
    await db_async.commit()

    assert len(await _mails(db_async, address)) == 1
    counts = await app_open.counts(db_async, APP)
    assert (counts.to_send, counts.already_sent) == (0, 1)


async def test_a_full_batch_queues_the_next_step_and_the_rest_drain(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(subscriptions_settings, "APP_OPEN_BATCH_SIZE", 2)
    addresses = [_address() for _ in range(3)]
    for address in addresses:
        await _seed(db_async, address)

    await app_open.send_batch(db_async, _message())  # claims 2, queues a step
    await app_open.send_batch(db_async, _message())  # claims the last one
    await db_async.commit()

    for address in addresses:
        assert len(await _mails(db_async, address)) == 1
    steps = await db_async.scalars(
        select(outbox.Outbox).where(outbox.Outbox.topic == app_open.REQUEST_TOPIC)
    )
    assert len(steps.all()) == 1  # only the first step queued a follow-up


async def test_concurrent_claims_never_overlap(db_async: AsyncSession) -> None:
    addresses = [_address() for _ in range(5)]
    for address in addresses:
        await _seed(db_async, address)
    await db_async.commit()

    key = app_waitlist.list_key(APP)
    async with async_session_factory() as holder:
        first = [r.id for r in await service.claim_unsent(holder, key, 2)]
        # The holder keeps its row locks until it ends, so another run skips them.
        async with async_session_factory() as other:
            second = [r.id for r in await service.claim_unsent(other, key, 10)]
        await holder.rollback()

    assert len(first) == 2
    assert len(second) == 3
    assert set(first).isdisjoint(second)


async def test_suppressed_addresses_are_skipped(db_async: AsyncSession) -> None:
    suppressed, clear = _address(), _address()
    await _seed(db_async, suppressed)
    await _seed(db_async, clear)
    await notification_service.suppress_email(
        session=db_async,
        email=suppressed,
        reason=SuppressionReason.COMPLAINT,
        source_event_id=None,
    )
    await db_async.flush()

    counts = await app_open.counts(db_async, APP)
    assert (counts.to_send, counts.suppressed) == (1, 1)
    await app_open.send_batch(db_async, _message())
    await db_async.commit()

    assert await _mails(db_async, suppressed) == []
    assert (await _row(db_async, suppressed)).notified_at is None
    assert len(await _mails(db_async, clear)) == 1


async def test_the_mail_carries_a_working_one_click_unsubscribe(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    address = _address()
    await _seed(db_async, address)
    await app_open.send_batch(db_async, _message())
    await db_async.commit()

    [mail] = await _mails(db_async, address)
    link = mail.props["unsubscribeLink"]
    assert "subscriptions/unsubscribe?" in link
    headers = dispatch._list_headers(mail)
    assert headers is not None
    assert headers["List-Unsubscribe"] == f"<{link}>"

    token = parse_qs(urlparse(link).query)["token"][0]
    resp = await async_client.post(
        "/api/v1/subscriptions/unsubscribe", params={"token": token}
    )
    assert resp.status_code == 200
    assert (await _row(db_async, address)).status == (
        SubscriptionStatus.UNSUBSCRIBED.value
    )

    # An unsubscribed row stays unsubscribed and is never mailed by a later run.
    await app_open.send_batch(db_async, _message())
    await db_async.commit()
    # The one mail queued before the unsubscribe is still the only one for the row.
    row = await _row(db_async, address)
    assert await _queued_count(db_async, row.id) == 1


async def test_dry_run_reports_counts_and_sends_nothing(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    address = _address()
    await _seed(db_async, address)
    await db_async.commit()

    resp = await async_client.post(
        f"{_ADMIN}/{APP}",
        json={"dry_run": True},
        headers=superuser_token_headers_async,
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["queued"] is False
    assert body["to_send"] == 1
    assert body["dry_run"] is True
    assert await _mails(db_async, address) == []
    assert (await _row(db_async, address)).notified_at is None


async def test_send_request_is_queued_then_mails_once(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    address = _address()
    await _seed(db_async, address)
    await db_async.commit()

    resp = await async_client.post(
        f"{_ADMIN}/{APP}",
        json={"dry_run": False},
        headers=superuser_token_headers_async,
    )
    assert resp.status_code == 200
    assert resp.json()["queued"] is True
    assert await _mails(db_async, address) == []  # the request sends nothing itself

    # The worker's drain runs the queued step (a second request is still safe).
    queued = (
        await db_async.scalars(
            select(outbox.Outbox).where(outbox.Outbox.topic == app_open.REQUEST_TOPIC)
        )
    ).all()
    assert len(queued) == 1
    await app_open.send_batch(
        db_async,
        outbox.OutboxMessage(
            id=queued[0].id,
            organisation_id=None,
            topic=queued[0].topic,
            payload=queued[0].payload,
            dedupe_key=queued[0].dedupe_key,
            attempts=0,
        ),
    )
    await db_async.commit()
    assert len(await _mails(db_async, address)) == 1


async def test_a_coming_soon_app_cannot_be_sent(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    resp = await async_client.post(
        f"{_ADMIN}/automotive",
        json={"dry_run": False},
        headers=superuser_token_headers_async,
    )
    assert resp.status_code == 409


async def test_the_list_name_survives_launch(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Simulate the launch change and a restart: the id leaves the soon list.
    monkeypatch.delitem(app_waitlist.COMING_SOON_APP_NAMES, APP)
    monkeypatch.delitem(constants.MAILING_LISTS, app_waitlist.list_key(APP))
    address = _address()
    await _seed(db_async, address)

    token = service._make_token(
        subscription_id=(await _row(db_async, address)).id,
        purpose=service.UNSUBSCRIBE_PURPOSE,
        ttl=None,
    )
    assert await service.unsubscribe_context(session=db_async, token=token) == (
        LAUNCHED.name
    )
    assert await service.unsubscribe_context(session=db_async, token=token) != (
        app_waitlist.list_key(APP)
    )


def test_a_cap_of_three_is_the_sign_up_limit() -> None:
    # The production limit: three sign-up mails an hour.
    assert app_waitlists_service.APP_NOTICE_EMAIL_LIMIT_PER_HOUR == 3


# ── Send-time re-check, erasure, pacing, audit, one chain (#2495 review) ──────


def _key(address_row_id: uuid.UUID) -> str:
    return f"app-open:{APP}:{address_row_id}"


async def _queued_mail(db: AsyncSession, row_id: uuid.UUID) -> OutboundEmail:
    # No expire_all here: it would expire mail already loaded by the caller.
    mail = await db.scalar(
        select(OutboundEmail)
        .where(OutboundEmail.dedupe_key == _key(row_id))
        .execution_options(populate_existing=True)
    )
    assert mail is not None
    return mail


async def test_unsubscribe_after_claim_gets_no_mail(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    address = _address()
    row = await _seed(db_async, address)
    row_id = row.id
    await app_open.send_batch(db_async, _message())
    await db_async.commit()

    [mail] = await _mails(db_async, address)
    token = parse_qs(urlparse(mail.props["unsubscribeLink"]).query)["token"][0]
    resp = await async_client.post(
        "/api/v1/subscriptions/unsubscribe", params={"token": token}
    )
    assert resp.status_code == 200
    await db_async.commit()

    mail = await _queued_mail(db_async, row_id)
    assert mail.status == OutboundEmailStatus.SKIPPED.value
    assert mail.to_email != address
    assert "unsubscribeLink" not in mail.props


async def test_send_time_check_skips_a_row_that_stopped_after_queueing(
    db_async: AsyncSession,
) -> None:
    # The queued mail is still pending (no release ran): the send-time check decides.
    stays, leaves = _address(), _address()
    kept = await _seed(db_async, stays)
    gone = await _seed(db_async, leaves)
    kept_id, gone_id = kept.id, gone.id
    await app_open.send_batch(db_async, _message())
    await db_async.commit()

    gone.status = SubscriptionStatus.UNSUBSCRIBED.value
    gone.email = None
    await db_async.flush()
    mail_gone = await _queued_mail(db_async, gone_id)
    mail_kept = await _queued_mail(db_async, kept_id)
    await dispatch.send_outbound_row(db_async, mail_gone, attempts=1)
    await dispatch.send_outbound_row(db_async, mail_kept, attempts=1)

    assert mail_gone.status == OutboundEmailStatus.SKIPPED.value
    assert mail_gone.last_error == "No longer subscribed to this list"
    assert mail_kept.last_error != "No longer subscribed to this list"


async def test_mail_queued_before_the_reader_closed_the_account_is_not_sent(
    db_async: AsyncSession,
) -> None:
    reader = await make_user(db_async)
    row = await _seed(db_async, reader.email)
    row_id = row.id
    await app_open.send_batch(db_async, _message())
    await db_async.commit()
    mail = await _queued_mail(db_async, row_id)
    assert mail.dedupe_key is not None
    assert await app_open.still_wanted(db_async, mail.dedupe_key)

    await closures.close(db_async, user_id=reader.id, erase_business_contacts=False)
    await db_async.commit()

    assert not await app_open.still_wanted(db_async, mail.dedupe_key)


async def test_erasure_after_claim_sends_nothing_and_leaves_no_address(
    db_async: AsyncSession,
) -> None:
    address = _address()
    row = await _seed(db_async, address)
    row_id = row.id
    await app_open.send_batch(db_async, _message())
    await db_async.commit()

    await service.erase_for_deleted_account(session=db_async, email=address)
    await address_log.clear_address(
        db_async, email=address, placeholder="erased@example.invalid"
    )
    await db_async.commit()

    mail = await _queued_mail(db_async, row_id)
    assert mail.status == OutboundEmailStatus.SKIPPED.value
    assert mail.to_email != address
    assert address not in json.dumps(mail.props or {})
    leftover = await db_async.scalar(
        select(func.count(OutboundEmail.id)).where(OutboundEmail.to_email == address)
    )
    assert leftover == 0
    sent: list[object] = []
    with pytest.raises(RetryTransitionError):
        await dispatch.send_outbound_row(
            db_async, mail, attempts=1, sender=lambda **kw: sent.append(kw)
        )
    assert sent == []


async def test_pacing_claims_one_batch_per_step(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(subscriptions_settings, "APP_OPEN_BATCH_SIZE", 2)
    monkeypatch.setattr(subscriptions_settings, "APP_OPEN_SEND_SPACING_SECONDS", 1.0)
    addresses = [_address() for _ in range(3)]
    for address in addresses:
        await _seed(db_async, address)
    await db_async.commit()

    before = utc_now()
    await app_open.send_batch(db_async, _message())
    await db_async.commit()
    db_async.expire_all()
    claimed = await db_async.scalar(
        select(func.count(ListSubscription.id)).where(
            ListSubscription.list_key == app_waitlist.list_key(APP),
            ListSubscription.notified_at.is_not(None),
        )
    )
    assert claimed == 2  # not all three: the rest wait for the next step

    steps = (
        await db_async.scalars(
            select(outbox.Outbox).where(outbox.Outbox.topic == app_open.REQUEST_TOPIC)
        )
    ).all()
    assert len(steps) == 1
    # Due when this batch's two mails are paced out, not immediately.
    assert steps[0].next_attempt_at >= before + timedelta(seconds=1.5)

    await app_open.send_batch(
        db_async,
        outbox.OutboxMessage(
            id=steps[0].id,
            organisation_id=None,
            topic=steps[0].topic,
            payload=steps[0].payload,
            dedupe_key=steps[0].dedupe_key,
            attempts=0,
        ),
    )
    await db_async.commit()
    db_async.expire_all()
    total = await db_async.scalar(
        select(func.count(ListSubscription.id)).where(
            ListSubscription.list_key == app_waitlist.list_key(APP),
            ListSubscription.notified_at.is_not(None),
        )
    )
    assert total == 3


async def test_a_suppressed_or_already_queued_row_is_not_marked(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    address = _address()
    row = await _seed(db_async, address)

    async def not_queued(**_: Any) -> bool:
        return False

    monkeypatch.setattr(notification_service, "enqueue_email_once", not_queued)
    await app_open.send_batch(db_async, _message())
    await db_async.commit()

    db_async.expire_all()
    assert (await _row(db_async, address)).notified_at is None
    assert row.id is not None


async def test_admin_call_writes_an_audit_entry(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    await _seed(db_async, _address())
    await db_async.commit()
    for dry_run in (True, False):
        resp = await async_client.post(
            f"{_ADMIN}/{APP}",
            json={"dry_run": dry_run},
            headers=superuser_token_headers_async,
        )
        assert resp.status_code == 200

    db_async.expire_all()
    entries = (
        await db_async.scalars(
            select(AuditEntry)
            .where(
                AuditEntry.record_type == "app_open_send",
                AuditEntry.entity_id == APP,
            )
            .order_by(AuditEntry.id)
        )
    ).all()
    assert sorted(e.action for e in entries) == ["dry_run", "queued"]
    assert all(e.actor_user_id is not None for e in entries)
    assert "to_send" in json.dumps(entries[0].changes)


async def test_a_second_call_while_queued_is_refused(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    await _seed(db_async, _address())
    await db_async.commit()
    first = await async_client.post(
        f"{_ADMIN}/{APP}",
        json={"dry_run": False},
        headers=superuser_token_headers_async,
    )
    second = await async_client.post(
        f"{_ADMIN}/{APP}",
        json={"dry_run": False},
        headers=superuser_token_headers_async,
    )
    assert first.status_code == 200
    assert first.json()["queued"] is True
    assert second.status_code == 409

    db_async.expire_all()
    steps = (
        await db_async.scalars(
            select(outbox.Outbox).where(
                outbox.Outbox.topic == app_open.REQUEST_TOPIC,
                outbox.Outbox.status == "pending",
            )
        )
    ).all()
    assert len(steps) == 1  # one chain, one send rate


# ── Set-aside rows, honest counts, unsent-only scrubbing (#2495 review) ─────


async def _run_pending_steps(db: AsyncSession) -> None:
    """Run every queued send step, as the outbox drain would, until none is left."""
    for _ in range(10):
        db.expire_all()
        steps = (
            await db.scalars(
                select(outbox.Outbox).where(
                    outbox.Outbox.topic == app_open.REQUEST_TOPIC,
                    outbox.Outbox.status == "pending",
                )
            )
        ).all()
        if not steps:
            return
        for step in steps:
            await app_open.send_batch(
                db,
                outbox.OutboxMessage(
                    id=step.id,
                    organisation_id=None,
                    topic=step.topic,
                    payload=step.payload,
                    dedupe_key=step.dedupe_key,
                    attempts=0,
                ),
            )
            step.status = "done"
        await db.commit()
    raise AssertionError("send steps did not finish")


async def test_a_full_batch_of_set_aside_rows_does_not_stall_the_run(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(subscriptions_settings, "APP_OPEN_BATCH_SIZE", 2)
    blocked = [await _seed(db_async, _address()) for _ in range(2)]
    later_address = _address()
    await _seed(db_async, later_address)
    blocked_ids = {str(row.id) for row in blocked}
    await db_async.commit()

    original = notification_service.enqueue_email_once

    async def refuse_the_first_two(**kwargs: Any) -> bool:
        if kwargs["dedupe_key"].rsplit(":", 1)[1] in blocked_ids:
            return False  # as if the mail were already queued under its key
        return await original(**kwargs)

    monkeypatch.setattr(
        notification_service, "enqueue_email_once", refuse_the_first_two
    )
    await app_open.send_batch(
        db_async, _message()
    )  # the first step, as the request queues it
    await db_async.commit()
    await _run_pending_steps(db_async)

    # The later row is still mailed: the two set-aside rows did not hold the run.
    assert len(await _mails(db_async, later_address)) == 1
    counts = await app_open.counts(db_async, APP)
    assert counts.set_aside_deduped == 2
    assert counts.already_sent == 1
    assert counts.to_send == 0
    assert counts.suppressed == 0


async def test_a_row_suppressed_at_queue_time_is_set_aside_and_counted(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The count query says "not suppressed" but the address is suppressed when the
    # mail is queued: the row is set aside as suppressed, never sent.
    address = _address()
    await _seed(db_async, address)
    await db_async.commit()

    async def suppressed(**_: Any) -> bool:
        return True

    monkeypatch.setattr(notification_service, "is_suppressed", suppressed)
    await app_open.send_batch(db_async, _message())
    await db_async.commit()

    assert await _mails(db_async, address) == []
    row = await _row(db_async, address)
    assert row.set_aside == "suppressed"
    assert row.notified_at is None
    counts = await app_open.counts(db_async, APP)
    assert (counts.set_aside_suppressed, counts.to_send) == (1, 0)


async def test_suppression_is_matched_on_the_normalised_address(
    db_async: AsyncSession,
) -> None:
    # A legacy plaintext row in another case than the suppression entry still counts
    # as suppressed, as the send-time check (is_suppressed) would decide.
    await _seed(db_async, "Reader.Case@Example.com")
    await notification_service.suppress_email(
        session=db_async,
        email="reader.case@example.com",
        reason=SuppressionReason.COMPLAINT,
        source_event_id=None,
    )
    await db_async.commit()
    counts = await app_open.counts(db_async, APP)
    assert (counts.to_send, counts.suppressed) == (0, 1)


async def test_drop_unsent_leaves_a_sent_mail_alone(db_async: AsyncSession) -> None:
    address = _address()
    mail = notification_service.enqueue_email(
        session=db_async,
        to_email=address,
        subject="Hello",
        transactional=False,
        props={"unsubscribeLink": "https://example.invalid/u"},
    )
    mail.status = OutboundEmailStatus.SENT.value
    await db_async.flush()

    changed = dispatch.drop_unsent(
        mail, reason="Unsubscribed before sending", placeholder="p@example.invalid"
    )
    assert changed is False
    assert mail.status == OutboundEmailStatus.SENT.value
    assert mail.to_email == address
    assert mail.props == {"unsubscribeLink": "https://example.invalid/u"}


async def test_a_failed_mail_with_a_retry_is_scrubbed_on_unsubscribe(
    db_async: AsyncSession,
) -> None:
    from datetime import timedelta as _delta

    address = _address()
    row = await _seed(db_async, address)
    row_id = row.id
    await app_open.send_batch(db_async, _message())
    await db_async.commit()

    mail = await _queued_mail(db_async, row_id)
    mail.status = OutboundEmailStatus.FAILED.value
    mail.next_retry_at = utc_now() + _delta(hours=1)
    await db_async.commit()

    listed = await db_async.get(ListSubscription, row_id)
    assert listed is not None
    await app_open.release_queued_mail(db_async, listed)
    await db_async.commit()

    mail = await _queued_mail(db_async, row_id)
    assert mail.status == OutboundEmailStatus.SKIPPED.value
    assert mail.to_email != address
    assert mail.props == {}
    assert mail.next_retry_at is None
