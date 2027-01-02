"""Signing up again while one's account is closed keeps the list (#5140)."""

import uuid
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs, urlparse

import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import app_service, closures, modern_service, service, signed_jwt
from src.auth.closure_models import AccountClosure
from src.auth.models import User
from src.auth.modern_models import AuthChallenge
from src.exceptions import AppException
from src.notifications.models import OutboundEmail, OutboundEmailStatus
from src.subscriptions import service as subscriptions
from src.subscriptions.constants import (
    CAP_ALERTS_LIST_KEY,
    CONFIRM_PURPOSE,
    CONFIRMATION_TEMPLATE,
    UNSUBSCRIBE_PURPOSE,
)
from src.subscriptions.models import ListSubscription, SubscriptionStatus
from src.utils.datetime import utc_now
from src.utils.email_hash import hash_email
from tests.factories import make_user

PENDING = SubscriptionStatus.PENDING.value
CONFIRMED = SubscriptionStatus.CONFIRMED.value
UNSUBSCRIBED = SubscriptionStatus.UNSUBSCRIBED.value


async def _closed_reader(
    db: AsyncSession, status: str
) -> tuple[User, ListSubscription]:
    """An account closed an hour ago, on the warnings list since the day before."""
    user = await make_user(db)
    asked = utc_now() - timedelta(days=1)
    row = ListSubscription(
        list_key=CAP_ALERTS_LIST_KEY,
        email=user.email,
        email_hash=hash_email(user.email),
        status=status,
        created_at=asked,
        requested_at=asked,
        last_confirmation_sent_at=asked,
        confirmed_at=asked if status == CONFIRMED else None,
    )
    db.add(row)
    await closures.close(db, user_id=user.id, erase_business_contacts=False)
    await db.execute(
        update(AccountClosure)
        .where(AccountClosure.user_id == user.id)
        .values(closed_at=utc_now() - timedelta(hours=1))
    )
    await db.commit()
    return user, row


async def _sign_up(db: AsyncSession, email: str) -> None:
    await subscriptions.subscribe(session=db, list_key=CAP_ALERTS_LIST_KEY, email=email)


def _link(row_id: uuid.UUID) -> str:
    return subscriptions._make_token(
        subscription_id=row_id, purpose=CONFIRM_PURPOSE, ttl=timedelta(days=1)
    )


def _old_link(row_id: uuid.UUID, *, claim: bool = True) -> str:
    """The link of the first sign-up, from the day before; without the claim it was
    sent by the release before."""
    sent = datetime.now(UTC) - timedelta(days=1)
    return signed_jwt.sign(
        {
            "sub": str(row_id),
            "purpose": CONFIRM_PURPOSE,
            "typ": "subscription",
            "exp": sent + timedelta(days=7),
            **({"sent": sent.timestamp()} if claim else {}),
        }
    )


async def _confirm(db: AsyncSession, row: ListSubscription) -> str:
    return await subscriptions.confirm(session=db, token=_link(row.id))


async def _wipe(db: AsyncSession, user: User) -> None:
    await service.delete_user(session=db, user=user)


async def _stored(db: AsyncSession, row_id: uuid.UUID) -> ListSubscription | None:
    return await db.get(ListSubscription, row_id, populate_existing=True)


async def _confirmation_mails(db: AsyncSession, email: str) -> int:
    rows = await db.scalars(
        select(OutboundEmail.id).where(
            OutboundEmail.to_email == email,
            OutboundEmail.template == CONFIRMATION_TEMPLATE,
        )
    )
    return len(rows.all())


@pytest.mark.parametrize("status", [PENDING, CONFIRMED])
async def test_a_new_sign_up_outlives_the_deletion(
    db_async: AsyncSession, status: str
) -> None:
    user, row = await _closed_reader(db_async, status)
    email, row_id = user.email, row.id

    await _sign_up(db_async, email)
    assert await _confirmation_mails(db_async, email) == 1
    # The warnings somebody already gets do not wait for the new confirmation.
    stored = await _stored(db_async, row_id)
    assert stored is not None
    assert stored.status == status
    assert "result=confirmed" in await _confirm(db_async, row)
    await _wipe(db_async, user)

    stored = await _stored(db_async, row_id)
    assert stored is not None
    assert (stored.status, stored.email) == (CONFIRMED, email)


@pytest.mark.parametrize("status", [PENDING, CONFIRMED])
async def test_a_link_followed_after_the_deletion_still_works(
    db_async: AsyncSession, status: str
) -> None:
    user, row = await _closed_reader(db_async, status)
    email, row_id = user.email, row.id
    await _sign_up(db_async, email)
    await _wipe(db_async, user)

    stored = await _stored(db_async, row_id)
    assert stored is not None
    # Anybody can type an address: without the link nothing goes on.
    assert stored.status == PENDING
    assert "result=confirmed" in await _confirm(db_async, stored)
    stored = await _stored(db_async, row_id)
    assert stored is not None
    assert (stored.status, stored.email) == (CONFIRMED, email)


async def test_a_sign_up_waiting_at_the_closing_counts_once_confirmed(
    db_async: AsyncSession,
) -> None:
    user, row = await _closed_reader(db_async, PENDING)
    row_id = row.id
    await _confirm(db_async, row)
    await _wipe(db_async, user)
    stored = await _stored(db_async, row_id)
    assert stored is not None
    assert stored.status == CONFIRMED


async def test_a_mailbox_proved_by_a_code_counts_as_the_new_sign_up(
    db_async: AsyncSession,
) -> None:
    user, row = await _closed_reader(db_async, CONFIRMED)
    row_id = row.id
    await subscriptions.confirm_verified(
        db_async, list_key=CAP_ALERTS_LIST_KEY, email=user.email
    )
    await db_async.commit()
    await _wipe(db_async, user)
    stored = await _stored(db_async, row_id)
    assert stored is not None
    assert stored.status == CONFIRMED


