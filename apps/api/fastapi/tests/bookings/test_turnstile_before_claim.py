"""Cloudflare is asked before the idempotency claim, never inside it (#2842).

The two routes that create something under ``run_idempotent`` (a public booking and a
business sign-up) used to ask Cloudflare from the handler, with the claim row, the
account locks and a connection held for the whole answer. Now: a key that already has
its answer replays without asking; otherwise Cloudflare is asked first, with the
request's session released, and the handler only judges the answer. The fake Cloudflare
here looks at the request's own session at the moment the request arrives.
"""

import asyncio
import contextlib
import uuid
from collections.abc import AsyncGenerator, Awaitable, Callable
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src import turnstile
from src.bookings import public, signup
from src.bookings import router as bookings_router
from src.bookings.models import Booking
from src.idempotency import IdempotencyKey
from src.organisations.models import PlatformOrganisation
from tests.bookings.test_public_bookings import _book, _slots, _studio
from tests.bookings.test_self_signup import (  # noqa: F401 - fixtures
    _body,
    _member,
    _post,
    plan_seed,
    signup_on,
)

pytestmark = pytest.mark.usefixtures("signup_on")


class Cloudflare:
    """A fake siteverify. ``verdicts`` decides each answer in order (the last one
    repeats); ``open_at_request`` is whether the caller's session had a transaction
    open when the request arrived (None: the caller passed no session)."""

    def __init__(self, *verdicts: bool) -> None:
        self.verdicts = list(verdicts)
        self.calls = 0
        self.sessions: list[AsyncSession | None] = []
        self.open_at_request: list[bool | None] = []
        self.second_asked = asyncio.Event()

    async def handler(self, _request: httpx.Request) -> httpx.Response:
        session = self.sessions[-1] if self.sessions else None
        self.open_at_request.append(
            None if session is None else session.in_transaction()
        )
        verdict = self.verdicts[min(self.calls, len(self.verdicts) - 1)]
        self.calls += 1
        if self.calls >= 2:
            self.second_asked.set()
        return httpx.Response(200, json={"success": verdict})


@pytest.fixture
def cloudflare_on(monkeypatch: pytest.MonkeyPatch) -> Callable[..., Cloudflare]:
    monkeypatch.setattr(turnstile.turnstile_settings, "TURNSTILE_ENABLED", True)
    monkeypatch.setattr(turnstile.turnstile_settings, "TURNSTILE_SECRET_KEY", "s3cret")

    def install(*verdicts: bool) -> Cloudflare:
        fake = Cloudflare(*verdicts)
        real_check = turnstile.check_turnstile

        async def spy(*args: Any, **kwargs: Any) -> Any:
            fake.sessions.append(kwargs.get("session"))
            return await real_check(*args, **kwargs)

        monkeypatch.setattr(bookings_router, "check_turnstile", spy)
        monkeypatch.setattr(turnstile, "_transport", httpx.MockTransport(fake.handler))
        return fake

    return install


async def _claims(db: AsyncSession) -> int:
    db.expire_all()
    return int(await db.scalar(select(func.count(IdempotencyKey.id))) or 0)


async def _bookings(db: AsyncSession) -> int:
    db.expire_all()
    return int(await db.scalar(select(func.count(Booking.id))) or 0)


async def _businesses(db: AsyncSession) -> int:
    db.expire_all()
    return int(await db.scalar(select(func.count(PlatformOrganisation.id))) or 0)


# --- a public booking -----------------------------------------------------------------


async def test_a_booking_asks_cloudflare_with_no_transaction_open(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    cloudflare_on: Callable[..., Cloudflare],
) -> None:
    studio = await _studio(db_async, async_client)
    slot = (await _slots(async_client, studio))[0]
    fake = cloudflare_on(True)
    response = await _book(async_client, studio, slot, turnstile_token="once")
    assert response.status_code == 201, response.text
    assert fake.open_at_request == [False]


async def test_a_retry_after_a_lost_answer_is_replayed_without_asking(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    cloudflare_on: Callable[..., Cloudflare],
) -> None:
    studio = await _studio(db_async, async_client)
    slot = (await _slots(async_client, studio))[0]
    fake = cloudflare_on(True, False)
    key, email = uuid.uuid4().hex, f"ada-{uuid.uuid4().hex[:8]}@example.com"
    first = await _book(
        async_client, studio, slot, key=key, customer_email=email, turnstile_token="a"
    )
    replay = await _book(
        async_client, studio, slot, key=key, customer_email=email, turnstile_token="b"
    )
    assert first.status_code == 201, first.text
    assert replay.status_code == 201
    assert replay.headers["Idempotency-Replayed"] == "true"
    assert replay.json() == first.json()
    assert fake.calls == 1


