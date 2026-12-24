"""Issue #2842: auth mail is never sent while a database transaction is open.

The fake senders record, from inside the send, whether the session the service used
had a transaction open, and the tests assert it after the call, so no connection or
row lock is held while the provider answers. The observation is never asserted inside
the send itself: the service turns any send error into VerificationDeliveryError, so an
AssertionError raised there would be swallowed and the test would pass falsely (#2866).
"""

import asyncio
from typing import Any

import pytest
from fakeredis import FakeAsyncRedis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.requests import Request

from src.auth import modern_service
from src.auth.lockout import LoginLockout
from src.auth.modern_models import AuthChallenge
from src.auth.modern_schemas import EmailRequest
from src.database import async_session_factory
from tests.factories import make_user

pytestmark = pytest.mark.usefixtures("production_delivery")


def _open_limit(prefix: str) -> LoginLockout:
    return LoginLockout(
        redis_url=None,
        max_attempts=100,
        lockout_seconds=60,
        window_seconds=60,
        client=FakeAsyncRedis(decode_responses=True),
        prefix=prefix,
    )


@pytest.fixture(autouse=True)
def _limits(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        modern_service, "password_setup_ip_limit", _open_limit("t-2842-ip")
    )
    monkeypatch.setattr(
        modern_service, "password_setup_send_limit", _open_limit("t-2842-send")
    )


def _request() -> Request:
    return Request(
        {
            "type": "http",
            "headers": [],
            "client": ("127.0.0.1", 1),
            "server": ("t", 80),
            "path": "/x",
        }
    )


async def _setup_links(db: AsyncSession, user_id: Any) -> list[str]:
    return list(
        (
            await db.scalars(
                select(AuthChallenge.token_hash)
                .where(
                    AuthChallenge.user_id == user_id,
                    AuthChallenge.purpose == "email",
                )
                .execution_options(populate_existing=True)
            )
        ).all()
    )


async def _older_link(db: AsyncSession, user: Any) -> str:
    token = await modern_service.issue(
        db, "email", user_id=user.id, data={"email": user.email}
    )
    await db.commit()
    return modern_service.digest(token)


async def test_an_administrators_resend_mails_with_no_transaction_open(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    user = await make_user(db_async)
    older = await _older_link(db_async, user)
    sent: list[str] = []
    open_during_send: list[bool] = []

    async with async_session_factory() as session:

        def send(**kwargs: Any) -> None:
            open_during_send.append(session.in_transaction())
            sent.append(kwargs["email_to"])

        monkeypatch.setattr(modern_service, "send_email", send)
        await modern_service.email_request(
            _request(), session, EmailRequest(email=user.email), await_delivery=True
        )

    assert open_during_send == [False]
    assert sent == [user.email]
    links = await _setup_links(db_async, user.id)
    assert len(links) == 1
    assert links != [older]


async def test_an_undelivered_resend_keeps_the_older_link(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    user = await make_user(db_async)
    older = await _older_link(db_async, user)
    open_during_send: list[bool] = []

    async with async_session_factory() as session:

        def broken(**_kwargs: Any) -> None:
            # Recorded, not asserted: an AssertionError here would become the
            # expected VerificationDeliveryError and hide an open transaction.
            open_during_send.append(session.in_transaction())
            raise RuntimeError("provider down")

        monkeypatch.setattr(modern_service, "send_email", broken)
        with pytest.raises(modern_service.VerificationDeliveryError):
            await modern_service.email_request(
                _request(),
                session,
                EmailRequest(email=user.email),
                await_delivery=True,
            )

    assert open_during_send == [False]
    assert await _setup_links(db_async, user.id) == [older]


async def test_a_resend_keeps_a_link_issued_while_it_was_sending(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """#2866: a delivered resend removes only the links that existed before it
    started. A link a concurrent request issued while this mail was being sent is
    newer than this one and must keep working."""
    user = await make_user(db_async)
    older = await _older_link(db_async, user)
    concurrent: list[str] = []

    async def issue_concurrently() -> None:
        async with async_session_factory() as other:
            token = await modern_service.issue(
                other, "email", user_id=user.id, data={"email": user.email}
            )
            await other.commit()
        concurrent.append(modern_service.digest(token))

    async with async_session_factory() as session:
        loop = asyncio.get_running_loop()

        def send(**_kwargs: Any) -> None:
            # The send runs on a worker thread; issue the concurrent link on the
            # event loop and wait for it, as a parallel request would.
            asyncio.run_coroutine_threadsafe(issue_concurrently(), loop).result(10)

        monkeypatch.setattr(modern_service, "send_email", send)
        await modern_service.email_request(
            _request(), session, EmailRequest(email=user.email), await_delivery=True
        )

    links = await _setup_links(db_async, user.id)
    assert older not in links
    assert len(concurrent) == 1
    assert concurrent[0] in links
    assert len(links) == 2
