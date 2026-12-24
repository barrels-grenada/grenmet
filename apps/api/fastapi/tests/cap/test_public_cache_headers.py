"""How long a public CAP answer may be kept, and what may outlive an outage.

A new, changed or cancelled warning must be readable within 15 seconds, and a copy
served while the origin fails must tell its age and never hold a warning that is over
(docs/operations/cloudflare-storm-cache.md). Staff routes, errors and the signed
attachment redirect are never kept.
"""

import re
from datetime import datetime, timedelta

import httpx
import pytest
from fakeredis import FakeAsyncRedis
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap import cache, edge_cache, service
from src.cap.models import CapInfo
from src.cap.schemas import CapAlertPublic
from src.utils.datetime import utc_now
from tests.cap.test_public_view import _published

NOW = datetime.fromisoformat("2027-02-02T12:00:00")
DATED_FEEDS = ("/api/cap/alerts.geojson", "/api/cap/active-map", "/api/cap/rss.xml")


def _directives(header: str) -> dict[str, str]:
    parts = (part.strip().split("=", 1) for part in header.split(","))
    return {part[0]: part[1] if len(part) > 1 else "" for part in parts}


def _assert_may_go_stale(header: str) -> None:
    # Any of these switches stale-if-error off at Cloudflare.
    forbidden = {"s-maxage", "must-revalidate", "proxy-revalidate", "no-cache"}
    directives = _directives(header)
    assert "public" in directives
    assert not forbidden & set(directives), header
    # Would show a cancelled warning once more after the fresh time.
    assert "stale-while-revalidate" not in directives


def test_server_and_edge_together_keep_an_answer_for_15_seconds_at_most() -> None:
    assert cache.PUBLIC_FEED_TTL_SECONDS + edge_cache.EDGE_FRESH_SECONDS <= 15


def test_an_outage_copy_ends_with_its_first_warning() -> None:
    ends = NOW + timedelta(hours=2)
    header = edge_cache.dated_feed(has_warning=True, ends=ends, now=NOW)
    _assert_may_go_stale(header)
    directives = _directives(header)
    assert int(directives["max-age"]) == 10
    assert int(directives["max-age"]) + int(directives["stale-if-error"]) == 7200


@pytest.mark.parametrize(
    ("left", "fresh"), [(timedelta(seconds=4), 4), (timedelta(seconds=-3), 0)]
)
def test_a_warning_about_to_end_shortens_the_fresh_time_too(
    left: timedelta, fresh: int
) -> None:
    header = edge_cache.dated_feed(has_warning=True, ends=NOW + left, now=NOW)
    assert header == f"public, max-age={fresh}, stale-if-error=0"


def test_an_outage_copy_lasts_a_day_at_most() -> None:
    for ends in (None, NOW + timedelta(days=9)):
        header = edge_cache.dated_feed(has_warning=True, ends=ends, now=NOW)
        assert _directives(header)["stale-if-error"] == "86400"


def test_a_feed_without_a_warning_is_never_an_all_clear_in_an_outage() -> None:
    header = edge_cache.dated_feed(has_warning=False, ends=None, now=NOW)
    assert header == "public, max-age=10, stale-if-error=0"


@pytest.mark.usefixtures("db_async")
async def test_the_first_part_to_end_decides(db_async: AsyncSession) -> None:
    identifier = await _published(db_async)
    alert: CapAlertPublic = await service.public_alert_by_identifier(
        session=db_async, identifier=identifier
    )
    part = alert.info[0]
    parts = [
        part.model_copy(update={"expires": NOW + timedelta(hours=hours)})
        for hours in (-1, 6, 3)
    ]
    several = alert.model_copy(update={"info": parts})
    assert edge_cache.first_expiry([several], NOW) == NOW + timedelta(hours=3)


@pytest.mark.usefixtures("db_async")
async def test_dated_feeds_tell_their_age_and_end_with_the_warning(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    await _published(db_async)
    ends = utc_now() + timedelta(hours=1)
    await db_async.execute(update(CapInfo).values(expires=ends))
    await db_async.commit()

    for path in DATED_FEEDS:
        response = await async_client.get(path)
        assert response.status_code == 200, (path, response.text)
        header = response.headers["cache-control"]
        _assert_may_go_stale(header)
        kept = _directives(header)
        total = int(kept["max-age"]) + int(kept["stale-if-error"])
        assert 3500 < total <= 3600, path
        assert "set-cookie" not in response.headers, path
        if path.endswith(".xml"):
            assert "<lastBuildDate>" in response.text
            assert re.search(r"Written \d+ \w+ \d{4}, \d\d:\d\d AST\.", response.text)
        else:
            written = datetime.fromisoformat(response.json()["generated_at"])
            assert written.tzinfo is not None


@pytest.mark.usefixtures("db_async")
async def test_empty_feeds_get_no_outage_copy(async_client: httpx.AsyncClient) -> None:
    for path in DATED_FEEDS:
        response = await async_client.get(path)
        assert _directives(response.headers["cache-control"])["stale-if-error"] == "0"


@pytest.mark.usefixtures("db_async")
async def test_undated_answers_are_kept_ten_seconds_and_get_no_outage_copy(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    identifier = await _published(db_async)
    for path in (
        "/api/cap/latest-active",
        "/api/cap/alerts",
        "/api/cap/past",
        f"/api/cap/alerts/{identifier}",
    ):
        response = await async_client.get(path)
        assert response.status_code == 200, (path, response.text)
        assert response.headers["cache-control"] == edge_cache.NO_OUTAGE_COPY, path
        assert "set-cookie" not in response.headers, path

    # The signed document of one message never changes and carries its own times.
    document = await async_client.get(f"/api/cap/{identifier}.xml")
    assert document.headers["cache-control"] == edge_cache.FIXED_CONTENT
    _assert_may_go_stale(edge_cache.FIXED_CONTENT)


@pytest.mark.usefixtures("db_async")
async def test_a_feed_from_redis_keeps_its_time_and_its_end(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake = FakeAsyncRedis(decode_responses=True)
    monkeypatch.setattr(cache, "_get_client", lambda: fake)
    await _published(db_async)
    await db_async.execute(
        update(CapInfo).values(expires=utc_now() + timedelta(hours=1))
    )
    await db_async.commit()
    await cache.invalidate(*cache.PUBLIC_FEED_KEYS)

    for path in ("/api/cap/alerts.geojson", "/api/cap/rss.xml"):
        first = await async_client.get(path)
        second = await async_client.get(path)
        assert first.text == second.text
        kept = _directives(second.headers["cache-control"])
        assert int(kept["max-age"]) + int(kept["stale-if-error"]) <= 3600
    for key in (cache.PUBLIC_GEOJSON, cache.PUBLIC_RSS):
        assert 0 < await fake.ttl(key) <= cache.PUBLIC_FEED_TTL_SECONDS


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
