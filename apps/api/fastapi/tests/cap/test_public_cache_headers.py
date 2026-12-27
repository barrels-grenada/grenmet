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
from src.cap.models import CapCertainty, CapInfo, CapUrgency
from src.cap.router import RSS_ENTRIES, _rss_entries
from src.cap.schemas import CapAlertPublic
from src.hazard_library.cap_codes import CapSeverity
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


def test_a_slow_read_uses_up_the_time_at_the_edge() -> None:
    for spent, left in ((0, 8), (2.5, 5), (30, 0)):
        header = edge_cache.undated(started=NOW, now=NOW + timedelta(seconds=spent))
        assert header == f"public, max-age={left}, stale-if-error=0"
        dated = edge_cache.dated_feed(
            warns=True, ends=None, started=NOW, now=NOW + timedelta(seconds=spent)
        )
        assert _directives(dated)["max-age"] == str(left)


def test_an_outage_copy_ends_with_its_first_warning() -> None:
    ends = NOW + timedelta(minutes=20)
    header = edge_cache.dated_feed(started=NOW, warns=True, ends=ends, now=NOW)
    _assert_may_go_stale(header)
    directives = _directives(header)
    assert int(directives["max-age"]) == 8
    assert int(directives["max-age"]) + int(directives["stale-if-error"]) == 1200


@pytest.mark.parametrize(
    ("left", "fresh"), [(timedelta(seconds=4), 4), (timedelta(seconds=-3), 0)]
)
def test_a_warning_about_to_end_shortens_the_fresh_time_too(
    left: timedelta, fresh: int
) -> None:
    header = edge_cache.dated_feed(started=NOW, warns=True, ends=NOW + left, now=NOW)
    assert header == f"public, max-age={fresh}, stale-if-error=0"


def test_an_outage_copy_lasts_an_hour_at_most() -> None:
    for ends in (None, NOW + timedelta(days=9)):
        header = edge_cache.dated_feed(started=NOW, warns=True, ends=ends, now=NOW)
        assert _directives(header)["stale-if-error"] == "3600"


def test_a_feed_without_a_warning_is_never_an_all_clear_in_an_outage() -> None:
    header = edge_cache.dated_feed(started=NOW, warns=False, ends=None, now=NOW)
    assert header == "public, max-age=8, stale-if-error=0"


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
    ends = NOW + timedelta(hours=3)
    assert edge_cache.first_change([several], NOW) == ends

    # A copy can't add the part that begins, so it ends there.
    begins = NOW + timedelta(minutes=20)
    later = parts[1].model_copy(update={"effective": begins})
    with_later = alert.model_copy(update={"info": [*parts, later]})
    assert edge_cache.first_change([with_later], NOW) == begins
    assert edge_cache.has_warning([several], NOW)
    assert not edge_cache.has_warning([several], NOW + timedelta(hours=6))

    # An All Clear alone would tell people that nothing is wrong.
    clear = [part.model_copy(update={"response_types": ["AllClear"]}) for part in parts]
    assert not edge_cache.has_warning([alert.model_copy(update={"info": clear})], NOW)


