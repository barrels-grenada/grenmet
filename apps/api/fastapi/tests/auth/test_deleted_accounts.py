"""An app with its own copy of our accounts can learn which are deleted (#1986)."""

import uuid

import httpx
import pytest
from pydantic import SecretStr
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import service
from src.auth.config import auth_settings
from tests.factories import make_user

SECRET = "cms-test-secret"
CMS = "/api/v1/auth/apps/cms/deleted-accounts/check"


@pytest.fixture(autouse=True)
def cms_secret(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(auth_settings, "CMS_SSO_CLIENT_SECRET", SecretStr(SECRET))


async def _ask(
    client: httpx.AsyncClient,
    *account_ids: uuid.UUID,
    secret: str = SECRET,
    path: str = CMS,
) -> httpx.Response:
    return await client.post(
        path,
        json={
            "client_secret": secret,
            "account_ids": [str(account_id) for account_id in account_ids],
        },
    )


async def test_an_app_learns_which_of_its_accounts_are_deleted(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    gone, stays, switched_off = [await make_user(db_async) for _ in range(3)]
    switched_off.is_active = False
    await db_async.commit()
    asked = [stays.id, gone.id, switched_off.id]
    before = await _ask(async_client, *asked)
    assert before.json() == {"deleted": []}

    await service.delete_user(session=db_async, user=gone)
    await db_async.commit()

    after = await _ask(async_client, *asked)
    assert after.status_code == 200, after.text
    # Only the id, and never for an account that is only switched off.
    assert after.json() == {"deleted": [str(gone.id)]}


async def test_an_unknown_account_is_not_called_deleted(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """An app that talks to the wrong server must not clear the people it knows."""
    _ = db_async
    answer = await _ask(async_client, uuid.uuid4())
    assert answer.json() == {"deleted": []}


@pytest.mark.parametrize(
    ("path", "secret"),
    [
        (CMS, "another-secret"),
        # A phone app has no secret, so nobody can ask in its name, not even with none.
        ("/api/v1/auth/apps/salesbus/deleted-accounts/check", "x"),
    ],
)
async def test_only_the_app_itself_is_answered(
    async_client: httpx.AsyncClient, db_async: AsyncSession, path: str, secret: str
) -> None:
    gone = await make_user(db_async)
    await service.delete_user(session=db_async, user=gone)
    await db_async.commit()
    answer = await _ask(async_client, gone.id, secret=secret, path=path)
    assert answer.status_code == 401
    assert str(gone.id) not in answer.text


async def test_an_app_that_keeps_no_copy_is_refused_with_its_own_secret(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Only the CMS has a reason to ask; Events must not learn who left Barrels."""
    monkeypatch.setattr(auth_settings, "EVENTS_SSO_CLIENT_SECRET", SecretStr("own"))
    gone = await make_user(db_async)
    await service.delete_user(session=db_async, user=gone)
    await db_async.commit()
    answer = await _ask(
        async_client,
        gone.id,
        secret="own",
        path="/api/v1/auth/apps/events/deleted-accounts/check",
    )
    assert answer.status_code == 403
    assert str(gone.id) not in answer.text


async def test_an_app_that_is_not_set_up_is_refused(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _ = db_async
    monkeypatch.setattr(auth_settings, "CMS_SSO_CLIENT_SECRET", SecretStr(""))
    answer = await _ask(async_client, uuid.uuid4(), secret="anything")
    assert answer.status_code == 401


@pytest.mark.parametrize("count", [0, 501])
async def test_one_request_asks_about_a_bounded_number(
    async_client: httpx.AsyncClient, db_async: AsyncSession, count: int
) -> None:
    _ = db_async
    answer = await _ask(async_client, *(uuid.uuid4() for _ in range(count)))
    assert answer.status_code == 422
