"""A look at a feed counts as complete only when no entry was missed for a reason that may
pass (``import_feed``). Otherwise the old etag stays: the next look reads the feed again
instead of getting a 304, and the warning that was missed is there."""

import socket
from typing import Any

import httpx
import pytest
from sqlalchemy import select, update
from sqlalchemy.exc import DataError, DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import (
    AsyncConnection,
    AsyncSession,
    create_async_engine,
)

from src.cap import service as cap_service
from src.cap import validation
from src.cap.models import CapFeedImport, CapIntegrationStatus
from src.database import async_engine, async_session_factory
from tests.cap.test_feeds import _ENTRY_XML, FEED_URL, _feed_handler, _feed_row, _rss
from tests.factories import make_user

GOOD = "https://feeds.test/FEED-GOOD.xml"
OTHER = "https://entries.test/FEED-OTHER.xml"
BODIES = {
    GOOD: _ENTRY_XML.replace(b"FEED-001", b"FEED-GOOD"),
    OTHER: _ENTRY_XML.replace(b"FEED-001", b"FEED-OTHER"),
}


@pytest.fixture(autouse=True)
def _allow_test_hosts(monkeypatch: pytest.MonkeyPatch) -> None:
    async def allowed(_host: str) -> None:
        return None

    monkeypatch.setattr(cap_service, "ensure_public_host", allowed)


async def _look(
    db: AsyncSession, transport: httpx.MockTransport
) -> tuple[dict[str, int], str | None]:
    """One look at a feed whose etag was "old": what it did, and the etag it kept."""
    superuser = await make_user(db, superuser=True)
    feed = await _feed_row(db)
    feed.last_etag = "old"
    await db.commit()
    async with httpx.AsyncClient(transport=transport) as client:
        result = await cap_service.import_feed(
            session=db, feed=feed, system_user=superuser, http_client=client
        )
    await db.rollback()
    etag = await db.scalar(
        select(CapFeedImport.last_etag).where(CapFeedImport.id == feed.id)
    )
    return result, etag


async def test_an_entry_that_got_no_connection_is_there_after_the_next_look(
    db_async: AsyncSession,
) -> None:
    """Each entry takes a database connection of its own after its fetch. Here the pool has
    one, and somebody else takes it while the second entry is fetched."""
    superuser = await make_user(db_async, superuser=True)
    feed = await _feed_row(db_async)
    names = ["FEED-BEFORE", "FEED-MISSED", "FEED-AFTER"]
    bodies = {
        f"https://feeds.test/{name}.xml": _ENTRY_XML.replace(b"FEED-001", name.encode())
        for name in names
    }
    pool_of_one = create_async_engine(
        async_engine.url, pool_size=1, max_overflow=0, pool_timeout=0.2
    )
    taken: list[AsyncConnection] = []
    looks: list[dict[str, int]] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url == FEED_URL:
            if request.headers.get("if-none-match") == "new":
                return httpx.Response(304)
            return httpx.Response(
                200, content=_rss(list(bodies)), headers={"etag": "new"}
            )
        if "MISSED" in url and not looks:
            taken.append(await pool_of_one.connect())
        if "AFTER" in url and taken:
            await taken.pop().close()
        return httpx.Response(200, content=bodies[url])

    try:
        async with (
            AsyncSession(
                pool_of_one, expire_on_commit=False, autoflush=False
            ) as session,
            httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client,
        ):
            for _ in range(2):
                row = await session.get(CapFeedImport, feed.id, populate_existing=True)
                assert row is not None
                looks.append(
                    await cap_service.import_feed(
                        session=session,
                        feed=row,
                        system_user=superuser,
                        http_client=client,
                    )
                )
    finally:
        await pool_of_one.dispose()

    assert looks == [{"created": 2, "skipped": 1}, {"created": 1, "skipped": 2}]


@pytest.mark.parametrize(
    ("problem", "etag"),
    [
        pytest.param(ConnectionRefusedError(), "old", id="no database"),
        pytest.param(
            DBAPIError("INSERT", None, Exception("the database system is starting up")),
            "old",
            id="database starting",
        ),
        pytest.param(RuntimeError("a fault of ours"), "old", id="our fault"),
        pytest.param(ValueError("not a shape"), "new", id="refused by Python"),
        pytest.param(
            DataError("INSERT", None, Exception("too long")), "new", id="a bad value"
        ),
        pytest.param(
            IntegrityError("INSERT", None, Exception("there already")),
            "new",
            id="a conflict",
        ),
    ],
)
async def test_the_new_etag_is_kept_only_when_the_entry_is_at_fault(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    problem: Exception,
    etag: str,
) -> None:
    import_entry = cap_service._import_entry

    async def fails_for_one(**parts: Any) -> None:
        if parts["payload"].identifier == "FEED-OTHER":
            raise problem
        await import_entry(**parts)

    monkeypatch.setattr(cap_service, "_import_entry", fails_for_one)
    result, kept = await _look(
        db_async, _feed_handler([OTHER, GOOD], BODIES, etag="new")
    )
    assert result == {"created": 1, "skipped": 1}
    assert kept == etag


