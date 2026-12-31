"""A closed account is shown to nobody and answered only through its mailbox (#5140)."""

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import closed_accounts
from src.auth.models import User
from src.email_config import email_settings
from src.email_layout import EmailCard
from src.events.exceptions import EventsNotFound
from src.events.service import people
from tests.auth.closure_support import AUTH, close
from tests.factories import make_user


@pytest.fixture
def answered(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    sent: list[str] = []

    async def _deliver(email: str, card: EmailCard) -> None:
        assert card.code is None
        sent.append(email)

    monkeypatch.setattr(closed_accounts, "_deliver", _deliver)
    monkeypatch.setattr(
        type(email_settings), "EMAILS_ENABLED", property(lambda _self: True)
    )
    return sent


@pytest.mark.parametrize("path", ["email-code/start", "password/recovery"])
async def test_a_sign_in_request_is_answered_by_mail_only(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    answered: list[str],
    path: str,
) -> None:
    user = await make_user(db_async)
    await close(async_client, user)
    known = await async_client.post(f"{AUTH}/{path}", json={"email": user.email})
    unknown = await async_client.post(
        f"{AUTH}/{path}", json={"email": "nobody@example.com"}
    )
    assert known.status_code == 200, known.text
    assert known.json() == unknown.json()
    assert answered == [user.email]


async def test_an_account_an_administrator_switched_off_gets_no_such_mail(
    async_client: httpx.AsyncClient, db_async: AsyncSession, answered: list[str]
) -> None:
    user = await make_user(db_async)
    user.is_active = False
    await db_async.commit()
    await async_client.post(f"{AUTH}/email-code/start", json={"email": user.email})
    assert answered == []


async def test_a_member_page_waits_for_the_restore(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    from src.auth import closures

    user = await make_user(db_async)
    user_id = user.id
    profile = await people.get_or_create_profile(db_async, user)
    handle = profile.handle
    await db_async.commit()
    await close(async_client, user)
    db_async.expire_all()

    with pytest.raises(EventsNotFound):
        await people._profile_by_handle(db_async, handle)
    chip = (await people._chips(db_async, [user_id]))[user_id]
    assert chip.display_name == "Member"
    assert chip.handle != handle

    await closures.restore(db_async, user_id=user_id)
    await db_async.commit()
    assert (await people._profile_by_handle(db_async, handle)).user_id == user_id
    assert (await db_async.get_one(User, user_id)).is_active
