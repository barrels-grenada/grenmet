"""How old a public CAP answer may be, in normal use and in an outage.

A new, changed or cancelled warning must be readable within 15 seconds, and no copy may
be served after that while the origin fails: the table in
docs/operations/cloudflare-storm-cache.md. Staff routes, errors and the signed
attachment redirect are never kept.
"""

import re
from datetime import datetime, timedelta

import httpx
import pytest
from fakeredis import FakeAsyncRedis
from sqlalchemy.ext.asyncio import AsyncSession

from src.baseline.models import ApprovalPolicy
from src.cap import cache, edge_cache, service
from src.cap.router import RSS_ENTRIES, _rss_entries
from src.cap.schemas import CapAlertAction
from tests.cap.test_cap_lineage import publish_new, publish_update_of
from tests.cap.test_public_view import _published
from tests.factories import make_user

NOW = datetime.fromisoformat("2027-02-02T12:00:00")
DATED_FEEDS = ("/api/cap/alerts.geojson", "/api/cap/active-map", "/api/cap/rss.xml")
LISTS = ("/api/cap/latest-active", "/api/cap/alerts", "/api/cap/past")


def _directives(header: str) -> dict[str, str]:
    parts = (part.strip().split("=", 1) for part in header.split(","))
    return {part[0]: part[1] if len(part) > 1 else "" for part in parts}


def _assert_never_outlives_an_outage(header: str, path: str) -> None:
    directives = _directives(header)
    assert set(directives) == {
        "public",
        "max-age",
        "must-revalidate",
        "stale-if-error",
    }, path
    assert int(directives["max-age"]) <= edge_cache.EDGE_FRESH_SECONDS, path
    assert directives["stale-if-error"] == "0", path


def test_server_and_edge_together_keep_an_answer_for_15_seconds_at_most() -> None:
    assert cache.PUBLIC_FEED_TTL_SECONDS + edge_cache.EDGE_FRESH_SECONDS <= 15


def test_a_slow_read_uses_up_the_time_at_the_edge() -> None:
    # The last one: the server's clock was set back during the read.
    for spent, left in ((0, 8), (2.5, 5), (30, 0), (-3600, 8)):
        header = edge_cache.warnings(started=NOW, now=NOW + timedelta(seconds=spent))
        assert header == f"public, max-age={left}, must-revalidate, stale-if-error=0"