async def test_without_a_new_sign_up_the_deletion_ends_it(
    db_async: AsyncSession,
) -> None:
    user, row = await _closed_reader(db_async, CONFIRMED)
    row_id = row.id
    await _wipe(db_async, user)
    stored = await _stored(db_async, row_id)
    assert stored is not None
    assert (stored.status, stored.email) == (UNSUBSCRIBED, None)


async def test_a_second_sign_up_sends_no_second_mail(db_async: AsyncSession) -> None:
    user, _ = await _closed_reader(db_async, CONFIRMED)
    await _sign_up(db_async, user.email)
    await _sign_up(db_async, user.email)
    assert await _confirmation_mails(db_async, user.email) == 1


async def test_a_reader_with_an_open_account_gets_no_mail(
    db_async: AsyncSession,
) -> None:
    user, _ = await _closed_reader(db_async, CONFIRMED)
    await closures.restore(db_async, user_id=user.id)
    await db_async.commit()
    await _sign_up(db_async, user.email)
    assert await _confirmation_mails(db_async, user.email) == 0


@pytest.mark.parametrize("claim", [True, False])
@pytest.mark.parametrize("again", [True, False])
async def test_an_old_link_is_no_new_sign_up(
    db_async: AsyncSession, claim: bool, again: bool
) -> None:
    """Somebody on the list opens the link of their first sign-up once more, also when
    somebody typed the address again since."""
    user, row = await _closed_reader(db_async, CONFIRMED)
    email, row_id = user.email, row.id
    old = _old_link(row_id, claim=claim)
    if again:
        await _sign_up(db_async, email)
    assert "result=confirmed" in await subscriptions.confirm(
        session=db_async, token=old
    )
    await _wipe(db_async, user)
    stored = await _stored(db_async, row_id)
    assert stored is not None
    assert stored.status == (PENDING if again else UNSUBSCRIBED)
    # Nor after the deletion, while the new link waits.
    assert "result=confirmed" not in await subscriptions.confirm(
        session=db_async, token=old
    )
    stored = await _stored(db_async, row_id)
    assert stored is not None
    assert stored.status != CONFIRMED


async def _newsletter_link(db: AsyncSession, email: str, asked: datetime) -> str:
    token = uuid.uuid4().hex
    db.add(
        AuthChallenge(
            token_hash=modern_service.digest(token),
            purpose=app_service.NEWSLETTER_PURPOSE,
            expires_at=asked + timedelta(hours=app_service.NEWSLETTER_LINK_HOURS),
            data={"email": email},
        )
    )
    await db.commit()
    return token


async def test_only_a_newsletter_link_from_after_the_closing_outlives_the_deletion(
    db_async: AsyncSession,
) -> None:
    user, _ = await _closed_reader(db_async, CONFIRMED)
    email = user.email
    before = await _newsletter_link(db_async, email, utc_now() - timedelta(hours=2))
    after = await _newsletter_link(db_async, email, utc_now())
    await _wipe(db_async, user)

    with pytest.raises(AppException):
        await app_service._newsletter_row(db_async, before)
    assert (await app_service._newsletter_row(db_async, after)).data == {"email": email}


@pytest.mark.parametrize("status", [PENDING, CONFIRMED, None])
async def test_the_mail_of_a_new_sign_up_outlives_the_deletion(
    db_async: AsyncSession, status: str | None
) -> None:
    user, row = await _closed_reader(db_async, status or CONFIRMED)
    email = user.email
    if status is None:  # not on the list before
        await db_async.delete(row)
        await db_async.commit()
    await _sign_up(db_async, email)
    await _wipe(db_async, user)
    mail = (
        await db_async.scalars(
            select(OutboundEmail).where(OutboundEmail.to_email == email)
        )
    ).all()
    assert [(m.template, m.status) for m in mail] == [
        (CONFIRMATION_TEMPLATE, OutboundEmailStatus.PENDING.value)
    ]
    assert mail[0].props["confirmLink"]


async def test_the_unsubscribe_link_of_the_confirmation_mail_still_works_afterwards(
    db_async: AsyncSession,
) -> None:
    user, row = await _closed_reader(db_async, CONFIRMED)
    email, row_id = user.email, row.id
    await _sign_up(db_async, email)
    mail = await db_async.scalar(
        select(OutboundEmail).where(
            OutboundEmail.to_email == email,
            OutboundEmail.template == CONFIRMATION_TEMPLATE,
        )
    )
    assert mail is not None
    links = {
        name: parse_qs(urlparse(mail.props[name]).query)["token"][0]
        for name in ("confirmLink", "unsubscribeLink")
    }

    await subscriptions.confirm(session=db_async, token=links["confirmLink"])

    assert await subscriptions.unsubscribe(
        session=db_async, token=links["unsubscribeLink"]
    )
    stored = await _stored(db_async, row_id)
    assert stored is not None
    assert stored.status == UNSUBSCRIBED


async def test_an_undated_link_is_dead_after_a_closing_and_a_new_sign_up(
    db_async: AsyncSession,
) -> None:
    user, row = await _closed_reader(db_async, CONFIRMED)
    email, row_id = user.email, row.id
    undated = signed_jwt.sign(
        {"sub": str(row_id), "purpose": UNSUBSCRIBE_PURPOSE, "typ": "subscription"}
    )
    assert await subscriptions.unsubscribe_context(session=db_async, token=undated)

    await _sign_up(db_async, email)
    stored = await _stored(db_async, row_id)
    assert stored is not None
    await _confirm(db_async, stored)

    assert not await subscriptions.unsubscribe(session=db_async, token=undated)