@pytest.mark.usefixtures("db_async")
async def test_dated_feeds_tell_their_age_and_end_with_the_warning(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    await _published(db_async)
    ends = utc_now() + timedelta(minutes=30)
    await db_async.execute(update(CapInfo).values(expires=ends))
    await db_async.commit()

    for path in DATED_FEEDS:
        response = await async_client.get(path)
        assert response.status_code == 200, (path, response.text)
        header = response.headers["cache-control"]
        _assert_may_go_stale(header)
        kept = _directives(header)
        total = int(kept["max-age"]) + int(kept["stale-if-error"])
        assert 1700 < total <= 1800, path
        assert "set-cookie" not in response.headers, path
        if path.endswith(".xml"):
            assert "<lastBuildDate>" in response.text
            assert re.search(r"Written \d+ \w+ \d{4}, \d\d:\d\d AST\.", response.text)
        else:
            written = datetime.fromisoformat(response.json()["generated_at"])
            assert written.tzinfo is not None


@pytest.mark.usefixtures("db_async")
async def test_an_outage_copy_ends_when_the_next_warning_begins(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    await _published(db_async)
    later = await service.public_alert_by_identifier(
        session=db_async, identifier=await _published(db_async)
    )
    now = utc_now()
    await db_async.execute(
        update(CapInfo).values(effective=now, expires=now + timedelta(hours=3))
    )
    await db_async.execute(
        update(CapInfo)
        .where(CapInfo.alert_id == later.id)
        .values(effective=now + timedelta(minutes=20))
    )
    await db_async.commit()

    for path in DATED_FEEDS:
        response = await async_client.get(path)
        kept = _directives(response.headers["cache-control"])
        total = int(kept["max-age"]) + int(kept["stale-if-error"])
        assert 1100 < total <= 1200, path


@pytest.mark.usefixtures("db_async")
async def test_an_all_clear_is_not_kept_past_the_start_of_the_next_part(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    alert = await service.public_alert_by_identifier(
        session=db_async, identifier=await _published(db_async)
    )
    now = utc_now()
    await db_async.execute(
        update(CapInfo).values(
            effective=now,
            expires=now + timedelta(hours=3),
            headline="All clear",
            response_types=["AllClear"],
        )
    )
    db_async.add(
        CapInfo(
            alert_id=alert.id,
            sequence=1,
            event="Hurricane",
            headline="Hurricane warning",
            description="A made-up hurricane.",
            urgency=CapUrgency.EXPECTED,
            severity=CapSeverity.EXTREME,
            certainty=CapCertainty.LIKELY,
            effective=now + timedelta(minutes=10),
            expires=now + timedelta(hours=6),
        )
    )
    await db_async.commit()

    response = await async_client.get("/api/cap/rss.xml")
    assert "<title>All clear</title>" in response.text
    kept = _directives(response.headers["cache-control"])
    assert 500 < int(kept["max-age"]) + int(kept["stale-if-error"]) <= 600


@pytest.mark.usefixtures("db_async")
async def test_cancellations_never_push_a_warning_out_of_the_rss_feed(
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
    shown, entries = _rss_entries([warning], cancels)
    assert shown == [warning]
    assert len(entries) == RSS_ENTRIES
    assert entries[0].identifier == "cancel-150"
    assert entries[-1] == warning

    # With more warnings than places, the header judges only those that are shown.
    many, entries = _rss_entries(cancels, [warning])
    assert many == entries
    assert len(entries) == RSS_ENTRIES


@pytest.mark.usefixtures("db_async")
async def test_empty_feeds_get_no_outage_copy(async_client: httpx.AsyncClient) -> None:
    for path in DATED_FEEDS:
        response = await async_client.get(path)
        assert _directives(response.headers["cache-control"])["stale-if-error"] == "0"


@pytest.mark.usefixtures("db_async")
async def test_undated_answers_get_no_outage_copy(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    identifier = await _published(db_async)
    for path in (
        "/api/cap/latest-active",
        "/api/cap/alerts",
        "/api/cap/past",
        f"/api/cap/alerts/{identifier}",
        f"/api/cap/{identifier}.xml",
    ):
        response = await async_client.get(path)
        assert response.status_code == 200, (path, response.text)
        kept = _directives(response.headers["cache-control"])
        assert int(kept["max-age"]) <= edge_cache.EDGE_FRESH_SECONDS, path
        assert kept["stale-if-error"] == "0", path
        assert "set-cookie" not in response.headers, path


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
        generation = await fake.get(cache._generation_key(key))
        left = await fake.pttl(cache._kept_key(key, generation))
        assert 0 < left <= cache.PUBLIC_FEED_TTL_SECONDS * 1000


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