@pytest.mark.usefixtures("db_async")
async def test_a_new_changed_or_cancelled_warning_is_in_every_answer_at_once(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The server's own copy adds nothing to the eight seconds at the edge."""
    fake = FakeAsyncRedis(decode_responses=True)
    monkeypatch.setattr(cache, "_get_client", lambda: fake)
    user = await make_user(db_async, superuser=True)
    db_async.add(ApprovalPolicy(key="cap", allow_self_approval=True))
    await db_async.commit()

    async def read(path: str) -> str:
        response = await async_client.get(path)
        assert response.status_code == 200, (path, response.text)
        if path != "/api/cap/warnings":
            _assert_never_outlives_an_outage(response.headers["cache-control"], path)
        return response.text

    shows_active = (
        "/api/cap/latest-active",
        "/api/cap/warnings",
        "/api/cap/alerts.geojson",
        "/api/cap/active-map",
        "/api/cap/rss.xml",
    )
    # Every answer is read before each change, so an old copy of it exists.
    for path in (*shows_active, *LISTS):
        await read(path)

    new, _ = await publish_new(db_async, user)
    for path in (*shows_active, "/api/cap/alerts"):
        assert new.identifier in await read(path), path
    assert new.identifier not in await read("/api/cap/past")
    one = f"/api/cap/alerts/{new.identifier}"
    assert '"PUBLISHED"' in await read(one)
    await read(f"/api/cap/{new.identifier}.xml")

    changed, _ = await publish_update_of(db_async, user, new.id)
    for path in shows_active:
        text = await read(path)
        assert changed.identifier in text, path
        # latest-active names the message that the update replaces.
        if path != "/api/cap/latest-active":
            assert new.identifier not in text, path
    assert changed.identifier in await read(one), "the old page names the new one"
    one = f"/api/cap/alerts/{changed.identifier}"
    assert '"PUBLISHED"' in await read(one)

    await service.cancel_alert(
        session=db_async,
        current_user=user,
        alert_id=changed.id,
        payload=CapAlertAction(note="Withdrawn"),
    )
    for path in shows_active:
        if path != "/api/cap/rss.xml":
            assert changed.identifier not in await read(path), path
    assert f"Cancelled: {changed.identifier}" in await read("/api/cap/rss.xml")
    assert changed.identifier in await read("/api/cap/past")
    assert '"CANCELLED"' in await read(one)


@pytest.mark.usefixtures("db_async")
async def test_no_answer_about_warnings_is_served_during_an_outage(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    for path in (*DATED_FEEDS, *LISTS):
        response = await async_client.get(path)
        _assert_never_outlives_an_outage(response.headers["cache-control"], path)

    identifier = await _published(db_async)
    for path in (
        *DATED_FEEDS,
        *LISTS,
        f"/api/cap/alerts/{identifier}",
        f"/api/cap/{identifier}.xml",
    ):
        response = await async_client.get(path)
        assert response.status_code == 200, (path, response.text)
        _assert_never_outlives_an_outage(response.headers["cache-control"], path)
        assert "set-cookie" not in response.headers, path


@pytest.mark.usefixtures("db_async")
async def test_feeds_tell_when_they_were_written(
    async_client: httpx.AsyncClient,
) -> None:
    rss = (await async_client.get("/api/cap/rss.xml")).text
    assert "<lastBuildDate>" in rss
    assert re.search(r"Written \d+ \w+ \d{4}, \d\d:\d\d AST\.", rss)
    for path in ("/api/cap/alerts.geojson", "/api/cap/active-map"):
        answer = (await async_client.get(path)).json()
        assert datetime.fromisoformat(answer["generated_at"]).tzinfo is not None


@pytest.mark.usefixtures("db_async")
async def test_warnings_and_cancellations_never_push_each_other_out_of_the_rss_feed(
    db_async: AsyncSession,
) -> None:
    warning = await service.public_alert_by_identifier(
        session=db_async, identifier=await _published(db_async)
    )
    cancels = [
        warning.model_copy(
            update={
                "identifier": f"cancel-{minute}",
                "sent": warning.sent + timedelta(minutes=minute),
            }
        )
        for minute in range(1, 151)
    ]
    entries = _rss_entries([warning], cancels)
    assert len(entries) == RSS_ENTRIES + 1
    assert entries[0].identifier == "cancel-150"
    assert entries[-1] == warning

    # With more warnings than places, the newest warnings and still the cancellation.
    entries = _rss_entries(cancels, [warning])
    assert len(entries) == RSS_ENTRIES + 1
    assert entries[0].identifier == "cancel-150"
    assert entries[-1] == warning


@pytest.mark.usefixtures("db_async")
async def test_redis_keeps_every_answer_for_five_seconds_at_most(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The bound when a warning ends by time, or when dropping the copies failed."""
    fake = FakeAsyncRedis(decode_responses=True)
    monkeypatch.setattr(cache, "_get_client", lambda: fake)
    identifier = await _published(db_async)
    for path in (
        *DATED_FEEDS,
        *LISTS,
        "/api/cap/warnings",
        f"/api/cap/alerts/{identifier}",
        f"/api/cap/{identifier}.xml",
    ):
        first = await async_client.get(path)
        assert (await async_client.get(path)).text == first.text, path
    keys = (*cache.PUBLIC_FEED_KEYS, *cache.one_warning_keys(identifier))
    for key in keys:
        generation = await fake.get(cache._generation_key(key))
        left = await fake.pttl(cache._kept_key(key, generation or "0"))
        assert 0 < left <= 5000, key


@pytest.mark.usefixtures("db_async")
async def test_errors_and_staff_routes_are_never_marked_cacheable(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    for path in ("/api/cap/alerts/no-such-alert", "/api/cap/no-such-alert.xml"):
        missing = await async_client.get(path)
        assert missing.status_code == 404
        assert "public" not in missing.headers.get("cache-control", "")

    staff = await async_client.get(
        "/api/v1/cap/alerts", headers=superuser_token_headers_async
    )
    assert staff.status_code == 200, staff.text
    assert "public" not in staff.headers.get("cache-control", "")
