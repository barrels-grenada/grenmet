"""Per-account limits on storage uploads and signed links (#2346).

Starting an upload, completing one, asking for a file link and asking for a weather
image link are each limited per signed-in account, not per address: web hosts call
the API server-side, so every visitor of a host shares one address. Starting an
upload also reserves its declared size against a daily byte budget per account
(``src/storage/budget.py``), kept in an in-memory fakeredis here.
"""

import asyncio
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime
from typing import Any

import httpx
import pytest
from fakeredis import FakeAsyncRedis, FakeServer
from redis.exceptions import WatchError
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations.models import MembershipRole
from src.rate_limit import limiter
from src.storage import budget, uploads
from src.storage import service as storage
from src.storage.budget import DailyByteBudget
from src.storage.models import OrgUpload
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org
from tests.storage.test_uploads import FakeStore

UPLOADS = "/api/v1/storage/uploads"
FILES = "/api/v1/storage/files"
IMAGES = "/api/v1/wxwatch/images"


@pytest.fixture(autouse=True)
def store(monkeypatch: pytest.MonkeyPatch) -> Iterator[FakeStore]:
    fake = FakeStore()
    monkeypatch.setattr(storage, "storage_service", fake)
    return fake


@pytest.fixture
def limits_on(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setattr(limiter, "enabled", True)
    limiter.reset()
    yield
    limiter.reset()


@pytest.fixture
def small_budget(monkeypatch: pytest.MonkeyPatch) -> DailyByteBudget:
    fake = DailyByteBudget(
        redis_url=None,
        daily_bytes=3000,
        client=FakeAsyncRedis(decode_responses=True),
    )
    monkeypatch.setattr(budget, "upload_budget", fake)
    return fake


def _body(**over: Any) -> dict[str, Any]:
    return {
        "app": "events",
        "purpose": "organiser-logo",
        "content_type": "image/png",
        "size_bytes": 1000,
    } | over


async def _two_members(db: AsyncSession):
    alice = await make_user(db)
    bob = await make_user(db)
    org = await make_org(
        db,
        "Alpha",
        members=((alice, MembershipRole.MEMBER), (bob, MembershipRole.MEMBER)),
    )
    return alice, bob, org


def _per_minute(limit: str) -> int:
    count, _, period = limit.partition("/")
    assert period == "minute"
    return int(count)


# --- Requests per minute, per account ------------------------------------------


@pytest.mark.usefixtures("limits_on")
async def test_starting_uploads_is_limited_per_account(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    from src.storage import uploads_router

    alice, bob, org = await _two_members(db_async)
    allowed = _per_minute(uploads_router.UPLOAD_START_LIMIT)
    statuses = [
        (
            await async_client.post(
                UPLOADS, json=_body(), headers=headers_for(alice, org.id)
            )
        ).status_code
        for _ in range(allowed + 1)
    ]
    assert statuses[:allowed] == [201] * allowed
    assert statuses[allowed] == 429
    # Same connecting address as Alice: a per-address bucket would refuse Bob too.
    other = await async_client.post(
        UPLOADS, json=_body(), headers=headers_for(bob, org.id)
    )
    assert other.status_code == 201, other.text


@pytest.mark.usefixtures("limits_on")
async def test_completing_uploads_is_limited_per_account(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    from src.storage import uploads_router

    alice, bob, org = await _two_members(db_async)
    allowed = _per_minute(uploads_router.UPLOAD_COMPLETE_LIMIT)
    statuses = [
        (
            await async_client.post(
                f"{UPLOADS}/{uuid.uuid4()}/complete", headers=headers_for(alice, org.id)
            )
        ).status_code
        for _ in range(allowed + 1)
    ]
    assert statuses[:allowed] == [404] * allowed
    assert statuses[allowed] == 429
    other = await async_client.post(
        f"{UPLOADS}/{uuid.uuid4()}/complete", headers=headers_for(bob, org.id)
    )
    assert other.status_code == 404


@pytest.mark.usefixtures("limits_on")
async def test_file_links_are_limited_per_account(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    from src.storage import uploads_router

    alice, bob, org = await _two_members(db_async)
    allowed = _per_minute(uploads_router.FILE_LINK_LIMIT)
    statuses = [
        (
            await async_client.get(
                f"{FILES}/{uuid.uuid4()}", headers=headers_for(alice, org.id)
            )
        ).status_code
        for _ in range(allowed + 1)
    ]
    assert statuses[:allowed] == [404] * allowed
    assert statuses[allowed] == 429
    other = await async_client.get(
        f"{FILES}/{uuid.uuid4()}", headers=headers_for(bob, org.id)
    )
    assert other.status_code == 404


@pytest.mark.usefixtures("limits_on")
async def test_weather_image_links_are_counted_per_account(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    patch_limiter_hit: Any,
) -> None:
    """The limit is generous (600 a minute), so the store is asked which keys it
    counted and then made to refuse, instead of sending 600 requests."""
    from src.wxwatch import image_router

    assert _per_minute(image_router.IMAGE_LINK_LIMIT) == 600
    monkeypatch.setattr(
        storage.storage_service,
        "presigned_download_url",
        lambda _key, **_kwargs: "https://objects.example.test/signed",
    )
    alice = await make_user(db_async)
    keys: list[str] = []
    refuse = False

    def hit(*args: object, **_kwargs: object) -> bool:
        keys.append("/".join(str(part) for part in args[1:]))
        return not refuse

    patch_limiter_hit(hit)
    headers = headers_for(alice)
    for name in ("a.png", "b.png"):
        ok = await async_client.get(
            f"{IMAGES}/goes19/{name}", headers=headers, follow_redirects=False
        )
        assert ok.status_code == 307
    counted = [key for key in keys if f"account:{alice.id}" in key]
    # One bucket for every image path, not one per path.
    assert len(counted) == 2, keys
    assert counted[0] == counted[1]
    assert "goes19" not in counted[0]
    refuse = True
    refused = await async_client.get(
        f"{IMAGES}/goes19/c.png", headers=headers, follow_redirects=False
    )
    assert refused.status_code == 429


# --- Daily byte budget, per account ----------------------------------------------


async def test_budget_refuses_past_the_daily_bytes_and_counts_nothing_refused() -> None:
    client = FakeAsyncRedis(decode_responses=True)
    allowance = DailyByteBudget(redis_url=None, daily_bytes=3000, client=client)
    day = datetime(2026, 12, 2, 10, tzinfo=UTC)
    assert await allowance.reserve("alice", 2000, now=day)
    assert not await allowance.reserve("alice", 1500, now=day)
    # The refused 1500 was not counted, so 1000 still fits exactly.
    assert await allowance.reserve("alice", 1000, now=day)
    assert not await allowance.reserve("alice", 1, now=day)
    assert await client.get(allowance.key("alice", day)) == "3000"
    assert 0 < await client.ttl(allowance.key("alice", day)) <= budget.KEY_TTL_SECONDS


async def test_a_refused_reservation_never_writes_the_count() -> None:
    """Check and reserve are one step: a refusal changes nothing, so there is no
    leftover count to undo (and none left behind when an undo would fail)."""

    class NoUndoRedis(FakeAsyncRedis):
        async def decrby(self, *_args: Any, **_kwargs: Any) -> Any:
            raise ConnectionError("store down")

    client = NoUndoRedis(decode_responses=True)
    allowance = DailyByteBudget(redis_url=None, daily_bytes=3000, client=client)
    day = datetime(2026, 12, 2, 10, tzinfo=UTC)
    assert await allowance.reserve("alice", 2500, now=day)
    assert not await allowance.reserve("alice", 1000, now=day)
    assert await client.get(allowance.key("alice", day)) == "2500"
    assert await allowance.reserve("alice", 500, now=day)


async def test_concurrent_reservations_never_pass_the_budget() -> None:
    client = FakeAsyncRedis(decode_responses=True)
    allowance = DailyByteBudget(redis_url=None, daily_bytes=3000, client=client)
    day = datetime(2026, 12, 2, 10, tzinfo=UTC)
    results = await asyncio.gather(
        *(allowance.reserve("alice", 1000, now=day) for _ in range(10))
    )
    assert results.count(True) == 3
    assert await client.get(allowance.key("alice", day)) == "3000"


async def test_a_reservation_rechecks_when_the_count_moves_underneath_it() -> None:
    """Another request's write between this one's read and its commit is never
    lost or overrun: the commit is refused and the check runs on the new total."""
    server = FakeServer()
    other = FakeAsyncRedis(server=server, decode_responses=True)
    day = datetime(2026, 12, 2, 10, tzinfo=UTC)
    sneaked: list[bool] = []

    class RacedRedis(FakeAsyncRedis):
        def pipeline(self, *args: Any, **kwargs: Any) -> Any:
            pipe = super().pipeline(*args, **kwargs)
            real_get = pipe.get

            async def get(name: str) -> Any:
                value = await real_get(name)
                if not sneaked:
                    sneaked.append(True)
                    # A second writer, on its own connection, after this read.
                    await other.incrby(name, 2500)
                return value

            pipe.get = get
            return pipe

    client = RacedRedis(server=server, decode_responses=True)
    allowance = DailyByteBudget(redis_url=None, daily_bytes=3000, client=client)
    assert not await allowance.reserve("alice", 1000, now=day)
    assert sneaked == [True]
    assert await client.get(allowance.key("alice", day)) == "2500"


class _AlwaysContendedRedis(FakeAsyncRedis):
    """Every optimistic attempt loses: another request always changed the total."""

    def pipeline(self, *args: Any, **kwargs: Any) -> Any:
        pipe = super().pipeline(*args, **kwargs)

        async def watch(*_names: Any) -> None:
            raise WatchError("contended")

        pipe.watch = watch
        return pipe


async def test_exhausted_retries_still_refuse_an_upload_past_the_budget() -> None:
    """Concurrent starts that keep losing the optimistic race must not get through
    uncounted: the fallback counts unconditionally and undoes a refusal."""
    client = _AlwaysContendedRedis(decode_responses=True)
    allowance = DailyByteBudget(redis_url=None, daily_bytes=3000, client=client)
    day = datetime(2026, 12, 2, 10, tzinfo=UTC)
    await client.set(allowance.key("alice", day), 2500)
    assert not await allowance.reserve("alice", 1000, now=day)
    assert await client.get(allowance.key("alice", day)) == "2500"


async def test_exhausted_retries_within_the_budget_are_counted() -> None:
    client = _AlwaysContendedRedis(decode_responses=True)
    allowance = DailyByteBudget(redis_url=None, daily_bytes=3000, client=client)
    day = datetime(2026, 12, 2, 10, tzinfo=UTC)
    key = allowance.key("alice", day)
    assert await allowance.reserve("alice", 1000, now=day)
    assert await allowance.reserve("alice", 2000, now=day)
    assert await client.get(key) == "3000"
    assert 0 < await client.ttl(key) <= budget.KEY_TTL_SECONDS
    assert not await allowance.reserve("alice", 1, now=day)
    assert await client.get(key) == "3000"


async def test_budget_is_per_account_and_per_day() -> None:
    allowance = DailyByteBudget(
        redis_url=None, daily_bytes=1000, client=FakeAsyncRedis(decode_responses=True)
    )
    day = datetime(2026, 12, 2, 23, 59, tzinfo=UTC)
    next_day = datetime(2026, 12, 3, 0, 1, tzinfo=UTC)
    assert await allowance.reserve("alice", 1000, now=day)
    assert not await allowance.reserve("alice", 1, now=day)
    assert await allowance.reserve("bob", 1000, now=day)
    assert await allowance.reserve("alice", 1000, now=next_day)


async def test_budget_fails_open_when_the_store_fails() -> None:
    class BrokenRedis(FakeAsyncRedis):
        def pipeline(self, *_args: Any, **_kwargs: Any) -> Any:
            raise ConnectionError("store down")

    allowance = DailyByteBudget(
        redis_url=None, daily_bytes=1, client=BrokenRedis(decode_responses=True)
    )
    assert await allowance.reserve("alice", 10_000)


async def test_budget_is_off_at_zero_or_without_a_store() -> None:
    off = DailyByteBudget(
        redis_url=None, daily_bytes=0, client=FakeAsyncRedis(decode_responses=True)
    )
    assert await off.reserve("alice", 10**12)
    assert await DailyByteBudget(redis_url=None, daily_bytes=1).reserve("alice", 10)


@pytest.mark.usefixtures("small_budget")
async def test_an_upload_past_the_daily_budget_is_refused_and_records_nothing(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
) -> None:
    alice, bob, org = await _two_members(db_async)
    headers = headers_for(alice, org.id)
    for _ in range(3):
        response = await async_client.post(UPLOADS, json=_body(), headers=headers)
        assert response.status_code == 201, response.text
    refused = await async_client.post(UPLOADS, json=_body(), headers=headers)
    assert refused.status_code == 429
    assert refused.json()["code"] == "UPLOAD_DAILY_LIMIT"
    rows = await db_async.scalar(
        select(func.count())
        .select_from(OrgUpload)
        .where(OrgUpload.created_by_user_id == alice.id)
    )
    assert rows == 3
    # Another member of the same organisation has a budget of their own.
    other = await async_client.post(
        UPLOADS, json=_body(), headers=headers_for(bob, org.id)
    )
    assert other.status_code == 201, other.text


@pytest.mark.usefixtures("small_budget")
async def test_a_request_refused_for_another_reason_uses_no_budget(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
) -> None:
    alice, _bob, org = await _two_members(db_async)
    headers = headers_for(alice, org.id)
    too_big = await async_client.post(
        UPLOADS,
        json=_body(size_bytes=uploads.PURPOSES["organiser-logo"].max_bytes + 1),
        headers=headers,
    )
    assert too_big.status_code == 422
    ok = await async_client.post(UPLOADS, json=_body(size_bytes=3000), headers=headers)
    assert ok.status_code == 201, ok.text