async def test_a_number_too_large_for_its_column_is_the_entry_s_own_fault(
    db_async: AsyncSession,
) -> None:
    """The driver refuses it before the database sees it, with an error that looks like one
    of the connection. The feed must not be read again every five minutes for it."""
    resource = (
        b"<resource><resourceDesc>Map</resourceDesc><mimeType>image/png</mimeType>"
        b"<size>3000000000</size></resource></info>"
    )
    bodies = {**BODIES, OTHER: BODIES[OTHER].replace(b"</info>", resource)}
    result, kept = await _look(
        db_async, _feed_handler([OTHER, GOOD], bodies, etag="new")
    )
    assert result == {"created": 1, "skipped": 1}
    assert kept == "new"


@pytest.mark.parametrize(
    ("answer", "etag"),
    [
        pytest.param(httpx.Response(503), "old", id="server error"),
        pytest.param(httpx.Response(429), "old", id="too many requests"),
        pytest.param(httpx.ReadTimeout("slow"), "old", id="no answer in time"),
        pytest.param(httpx.ConnectError("refused"), "old", id="no connection"),
        pytest.param(httpx.Response(404), "new", id="not found"),
        pytest.param(
            httpx.Response(302, headers={"location": GOOD}), "new", id="moved"
        ),
    ],
)
async def test_an_entry_whose_source_did_not_answer_is_asked_again(
    db_async: AsyncSession, answer: httpx.Response | Exception, etag: str
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if url == FEED_URL:
            return httpx.Response(
                200, content=_rss([OTHER, GOOD]), headers={"etag": "new"}
            )
        if url == GOOD:
            return httpx.Response(200, content=BODIES[GOOD])
        if isinstance(answer, Exception):
            raise answer
        return answer

    result, kept = await _look(db_async, httpx.MockTransport(handler))
    assert result == {"created": 1, "skipped": 1}
    assert kept == etag


@pytest.mark.parametrize(
    ("reason", "etag"), [(socket.EAI_AGAIN, "old"), (socket.EAI_NONAME, "new")]
)
async def test_an_entry_whose_name_server_is_down_is_asked_again(
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    reason: int,
    etag: str,
) -> None:
    """A name that does not exist is another matter: that stays so."""

    async def lookup(host: str) -> str | None:
        return await validation.ensure_public_host(host) if "entries" in host else None

    look_up = socket.getaddrinfo

    def no_answer(host: str, *args: Any, **kwargs: Any) -> Any:
        # Only for the entry: a new database connection asks for its host here as well.
        if host != "entries.test":
            return look_up(host, *args, **kwargs)
        raise socket.gaierror(reason, "no answer")

    monkeypatch.setattr(cap_service, "ensure_public_host", lookup)
    monkeypatch.setattr(validation.socket, "getaddrinfo", no_answer)
    result, kept = await _look(
        db_async, _feed_handler([OTHER, GOOD], BODIES, etag="new")
    )
    assert result == {"created": 1, "skipped": 1}
    assert kept == etag


async def test_a_feed_switched_off_during_the_run_is_not_fetched(
    db_async: AsyncSession,
) -> None:
    """Somebody switches the second feed off and gives it another address while the first
    one is read: neither of its addresses is asked."""
    await make_user(db_async, superuser=True)
    db_async.add_all(
        CapFeedImport(name=url, url=url, status=CapIntegrationStatus.ACTIVE)
        for url in ("https://a.feeds.test/cap.rss", "https://b.feeds.test/cap.rss")
    )
    await db_async.commit()
    asked: list[str] = []

    async def handler(request: httpx.Request) -> httpx.Response:
        asked.append(str(request.url))
        async with async_session_factory() as desk:
            await desk.execute(
                update(CapFeedImport)
                .where(CapFeedImport.url != asked[0])
                .values(
                    status=CapIntegrationStatus.INACTIVE,
                    url="https://c.feeds.test/cap.rss",
                )
            )
            await desk.commit()
        return httpx.Response(200, content=_rss([]))

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        await cap_service.ingest_all_active_feeds(session=db_async, http_client=client)

    assert len(asked) == 1, asked
