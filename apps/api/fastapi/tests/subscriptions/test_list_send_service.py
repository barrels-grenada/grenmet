"""Service functions a module with its own notify lists uses (#3302).

``subscriptions.service`` owns reads and markers of ``list_subscription`` rows and
``notifications.dispatch`` owns queued-mail cleanup, so ``app_waitlists`` touches no
table of either.
"""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.notifications import dispatch
from src.notifications import service as notification_service
from src.notifications.models import (
    OutboundEmail,
    OutboundEmailStatus,
    SuppressionReason,
)
from src.subscriptions import service
from src.subscriptions.models import ListSubscription, SubscriptionStatus
from src.utils.datetime import utc_now
from src.utils.email_hash import hash_email


def _address() -> str:
    return f"reader-{uuid.uuid4().hex[:10]}@example.com"


async def _row(
    db: AsyncSession,
    list_key: str,
    address: str,
    status: SubscriptionStatus = SubscriptionStatus.CONFIRMED,
) -> ListSubscription:
    now = utc_now()
    row = ListSubscription(
        id=uuid.uuid4(),
        list_key=list_key,
        email=address,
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


async def test_confirmed_rows_skips_other_lists_and_unconfirmed(
    db_async: AsyncSession,
) -> None:
    key = f"app-open-{uuid.uuid4().hex[:8]}"
    keep = await _row(db_async, key, _address())
    await _row(db_async, key, _address(), SubscriptionStatus.PENDING)
    await _row(db_async, f"{key}-other", _address())
    assert [r.id for r in await service.confirmed_rows(db_async, key)] == [keep.id]


async def test_claim_marks_and_counts_follow_the_markers(
    db_async: AsyncSession,
) -> None:
    key = f"app-open-{uuid.uuid4().hex[:8]}"
    sent = await _row(db_async, key, _address())
    aside = await _row(db_async, key, _address())
    blocked = await _row(db_async, key, _address())
    waiting = await _row(db_async, key, _address())
    assert blocked.email is not None
    await notification_service.suppress_email(
        session=db_async,
        email=blocked.email,
        reason=SuppressionReason.COMPLAINT,
        source_event_id=None,
    )
    counts = await service.send_counts(db_async, key)
    assert (counts.to_send, counts.suppressed) == (3, 1)

    claimed = await service.claim_unsent(db_async, key, 10)
    assert {r.id for r in claimed} == {sent.id, aside.id, waiting.id}
    now = utc_now()
    service.mark_notified(sent, now)
    service.set_aside_row(aside, "deduped", now)
    await db_async.flush()

    counts = await service.send_counts(db_async, key)
    assert counts == service.SendCounts(
        to_send=1,
        already_sent=1,
        suppressed=1,
        set_aside_suppressed=0,
        set_aside_deduped=1,
    )
    assert [r.id for r in await service.claim_unsent(db_async, key, 10)] == [waiting.id]


async def test_get_confirmed_row_needs_the_list_and_confirmation(
    db_async: AsyncSession,
) -> None:
    key = f"app-open-{uuid.uuid4().hex[:8]}"
    ok = await _row(db_async, key, _address())
    pending = await _row(db_async, key, _address(), SubscriptionStatus.PENDING)
    assert await service.get_confirmed_row(db_async, ok.id, key) is not None
    assert await service.get_confirmed_row(db_async, ok.id, f"{key}x") is None
    assert await service.get_confirmed_row(db_async, pending.id, key) is None
    assert await service.get_confirmed_row(db_async, uuid.uuid4(), key) is None


async def test_drop_unsent_by_key_scrubs_only_that_key(
    db_async: AsyncSession,
) -> None:
    address = _address()
    key = f"test-drop:{uuid.uuid4().hex}"
    for dedupe_key in (key, f"{key}-other"):
        await notification_service.enqueue_email_once(
            session=db_async,
            to_email=address,
            subject="Hello",
            dedupe_key=dedupe_key,
            template="card",
            props={"unsubscribeLink": "https://example.invalid/u"},
        )
    await db_async.flush()
    assert (
        await dispatch.drop_unsent_by_key(db_async, dedupe_key=key, reason="gone") == 1
    )
    # a second call finds nothing unsent under the key
    assert (
        await dispatch.drop_unsent_by_key(db_async, dedupe_key=key, reason="gone") == 0
    )
    mails = {
        m.dedupe_key: m
        for m in (
            await db_async.scalars(
                select(OutboundEmail).where(OutboundEmail.dedupe_key.like(f"{key}%"))
            )
        )
    }
    assert mails[key].status == OutboundEmailStatus.SKIPPED.value
    assert mails[key].to_email != address
    assert mails[f"{key}-other"].to_email == address
