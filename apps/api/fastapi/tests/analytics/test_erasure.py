"""A deleted account's PostHog record is queued, then erased (ADR-0075)."""

import uuid

import httpx
import pytest
from pydantic import SecretStr
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.analytics import erasure
from src.analytics.config import analytics_settings
from src.analytics.models import AccountErasure
from src.auth import service as auth_service
from src.utils.datetime import utc_now
from tests.factories import make_user

pytestmark = pytest.mark.asyncio


async def _queued(db: AsyncSession) -> set[uuid.UUID]:
    return set(await db.scalars(select(AccountErasure.user_id)))


@pytest.fixture(autouse=True)
async def _empty_queue(db_async: AsyncSession) -> None:
    await db_async.execute(delete(AccountErasure))
    await db_async.commit()


@pytest.fixture
def with_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        analytics_settings, "POSTHOG_PERSONAL_API_KEY", SecretStr("phx_test")
    )
    monkeypatch.setattr(analytics_settings, "POSTHOG_PROJECT_ID", "123")


def _posthog(
    monkeypatch: pytest.MonkeyPatch, status: int, body: str = "{}"
) -> list[httpx.Request]:
    seen: list[httpx.Request] = []

    def answer(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(status, text=body)

    client = httpx.AsyncClient
    monkeypatch.setattr(
        erasure.httpx,
        "AsyncClient",
        lambda **kwargs: client(transport=httpx.MockTransport(answer), **kwargs),
    )
    return seen


async def _queue(db: AsyncSession) -> uuid.UUID:
    user_id = uuid.uuid4()
    db.add(AccountErasure(user_id=user_id, requested_at=utc_now()))
    await db.commit()
    return user_id


async def test_deleting_an_account_queues_it(db_async: AsyncSession) -> None:
    gone = await make_user(db_async)
    user_id = gone.id
    await auth_service.delete_user(session=db_async, user=gone)
    assert user_id in await _queued(db_async)


async def test_nothing_is_sent_without_a_key(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(analytics_settings, "POSTHOG_PERSONAL_API_KEY", SecretStr(""))
    seen = _posthog(monkeypatch, 202)
    user_id = await _queue(db_async)
    assert await erasure.send_pending(db_async) == 0
    assert not seen
    assert await _queued(db_async) == {user_id}


@pytest.mark.usefixtures("with_key")
async def test_an_accepted_request_leaves_the_queue(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen = _posthog(monkeypatch, 202)
    user_id = await _queue(db_async)
    assert await erasure.send_pending(db_async) == 1
    await db_async.commit()
    assert await _queued(db_async) == set()
    (request,) = seen
    assert str(request.url) == (
        "https://us.posthog.com/api/projects/123/persons/bulk_delete/"
    )
    assert request.headers["Authorization"] == "Bearer phx_test"
    body = request.read().decode()
    assert str(user_id) in body
    assert '"delete_events":true' in body.replace(" ", "")
    assert "delete_recordings" not in body


@pytest.mark.usefixtures("with_key")
async def test_a_refused_request_stays_queued(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    _posthog(monkeypatch, 403)
    user_id = await _queue(db_async)
    with pytest.raises(erasure.ErasureRefused):
        await erasure.send_pending(db_async)
    assert await _queued(db_async) == {user_id}


@pytest.mark.usefixtures("with_key")
@pytest.mark.parametrize(
    "body", ['{"deletion_errors": [{"person_uuid": "x"}]}', "not json", "[]"]
)
async def test_a_202_that_reports_a_failure_stays_queued(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch, body: str
) -> None:
    _posthog(monkeypatch, 202, body)
    user_id = await _queue(db_async)
    with pytest.raises(erasure.ErasureRefused):
        await erasure.send_pending(db_async)
    assert await _queued(db_async) == {user_id}