async def test_the_same_key_with_another_request_is_refused_without_asking(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    cloudflare_on: Callable[..., Cloudflare],
) -> None:
    studio = await _studio(db_async, async_client)
    slots = await _slots(async_client, studio)
    fake = cloudflare_on(True, True)
    key = uuid.uuid4().hex
    first = await _book(async_client, studio, slots[0], key=key, turnstile_token="a")
    other = await _book(async_client, studio, slots[1], key=key, turnstile_token="b")
    assert first.status_code == 201, first.text
    assert other.status_code == 409
    assert fake.calls == 1


@contextlib.asynccontextmanager
async def _held_first_run(
    monkeypatch: pytest.MonkeyPatch, module: Any, name: str
) -> AsyncGenerator[tuple[asyncio.Event, asyncio.Event]]:
    """Make the first call of ``module.name`` stop part-way (claim held, answer not yet
    stored) until ``release`` is set. Yields (``reached``, ``release``)."""
    reached, release = asyncio.Event(), asyncio.Event()
    real = getattr(module, name)
    first = True

    async def held(*args: Any, **kwargs: Any) -> Any:
        nonlocal first
        if first:
            first = False
            reached.set()
            async with asyncio.timeout(15):
                await release.wait()
        return await real(*args, **kwargs)

    monkeypatch.setattr(module, name, held)
    try:
        yield reached, release
    finally:
        release.set()


async def _both_at_once(
    start_first: Callable[[], Awaitable[httpx.Response]],
    start_second: Callable[[], Awaitable[httpx.Response]],
    *,
    reached: asyncio.Event,
    release: asyncio.Event,
    second_asked: asyncio.Event,
) -> tuple[httpx.Response, httpx.Response]:
    first = asyncio.create_task(start_first())
    try:
        async with asyncio.timeout(15):
            await reached.wait()
        second = asyncio.create_task(start_second())
        try:
            # The second request gets as far as Cloudflare, whose answer is "refused"
            # (the first one used the token). It must not be waiting behind the claim.
            async with asyncio.timeout(15):
                await second_asked.wait()
            release.set()
            return await first, await second
        finally:
            second.cancel()
    finally:
        release.set()
        first.cancel()


