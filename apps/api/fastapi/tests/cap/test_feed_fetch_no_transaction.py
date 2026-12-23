"""A CAP feed or a document is fetched with no transaction open (#2842).

The worker reads the active feeds, then fetches each one; a manual import checks the
caller's right first. Both used to wait for the source with that transaction open.
"""

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap import service as cap_service
from src.cap.models import CapFeedImport
from src.db_io import assert_no_open_transaction
from tests.factories import make_user

FEED = "https://feeds.example.org/cap.rss"
RSS = (
    b'<?xml version="1.0"?><rss version="2.0"><channel><title>p</title></channel></rss>'
)


@pytest.fixture(autouse=True)
def _allow_test_hosts(monkeypatch: pytest.MonkeyPatch) -> None:
    async def allowed(_host: str) -> None:
        return None

    monkeypatch.setattr(cap_service, "ensure_public_host", allowed)


def _client(db: AsyncSession, seen: list[str]) -> httpx.AsyncClient:
    def handler(request: httpx.Request) -> httpx.Response:
        assert_no_open_transaction(db)
        seen.append(str(request.url))
        return httpx.Response(200, content=RSS)

    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


async def test_a_feed_is_fetched_with_no_transaction_open(
    db_async: AsyncSession,
) -> None:
    su = await make_user(db_async, superuser=True)
    feed = CapFeedImport(name="feed", url=FEED)
    db_async.add(feed)
    await db_async.commit()
    await db_async.execute(text("select 1"))  # the run's own reads leave one open
    assert db_async.in_transaction()
    seen: list[str] = []
    async with _client(db_async, seen) as client:
        await cap_service.ingest_feed(
            session=db_async, feed=feed, system_user=su, http_client=client
        )
    assert seen == [FEED]


async def test_a_manual_import_from_a_url_fetches_with_no_transaction_open(
    db_async: AsyncSession,
) -> None:
    su = await make_user(db_async, superuser=True)
    await db_async.execute(text("select 1"))
    assert db_async.in_transaction()
    seen: list[str] = []
    async with _client(db_async, seen) as client:
        with pytest.raises(Exception, match=r"."):  # the RSS is not a CAP alert
            await cap_service.import_alert(
                session=db_async,
                current_user=su,
                source="url",
                value="https://feeds.example.org/one.cap",
                http_client=client,
            )
    assert seen == ["https://feeds.example.org/one.cap"]
