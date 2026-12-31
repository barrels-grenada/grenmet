"""The hourly job for closed accounts: one reminder, one wipe, late or twice (#5140)."""

import logging
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.audit.models import AuditEntry
from src.auth import service
from src.auth.closure_models import AccountClosure
from src.auth.models import User
from src.auth.outbox_handlers import _closure_reminder_not_to_send
from src.utils.datetime import utc_now
from src.worker import closed_accounts as jobs
from tests.auth.closure_support import ME, close, closure_of, headers_of, mails
from tests.factories import make_department, make_employee, make_user

REMINDER = "account-closure-reminder:"


async def _due_in(db: AsyncSession, user: User, left: timedelta) -> None:
    await db.execute(
        update(AccountClosure)
        .where(AccountClosure.user_id == user.id)
        .values(wipe_at=utc_now() + left)
    )
    await db.commit()


async def test_it_wipes_once_when_late_and_when_run_twice(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    due, waiting = await make_user(db_async), await make_user(db_async)
    await close(async_client, due)
    await close(async_client, waiting)
    await _due_in(db_async, due, -timedelta(days=9))

    assert await jobs.sweep_closed_accounts({}) == 1
    assert await jobs.sweep_closed_accounts({}) == 0

    await db_async.refresh(due)
    await db_async.refresh(waiting)
    assert service.is_anonymised(due)
    assert not service.is_anonymised(waiting)
    assert (await closure_of(db_async, due)).outcome == "wiped"
    wipes = await db_async.scalar(
        select(func.count())
        .select_from(AuditEntry)
        .where(AuditEntry.record_type == "account_deletion")
    )
    assert wipes == 1


async def test_it_reminds_once_three_days_before(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    await close(async_client, user)
    await _due_in(db_async, user, timedelta(days=3, hours=1))
    await jobs.sweep_closed_accounts({})
    assert await mails(db_async, REMINDER) == []

    await _due_in(db_async, user, timedelta(days=3))
    await jobs.sweep_closed_accounts({})
    await jobs.sweep_closed_accounts({})

    assert len(await mails(db_async, REMINDER)) == 1
    assert (await closure_of(db_async, user)).reminder_sent_at is not None


async def test_a_reminder_is_dropped_after_a_restore(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    from src.auth import closures

    user = await make_user(db_async)
    await close(async_client, user)
    await _due_in(db_async, user, timedelta(days=2))
    await jobs.sweep_closed_accounts({})
    [mail] = await mails(db_async, REMINDER)
    message = outbox.OutboxMessage(
        id=mail.id,
        topic=mail.topic,
        dedupe_key=mail.dedupe_key,
        payload=mail.payload,
        organisation_id=None,
        attempts=0,
    )
    await db_async.refresh(user)
    assert await _closure_reminder_not_to_send(db_async, message) is None
    await _switch_on(db_async, user)
    assert await _closure_reminder_not_to_send(db_async, message) is not None
    user.is_active = False
    await db_async.commit()
    await closures.restore(db_async, user_id=user.id)
    await db_async.commit()
    assert await _closure_reminder_not_to_send(db_async, message) is not None


async def test_one_failure_does_not_stop_the_others(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """A person hired while the account was closed is not wiped; somebody is told."""
    hired, other = await make_user(db_async), await make_user(db_async)
    await close(async_client, hired)
    await close(async_client, other)
    await _due_in(db_async, hired, -timedelta(days=4))
    await _due_in(db_async, other, -timedelta(hours=1))
    await db_async.refresh(hired)
    await make_department(db_async, "gms")
    await make_employee(db_async, user=hired, department_id="gms")

    with caplog.at_level(logging.ERROR, logger=jobs.logger.name):
        assert await jobs.sweep_closed_accounts({}) == 1

    await db_async.refresh(hired)
    await db_async.refresh(other)
    assert not service.is_anonymised(hired)
    assert service.is_anonymised(other)
    assert "past its final date" in caplog.text


async def _switch_on(db: AsyncSession, user: User) -> None:
    """As a server on an older release does: the closure stays open."""
    await db.refresh(user)
    user.is_active = True
    user.registration_pending = False
    await db.commit()


@pytest.mark.parametrize(
    "left", [timedelta(days=20), timedelta(days=2), -timedelta(days=4)]
)
async def test_an_account_that_is_active_again_is_neither_wiped_nor_reminded(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    caplog: pytest.LogCaptureFixture,
    left: timedelta,
) -> None:
    user = await make_user(db_async)
    await close(async_client, user)
    await _switch_on(db_async, user)
    signed_in = await headers_of(async_client, user.email)
    await _due_in(db_async, user, left)

    with caplog.at_level(logging.ERROR):
        assert await jobs.sweep_closed_accounts({}) == 0
        assert await jobs.sweep_closed_accounts({}) == 0

    await db_async.refresh(user)
    assert user.is_active
    assert not service.is_anonymised(user)
    closure = await closure_of(db_async, user)
    assert closure.outcome == "restored"
    assert await mails(db_async, REMINDER) == []
    assert caplog.text.count("active without a restore") == 1
    assert "past its final date" not in caplog.text
    # Somebody is using it: the session and the password go on.
    me = await async_client.get(ME, headers=signed_in)
    assert me.status_code == 200, me.text
    actors = await db_async.scalars(
        select(AuditEntry.actor_user_id).where(
            AuditEntry.record_type == "account_closure",
            AuditEntry.record_id == str(closure.id),
            AuditEntry.action == "account_restored",
        )
    )
    assert actors.all() == [None]
    # They were mailed a date; now they hear that it is off, once.
    assert len(await mails(db_async, "account-closure-restored:")) == 1


async def test_deleting_again_closes_an_account_that_was_switched_on(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    await close(async_client, user)
    first = await closure_of(db_async, user)
    await _switch_on(db_async, user)

    await close(async_client, user)

    second = await closure_of(db_async, user)
    await db_async.refresh(first)
    await db_async.refresh(user)
    assert second.id != first.id
    assert (first.outcome, second.ended_at) == ("restored", None)
    assert not user.is_active
    assert await mails(db_async, "account-closure-restored:") == []
    assert len(await mails(db_async, "account-closure-closed:")) == 2
    entries = await db_async.execute(
        select(AuditEntry.action, AuditEntry.actor_user_id).where(
            AuditEntry.record_type == "account_closure",
            AuditEntry.record_id.in_([str(first.id), str(second.id)]),
        )
    )
    assert sorted(map(tuple, entries.all()), key=str) == sorted(
        [
            ("account_closed", user.id),
            ("account_restored", None),
            ("account_closed", user.id),
        ],
        key=str,
    )


async def test_a_restore_after_the_final_date_still_sends_its_mail(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    from src.auth import closures
    from src.notifications import usefulness

    user, admin = await make_user(db_async), await make_user(db_async)
    await close(async_client, user)
    await _due_in(db_async, user, -timedelta(minutes=5))
    await closures.restore(db_async, user_id=user.id, actor_id=admin.id)
    await db_async.commit()

    [mail] = await mails(db_async, "account-closure-restored:")
    until = usefulness.from_payload(mail.payload)
    assert until is not None
    assert until > utc_now() + timedelta(days=1)