async def test_two_at_the_same_moment_give_one_booking_and_one_answer(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    cloudflare_on: Callable[..., Cloudflare],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    studio = await _studio(db_async, async_client)
    slot = (await _slots(async_client, studio))[0]
    # The token is good once: the first ask passes, the second is refused.
    fake = cloudflare_on(True, False)
    key, email = uuid.uuid4().hex, f"ada-{uuid.uuid4().hex[:8]}@example.com"

    def send() -> Awaitable[httpx.Response]:
        return _book(
            async_client,
            studio,
            slot,
            key=key,
            customer_email=email,
            turnstile_token="same-token",
        )

    async with _held_first_run(monkeypatch, public, "create_booking") as (
        reached,
        release,
    ):
        first, second = await _both_at_once(
            send, send, reached=reached, release=release, second_asked=fake.second_asked
        )

    assert first.status_code == 201, first.text
    assert second.status_code == 201, second.text
    assert second.headers["Idempotency-Replayed"] == "true"
    assert second.json() == first.json()
    assert fake.calls == 2
    assert await _bookings(db_async) == 1


async def test_a_refused_token_stores_no_booking_and_frees_the_key(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    cloudflare_on: Callable[..., Cloudflare],
) -> None:
    studio = await _studio(db_async, async_client)
    slot = (await _slots(async_client, studio))[0]
    cloudflare_on(False, True)
    key, email = uuid.uuid4().hex, f"ada-{uuid.uuid4().hex[:8]}@example.com"
    refused = await _book(
        async_client, studio, slot, key=key, customer_email=email, turnstile_token="x"
    )
    assert refused.status_code == 400
    assert await _claims(db_async) == 0
    assert await _bookings(db_async) == 0
    retried = await _book(
        async_client, studio, slot, key=key, customer_email=email, turnstile_token="y"
    )
    assert retried.status_code == 201, retried.text
    assert await _bookings(db_async) == 1


async def test_cloudflare_out_of_reach_still_asks_for_a_proof_on_a_booking(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    cloudflare_on: Callable[..., Cloudflare],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    studio = await _studio(db_async, async_client)
    slot = (await _slots(async_client, studio))[0]
    cloudflare_on(True)

    def unreachable(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("Cloudflare unreachable", request=request)

    monkeypatch.setattr(turnstile, "_transport", httpx.MockTransport(unreachable))
    response = await _book(async_client, studio, slot, turnstile_token="x")
    assert response.status_code == 503, response.text
    assert await _claims(db_async) == 0
    assert await _bookings(db_async) == 0


# --- a business sign-up ---------------------------------------------------------------


async def test_a_sign_up_asks_cloudflare_with_no_transaction_open(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    cloudflare_on: Callable[..., Cloudflare],
) -> None:
    _, headers = await _member(db_async)
    fake = cloudflare_on(True)
    response = await _post(async_client, headers, _body(turnstile_token="once"))
    assert response.status_code == 201, response.text
    assert fake.open_at_request == [False]


async def test_a_sign_up_retry_is_replayed_without_asking(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    cloudflare_on: Callable[..., Cloudflare],
) -> None:
    _, headers = await _member(db_async)
    fake = cloudflare_on(True, False)
    key = uuid.uuid4().hex
    first = await _post(async_client, headers, _body(turnstile_token="a"), key=key)
    replay = await _post(async_client, headers, _body(turnstile_token="b"), key=key)
    assert first.status_code == 201, first.text
    assert replay.status_code == 201
    assert replay.headers["Idempotency-Replayed"] == "true"
    assert replay.json() == first.json()
    assert fake.calls == 1


async def test_two_sign_ups_at_the_same_moment_make_one_business(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    cloudflare_on: Callable[..., Cloudflare],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, headers = await _member(db_async)
    fake = cloudflare_on(True, False)
    key = uuid.uuid4().hex
    before = await _businesses(db_async)

    def send() -> Awaitable[httpx.Response]:
        return _post(
            async_client, headers, _body(turnstile_token="same-token"), key=key
        )

    async with _held_first_run(monkeypatch, signup, "create_business") as (
        reached,
        release,
    ):
        first, second = await _both_at_once(
            send, send, reached=reached, release=release, second_asked=fake.second_asked
        )

    assert first.status_code == 201, first.text
    assert second.status_code == 201, second.text
    assert second.headers["Idempotency-Replayed"] == "true"
    assert second.json() == first.json()
    assert await _businesses(db_async) == before + 1


async def test_a_refused_sign_up_token_stores_nothing_and_frees_the_key(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    cloudflare_on: Callable[..., Cloudflare],
) -> None:
    _, headers = await _member(db_async)
    cloudflare_on(False, True)
    key = uuid.uuid4().hex
    before = await _businesses(db_async)
    refused = await _post(async_client, headers, _body(turnstile_token="x"), key=key)
    assert refused.status_code == 400
    assert await _claims(db_async) == 0
    assert await _businesses(db_async) == before
    retried = await _post(async_client, headers, _body(turnstile_token="y"), key=key)
    assert retried.status_code == 201, retried.text
    assert await _businesses(db_async) == before + 1


async def test_cloudflare_out_of_reach_refuses_a_sign_up_and_stores_nothing(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    cloudflare_on: Callable[..., Cloudflare],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, headers = await _member(db_async)
    cloudflare_on(True)

    def unreachable(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("Cloudflare unreachable", request=request)

    monkeypatch.setattr(turnstile, "_transport", httpx.MockTransport(unreachable))
    before = await _businesses(db_async)
    response = await _post(async_client, headers, _body(turnstile_token="x"))
    assert response.status_code == 400, response.text
    assert await _claims(db_async) == 0
    assert await _businesses(db_async) == before


async def test_an_ended_sign_in_leaves_no_claim_behind_when_the_booking_fails(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    cloudflare_on: Callable[..., Cloudflare],
) -> None:
    """Resolving the account revokes an ended session and commits. That must happen
    before the claim, or the claim is committed without an answer and every retry with
    the key is told 'still being processed' for a day (#2842)."""
    from datetime import timedelta

    from src.auth import service as auth_service
    from src.auth.models import Session as LoginSession
    from src.utils.datetime import utc_now
    from tests.factories import make_user

    studio = await _studio(db_async, async_client)
    cloudflare_on(True)
    person = await make_user(db_async)
    login, _ = await auth_service.create_session(
        session=db_async,
        user=person,
        client_type="web",
        app_name="bookings",
        enforce_approval=False,
    )
    token, _ = auth_service.issue_access_token_for_user(
        user=person,
        expires_delta=auth_service.get_session_access_token_expires_delta(),
        db_session=login,
    )
    login.expires_at = utc_now() - timedelta(minutes=1)
    db_async.add(login)
    await db_async.commit()
    assert isinstance(login, LoginSession)

    response = await async_client.post(
        f"/api/v1/bookings/public/{studio.slug}/bookings",
        headers={
            "Idempotency-Key": uuid.uuid4().hex,
            "Authorization": f"Bearer {token}",
        },
        json={
            "service_id": studio.service_id,
            "starts_at": "2000-01-01T10:00:00Z",  # no such slot: the booking fails
            "customer_name": "Ada Lovelace",
            "customer_email": f"ada-{uuid.uuid4().hex[:8]}@example.com",
            "customer_phone": "+1 473 555 0100",
            "turnstile_token": "t",
        },
    )
    assert response.status_code >= 400, response.text
    assert await _claims(db_async) == 0
