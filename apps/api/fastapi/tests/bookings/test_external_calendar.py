"""Bookings: external ICS calendars block a provider's slots (issue #1977, slice 1).

A provider's external calendar is read by the worker (and by "refresh now") through
the outbound guard: https only, public addresses only, no redirects, a size cap. Its
busy time is subtracted from availability like time off. A feed that has not read
successfully recently is shown as ``stale`` in Studio; its last known busy time keeps
blocking slots. Its address is secret: responses show the host only.
"""

import asyncio
import logging
import threading
import time
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.bookings import external_calendar, ics_reader
from src.bookings.models import ExternalBusyPeriod, ExternalCalendarFeed
from src.organisations.models import MembershipRole
from src.utils.datetime import utc_now
from src.webhooks_out import ssrf
from tests.bookings.booking_day import MONDAY, utc_at, utc_iso
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

API = "/api/v1/bookings"
HOST = "calendar.example.test"
PUBLIC_ADDRESS = "93.184.216.34"
SECRET_PATH = "/ics/secret-token-7f3a91/busy.ics"
URL = f"https://{HOST}{SECRET_PATH}"
HOURS = [
    {"weekday": 0, "start_time": "09:30", "end_time": "12:30"},
    {"weekday": 0, "start_time": "13:30", "end_time": "17:30"},
]


def _ics(*events: tuple[str, str]) -> bytes:
    lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//test//EN"]
    for start, end in events:
        lines += [
            "BEGIN:VEVENT",
            f"DTSTART:{start}",
            f"DTEND:{end}",
            "SUMMARY:Private appointment",
            "END:VEVENT",
        ]
    lines.append("END:VCALENDAR")
    return ("\r\n".join(lines) + "\r\n").encode()


def _stamp(moment) -> str:
    return moment.strftime("%Y%m%dT%H%M%SZ")


@pytest.fixture
def public_dns(monkeypatch: pytest.MonkeyPatch) -> None:
    async def resolve(host: str) -> list[str]:
        return [PUBLIC_ADDRESS] if host == HOST else []

    monkeypatch.setattr(ssrf, "resolve_host", resolve)


def _feed_client(
    monkeypatch: pytest.MonkeyPatch, body: bytes, status: int = 200
) -> list[httpx.Request]:
    """Route every feed read to ``body``; returns the requests seen."""
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(status, content=body)

    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(
        external_calendar,
        "client",
        lambda: httpx.AsyncClient(transport=transport, trust_env=False),
    )
    return seen


@dataclass
class Studio:
    org_id: str
    owner: User
    member: User
    headers: dict[str, str]
    slug: str
    service_id: str
    provider_id: str


async def _studio(db: AsyncSession, client: httpx.AsyncClient) -> Studio:
    owner = await make_user(db)
    member = await make_user(db)
    org = await make_org(
        db,
        f"Studio {uuid.uuid4().hex[:6]}",
        members=((owner, MembershipRole.OWNER), (member, MembershipRole.MEMBER)),
        apps=("bookings",),
    )
    headers = headers_for(owner, org.id)
    slug = f"studio-{uuid.uuid4().hex[:10]}"
    profile = await client.put(
        f"{API}/org/profile",
        headers=headers,
        json={
            "public_slug": slug,
            "display_name": "Babydoll Beauty Bar",
            "enabled": True,
            "lead_time_min": 0,
            "horizon_days": 365,
        },
    )
    assert profile.status_code == 200, profile.text
    service = await client.post(
        f"{API}/org/services",
        headers=headers,
        json={"name": "Classic full set", "duration_min": 120},
    )
    assert service.status_code == 201, service.text
    provider = await client.post(
        f"{API}/org/providers",
        headers=headers,
        json={"name": "Jeriann", "service_ids": [service.json()["id"]]},
    )
    assert provider.status_code == 201, provider.text
    hours = await client.put(
        f"{API}/org/providers/{provider.json()['id']}/hours",
        headers=headers,
        json={"periods": HOURS},
    )
    assert hours.status_code == 200, hours.text
    return Studio(
        org.id,
        owner,
        member,
        headers,
        slug,
        service.json()["id"],
        provider.json()["id"],
    )


async def _connect(
    client: httpx.AsyncClient, studio: Studio, url: str = URL
) -> dict[str, Any]:
    response = await client.post(
        f"{API}/org/external-calendars",
        headers=studio.headers,
        json={"provider_id": studio.provider_id, "url": url},
    )
    assert response.status_code == 201, response.text
    return response.json()


async def _slot_starts(client: httpx.AsyncClient, studio: Studio) -> list[str]:
    response = await client.get(
        f"{API}/public/{studio.slug}/availability",
        params={
            "service_id": studio.service_id,
            "first_day": MONDAY.isoformat(),
            "last_day": MONDAY.isoformat(),
        },
    )
    assert response.status_code == 200, response.text
    return [slot["starts_at"] for slot in response.json()["slots"]]


# --- The outbound guard (no database) -------------------------------------------


@pytest.mark.parametrize(
    "url",
    [
        f"http://{HOST}/busy.ics",
        "https://user:pass@calendar.example.test/busy.ics",
        "ftp://calendar.example.test/busy.ics",
        "https://localhost/busy.ics",
    ],
)
async def test_unsafe_shapes_are_refused_before_any_network_call(
    db_async: AsyncSession, async_client: httpx.AsyncClient, url: str
) -> None:
    studio = await _studio(db_async, async_client)
    response = await async_client.post(
        f"{API}/org/external-calendars",
        headers=studio.headers,
        json={"provider_id": studio.provider_id, "url": url},
    )
    assert response.status_code == 422, response.text
    assert "secret" not in response.text
    assert url not in response.text


@pytest.mark.parametrize(
    "address",
    ["10.0.0.5", "127.0.0.1", "169.254.169.254", "192.168.1.9", "::1", "fd00::1"],
)
async def test_a_non_public_address_is_refused(
    monkeypatch: pytest.MonkeyPatch, address: str
) -> None:
    async def resolve(_host: str) -> list[str]:
        return [address]

    monkeypatch.setattr(ssrf, "resolve_host", resolve)
    seen = _feed_client(monkeypatch, _ics(("20261207T140000Z", "20261207T150000Z")))
    async with external_calendar.client() as http:
        with pytest.raises(external_calendar.FeedFetchError) as caught:
            await external_calendar._fetch_body(URL, http)
    assert caught.value.code == external_calendar.ERROR_UNSAFE_URL
    assert seen == []


@pytest.mark.usefixtures("public_dns")
async def test_a_redirect_is_not_followed() -> None:
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(302, headers={"Location": "https://10.0.0.1/secret"})

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport, trust_env=False) as http:
        with pytest.raises(external_calendar.FeedFetchError) as caught:
            await external_calendar._fetch_body(URL, http)
    assert caught.value.code == external_calendar.ERROR_FETCH_FAILED
    assert len(calls) == 1


@pytest.mark.usefixtures("public_dns")
async def test_an_oversize_body_is_refused() -> None:
    body = b"x" * (external_calendar.MAX_FEED_BYTES + 1)
    transport = httpx.MockTransport(lambda _request: httpx.Response(200, content=body))
    async with httpx.AsyncClient(transport=transport, trust_env=False) as http:
        with pytest.raises(external_calendar.FeedFetchError) as caught:
            await external_calendar._fetch_body(URL, http)
    assert caught.value.code == external_calendar.ERROR_FETCH_FAILED


@pytest.mark.usefixtures("public_dns")
async def test_an_error_status_is_a_fetch_failure_without_the_url() -> None:
    transport = httpx.MockTransport(lambda _request: httpx.Response(404))
    async with httpx.AsyncClient(transport=transport, trust_env=False) as http:
        with pytest.raises(external_calendar.FeedFetchError) as caught:
            await external_calendar._fetch_body(URL, http)
    assert str(caught.value) == external_calendar.ERROR_FETCH_FAILED
    assert "secret" not in str(caught.value)


@pytest.mark.usefixtures("public_dns")
async def test_a_body_that_is_not_a_calendar_is_recorded_as_such() -> None:
    with pytest.raises(external_calendar.FeedFetchError) as caught:
        external_calendar._read_busy(b"<html>nope</html>", "America/Grenada", utc_now())
    assert caught.value.code == external_calendar.ERROR_NOT_CALENDAR


# --- Worker, stale state and availability (database) ----------------------------


@pytest.mark.usefixtures("public_dns")
async def test_the_worker_stores_busy_time_and_replaces_it_on_each_read(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    from src.database import async_session_factory

    caplog.set_level(logging.DEBUG)
    studio = await _studio(db_async, async_client)
    feed = await _connect(async_client, studio)
    _feed_client(monkeypatch, _ics((_stamp(utc_at(10)), _stamp(utc_at(11)))))
    assert await external_calendar.refresh_due_feeds(async_session_factory) == 1

    rows = await db_async.scalars(
        select(ExternalBusyPeriod).where(
            ExternalBusyPeriod.feed_id == uuid.UUID(feed["id"])
        )
    )
    assert [(row.starts_at, row.ends_at) for row in rows] == [(utc_at(10), utc_at(11))]

    _feed_client(monkeypatch, _ics((_stamp(utc_at(15)), _stamp(utc_at(16)))))
    await external_calendar.refresh_due_feeds(async_session_factory)
    db_async.expire_all()
    rows = await db_async.scalars(
        select(ExternalBusyPeriod).where(
            ExternalBusyPeriod.feed_id == uuid.UUID(feed["id"])
        )
    )
    assert [(row.starts_at, row.ends_at) for row in rows] == [(utc_at(15), utc_at(16))]
    # The secret path never reaches the logs, not even at debug level.
    assert "secret-token" not in caplog.text
    assert SECRET_PATH not in caplog.text


@pytest.mark.usefixtures("public_dns")
async def test_a_failed_read_records_a_code_and_keeps_the_last_busy_time(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.database import async_session_factory

    studio = await _studio(db_async, async_client)
    feed = await _connect(async_client, studio)
    _feed_client(monkeypatch, _ics((_stamp(utc_at(10)), _stamp(utc_at(11)))))
    await external_calendar.refresh_due_feeds(async_session_factory)

    _feed_client(monkeypatch, b"", status=500)
    await external_calendar.refresh_due_feeds(async_session_factory)

    db_async.expire_all()
    row = await db_async.get(ExternalCalendarFeed, uuid.UUID(feed["id"]))
    assert row is not None
    assert row.last_error == external_calendar.ERROR_FETCH_FAILED
    assert row.last_success_at is not None
    kept = await db_async.scalar(
        select(func.count())
        .select_from(ExternalBusyPeriod)
        .where(ExternalBusyPeriod.feed_id == row.id)
    )
    assert kept == 1


@pytest.mark.usefixtures("public_dns")
async def test_busy_time_blocks_slots_like_time_off(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.database import async_session_factory

    studio = await _studio(db_async, async_client)
    before = await _slot_starts(async_client, studio)
    assert utc_iso(9, 30) in before  # the 09:30 local slot is open at first

    await _connect(async_client, studio)
    # 10:00 to 11:00 local busy: the 09:30 slot (09:30 to 11:30) and 10:00 cannot fit.
    _feed_client(monkeypatch, _ics((_stamp(utc_at(10)), _stamp(utc_at(11)))))
    await external_calendar.refresh_due_feeds(async_session_factory)

    after = await _slot_starts(async_client, studio)
    assert utc_iso(9, 30) not in after
    assert utc_iso(13, 30) in after  # the afternoon is untouched


@pytest.mark.usefixtures("public_dns")
async def test_a_feed_that_never_read_is_stale_and_a_recent_one_is_not(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
) -> None:
    studio = await _studio(db_async, async_client)
    feed = await _connect(async_client, studio)
    assert feed["stale"] is True
    assert feed["last_success_at"] is None

    await db_async.execute(
        update(ExternalCalendarFeed)
        .where(ExternalCalendarFeed.id == uuid.UUID(feed["id"]))
        .values(last_success_at=utc_now() - timedelta(minutes=10))
    )
    await db_async.commit()
    listed = (
        await async_client.get(f"{API}/org/external-calendars", headers=studio.headers)
    ).json()
    assert listed[0]["stale"] is False

    await db_async.execute(
        update(ExternalCalendarFeed)
        .where(ExternalCalendarFeed.id == uuid.UUID(feed["id"]))
        .values(last_success_at=utc_now() - timedelta(hours=3))
    )
    await db_async.commit()
    listed = (
        await async_client.get(f"{API}/org/external-calendars", headers=studio.headers)
    ).json()
    assert listed[0]["stale"] is True


@pytest.mark.usefixtures("public_dns")
async def test_a_stale_feed_keeps_blocking_its_last_known_busy_time(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.database import async_session_factory

    studio = await _studio(db_async, async_client)
    feed = await _connect(async_client, studio)
    _feed_client(monkeypatch, _ics((_stamp(utc_at(10)), _stamp(utc_at(11)))))
    await external_calendar.refresh_due_feeds(async_session_factory)
    await db_async.execute(
        update(ExternalCalendarFeed)
        .where(ExternalCalendarFeed.id == uuid.UUID(feed["id"]))
        .values(last_success_at=utc_now() - timedelta(days=2))
    )
    await db_async.commit()

    assert utc_iso(9, 30) not in await _slot_starts(async_client, studio)


@pytest.mark.usefixtures("public_dns")
async def test_disabled_feed_does_not_block(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.database import async_session_factory

    studio = await _studio(db_async, async_client)
    feed = await _connect(async_client, studio)
    _feed_client(monkeypatch, _ics((_stamp(utc_at(10)), _stamp(utc_at(11)))))
    await external_calendar.refresh_due_feeds(async_session_factory)

    toggled = await async_client.patch(
        f"{API}/org/external-calendars/{feed['id']}",
        headers=studio.headers,
        json={"enabled": False},
    )
    assert toggled.status_code == 200, toggled.text
    assert utc_iso(9, 30) in await _slot_starts(async_client, studio)


@pytest.mark.usefixtures("public_dns")
async def test_unsupported_series_are_counted_on_the_feed(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.database import async_session_factory

    studio = await _studio(db_async, async_client)
    feed = await _connect(async_client, studio)
    body = (
        b"BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:20261207T140000Z\r\n"
        b"DTEND:20261207T150000Z\r\nRRULE:FREQ=WEEKLY;BYSETPOS=1\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
    )
    _feed_client(monkeypatch, body)
    await external_calendar.refresh_due_feeds(async_session_factory)
    listed = (
        await async_client.get(f"{API}/org/external-calendars", headers=studio.headers)
    ).json()
    assert listed[0]["recurring_skipped"] == 1
    assert listed[0]["id"] == feed["id"]


@pytest.mark.usefixtures("public_dns")
async def test_unusable_events_are_counted_on_the_feed(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.database import async_session_factory

    studio = await _studio(db_async, async_client)
    feed = await _connect(async_client, studio)
    body = (
        b"BEGIN:VCALENDAR\r\n"
        b"BEGIN:VEVENT\r\nDTSTART:20261205T130000Z\r\nDURATION:P1000000000D\r\nEND:VEVENT\r\n"
        b"BEGIN:VEVENT\r\nDTSTART:20261205T170000Z\r\nDTEND:20261205T180000Z\r\nEND:VEVENT\r\n"
        b"END:VCALENDAR\r\n"
    )
    _feed_client(monkeypatch, body)
    await external_calendar.refresh_due_feeds(async_session_factory)
    listed = (
        await async_client.get(f"{API}/org/external-calendars", headers=studio.headers)
    ).json()
    assert listed[0]["id"] == feed["id"]
    assert listed[0]["invalid_events"] == 1
    assert listed[0]["last_error"] is None


@pytest.mark.usefixtures("public_dns")
async def test_the_count_resets_on_a_clean_read_and_a_failed_read_keeps_it(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.database import async_session_factory

    studio = await _studio(db_async, async_client)
    feed = await _connect(async_client, studio)
    feed_id = uuid.UUID(feed["id"])

    async def make_due() -> None:
        # Move the last attempt back so the next pass reads the feed again.
        await db_async.execute(
            update(ExternalCalendarFeed)
            .where(ExternalCalendarFeed.id == feed_id)
            .values(last_attempt_at=utc_now() - timedelta(hours=2))
        )
        await db_async.commit()

    async def listed_count() -> int:
        rows = (
            await async_client.get(
                f"{API}/org/external-calendars", headers=studio.headers
            )
        ).json()
        return next(row for row in rows if row["id"] == feed["id"])["invalid_events"]

    skipped = (
        b"BEGIN:VCALENDAR\r\n"
        b"BEGIN:VEVENT\r\nDTSTART:20261205T130000Z\r\nDURATION:P1000000000D\r\nEND:VEVENT\r\n"
        b"END:VCALENDAR\r\n"
    )
    _feed_client(monkeypatch, skipped)
    await external_calendar.refresh_due_feeds(async_session_factory)
    assert await listed_count() == 1

    # A failed read keeps the count from the last successful read.
    await make_due()
    _feed_client(monkeypatch, b"", status=500)
    await external_calendar.refresh_due_feeds(async_session_factory)
    assert await listed_count() == 1

    # A clean read with nothing unusable resets it to zero.
    await make_due()
    _feed_client(monkeypatch, _ics((_stamp(utc_at(10)), _stamp(utc_at(11)))))
    await external_calendar.refresh_due_feeds(async_session_factory)
    assert await listed_count() == 0


# --- Routes: permissions, org scoping, masking, refresh --------------------------


@pytest.mark.usefixtures("public_dns")
async def test_a_member_can_read_but_not_change_a_feed(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    feed = await _connect(async_client, studio)
    member = headers_for(studio.member, studio.org_id)

    assert (
        await async_client.get(f"{API}/org/external-calendars", headers=member)
    ).status_code == 200
    created = await async_client.post(
        f"{API}/org/external-calendars",
        headers=member,
        json={"provider_id": studio.provider_id, "url": URL},
    )
    assert created.status_code == 403
    patched = await async_client.patch(
        f"{API}/org/external-calendars/{feed['id']}",
        headers=member,
        json={"enabled": False},
    )
    assert patched.status_code == 403
    deleted = await async_client.delete(
        f"{API}/org/external-calendars/{feed['id']}", headers=member
    )
    assert deleted.status_code == 403


@pytest.mark.usefixtures("public_dns")
async def test_another_organisation_cannot_see_or_change_a_feed(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    feed = await _connect(async_client, studio)
    other_owner = await make_user(db_async)
    other = await make_org(
        db_async,
        f"Other {uuid.uuid4().hex[:6]}",
        members=((other_owner, MembershipRole.OWNER),),
        apps=("bookings",),
    )
    other_headers = headers_for(other_owner, other.id)

    listed = await async_client.get(
        f"{API}/org/external-calendars", headers=other_headers
    )
    assert listed.status_code == 200
    assert listed.json() == []
    for response in (
        await async_client.patch(
            f"{API}/org/external-calendars/{feed['id']}",
            headers=other_headers,
            json={"enabled": False},
        ),
        await async_client.delete(
            f"{API}/org/external-calendars/{feed['id']}", headers=other_headers
        ),
        await async_client.post(
            f"{API}/org/external-calendars/{feed['id']}/refresh", headers=other_headers
        ),
    ):
        assert response.status_code == 404, response.text


@pytest.mark.usefixtures("public_dns")
async def test_responses_show_the_host_and_never_the_secret_path(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    created = await async_client.post(
        f"{API}/org/external-calendars",
        headers=studio.headers,
        json={"provider_id": studio.provider_id, "url": URL},
    )
    assert created.status_code == 201
    listed = await async_client.get(
        f"{API}/org/external-calendars", headers=studio.headers
    )
    for text in (created.text, listed.text):
        assert "secret-token" not in text
        assert SECRET_PATH not in text
        assert HOST in text
    assert created.json()["url_masked"] == f"https://{HOST}/…"


@pytest.mark.usefixtures("public_dns")
async def test_one_calendar_per_provider(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    await _connect(async_client, studio)
    again = await async_client.post(
        f"{API}/org/external-calendars",
        headers=studio.headers,
        json={"provider_id": studio.provider_id, "url": URL},
    )
    assert again.status_code == 409, again.text


@pytest.mark.usefixtures("public_dns")
async def test_refresh_now_reads_the_feed_and_is_rate_limited(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    studio = await _studio(db_async, async_client)
    feed = await _connect(async_client, studio)
    _feed_client(monkeypatch, _ics((_stamp(utc_at(10)), _stamp(utc_at(11)))))

    first = await async_client.post(
        f"{API}/org/external-calendars/{feed['id']}/refresh", headers=studio.headers
    )
    assert first.status_code == 200, first.text
    assert first.json()["stale"] is False
    assert first.json()["last_error"] is None
    assert HOST in first.text
    assert SECRET_PATH not in first.text

    second = await async_client.post(
        f"{API}/org/external-calendars/{feed['id']}/refresh", headers=studio.headers
    )
    assert second.status_code == 409


@pytest.mark.usefixtures("public_dns")
async def test_deleting_a_feed_removes_its_busy_time(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.database import async_session_factory

    studio = await _studio(db_async, async_client)
    feed = await _connect(async_client, studio)
    _feed_client(monkeypatch, _ics((_stamp(utc_at(10)), _stamp(utc_at(11)))))
    await external_calendar.refresh_due_feeds(async_session_factory)

    deleted = await async_client.delete(
        f"{API}/org/external-calendars/{feed['id']}", headers=studio.headers
    )
    assert deleted.status_code == 204
    db_async.expire_all()
    remaining = await db_async.scalar(
        select(func.count()).select_from(ExternalBusyPeriod)
    )
    assert remaining == 0
    assert utc_iso(9, 30) in await _slot_starts(async_client, studio)


@pytest.mark.usefixtures("public_dns")
async def test_the_provider_must_belong_to_the_organisation(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    response = await async_client.post(
        f"{API}/org/external-calendars",
        headers=studio.headers,
        json={"provider_id": str(uuid.uuid4()), "url": URL},
    )
    assert response.status_code == 404, response.text


# --- Security review (#1977): isolation, atomic claim, deadline, cap ------------


class _SlowDrip(httpx.AsyncByteStream):
    """A response that sends a little and then stalls, like a slow-drip server."""

    async def __aiter__(self) -> AsyncIterator[bytes]:
        yield b"BEGIN:VCALENDAR\n"
        await asyncio.sleep(5)  # sleep-ok: stub that stalls
        yield b"END:VCALENDAR\n"


def _routed_client(monkeypatch: pytest.MonkeyPatch, bodies: dict[str, bytes]) -> None:
    """Serve a body per path, so several feeds on one host can differ."""

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=bodies[request.url.path])

    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(
        external_calendar,
        "client",
        lambda: httpx.AsyncClient(transport=transport, trust_env=False),
    )


async def _second_provider(client: httpx.AsyncClient, studio: Studio) -> str:
    response = await client.post(
        f"{API}/org/providers",
        headers=studio.headers,
        json={"name": "Keisha", "service_ids": [studio.service_id]},
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


@pytest.mark.usefixtures("public_dns")
async def test_a_slow_drip_response_hits_the_total_deadline(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(external_calendar, "FETCH_DEADLINE_SECONDS", 0.2)
    transport = httpx.MockTransport(
        lambda _request: httpx.Response(200, stream=_SlowDrip())
    )
    async with httpx.AsyncClient(transport=transport, trust_env=False) as http:
        started = time.perf_counter()
        with pytest.raises(external_calendar.FeedFetchError) as caught:
            await external_calendar._fetch_body(URL, http)
        elapsed = time.perf_counter() - started
    assert caught.value.code == external_calendar.ERROR_FETCH_FAILED
    assert elapsed < 3.0, f"the deadline did not bound the read ({elapsed:.2f}s)"


@pytest.mark.usefixtures("public_dns")
async def test_one_poison_feed_does_not_stop_the_others(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.bookings.models import ExternalCalendarFeed
    from src.database import async_session_factory

    studio = await _studio(db_async, async_client)
    good = await _connect(async_client, studio, url=f"https://{HOST}/ics/good.ics")
    other = await _second_provider(async_client, studio)
    bad = await async_client.post(
        f"{API}/org/external-calendars",
        headers=studio.headers,
        json={"provider_id": other, "url": f"https://{HOST}/ics/poison.ics"},
    )
    assert bad.status_code == 201, bad.text
    _routed_client(
        monkeypatch,
        {
            "/ics/good.ics": _ics((_stamp(utc_at(10)), _stamp(utc_at(11)))),
            "/ics/poison.ics": b"POISON",
        },
    )
    original = external_calendar._read_busy

    def read(body: bytes, zone_name: str, now: datetime) -> Any:
        if b"POISON" in body:
            raise RuntimeError("unexpected parser failure")
        return original(body, zone_name, now)

    monkeypatch.setattr(external_calendar, "_read_busy", read)
    succeeded = await external_calendar.refresh_due_feeds(async_session_factory)
    assert succeeded == 1
    db_async.expire_all()
    good_row = await db_async.get(ExternalCalendarFeed, uuid.UUID(good["id"]))
    bad_row = await db_async.get(ExternalCalendarFeed, uuid.UUID(bad.json()["id"]))
    assert good_row is not None
    assert bad_row is not None
    assert good_row.last_success_at is not None
    assert good_row.last_error is None
    assert bad_row.last_attempt_at is not None
    assert bad_row.last_error == external_calendar.ERROR_FETCH_FAILED
    assert bad_row.last_success_at is None


@pytest.mark.usefixtures("public_dns")
async def test_an_unexpected_read_error_is_a_recorded_failure_not_a_500(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    studio = await _studio(db_async, async_client)
    feed = await _connect(async_client, studio)
    _routed_client(
        monkeypatch, {SECRET_PATH: _ics((_stamp(utc_at(10)), _stamp(utc_at(11))))}
    )

    def boom(_body: bytes, _zone_name: str, _now: datetime) -> Any:
        raise RuntimeError("secret detail that must not leak")

    monkeypatch.setattr(external_calendar, "_read_busy", boom)
    response = await async_client.post(
        f"{API}/org/external-calendars/{feed['id']}/refresh", headers=studio.headers
    )
    assert response.status_code == 200, response.text
    assert response.json()["last_error"] == external_calendar.ERROR_FETCH_FAILED
    assert "secret detail" not in response.text


@pytest.mark.usefixtures("public_dns")
async def test_two_concurrent_refreshes_fetch_once_and_one_is_refused(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    studio = await _studio(db_async, async_client)
    feed = await _connect(async_client, studio)
    seen = _feed_client(monkeypatch, _ics((_stamp(utc_at(10)), _stamp(utc_at(11)))))

    first, second = await asyncio.gather(
        async_client.post(
            f"{API}/org/external-calendars/{feed['id']}/refresh", headers=studio.headers
        ),
        async_client.post(
            f"{API}/org/external-calendars/{feed['id']}/refresh", headers=studio.headers
        ),
    )
    assert sorted([first.status_code, second.status_code]) == [200, 409]
    assert len(seen) == 1


@pytest.mark.usefixtures("public_dns")
async def test_an_organisation_has_a_limit_on_external_calendars(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(external_calendar, "MAX_FEEDS_PER_ORGANISATION", 1)
    studio = await _studio(db_async, async_client)
    await _connect(async_client, studio)
    other = await _second_provider(async_client, studio)
    response = await async_client.post(
        f"{API}/org/external-calendars",
        headers=studio.headers,
        json={"provider_id": other, "url": URL},
    )
    assert response.status_code == 409, response.text
    assert "EXTERNAL_CALENDAR_LIMIT" in response.text


def _slow_routed_client(
    monkeypatch: pytest.MonkeyPatch,
    bodies: dict[str, bytes],
    *,
    delay: float,
    log: list[str],
    in_flight: list[int] | None = None,
) -> None:
    """Serve bodies per path after a delay, recording each request and the peak
    number in flight (``in_flight[0]`` current, ``in_flight[1]`` peak)."""

    async def handler(request: httpx.Request) -> httpx.Response:
        log.append(request.url.path)
        if in_flight is not None:
            in_flight[0] += 1
            in_flight[1] = max(in_flight[1], in_flight[0])
        try:
            await asyncio.sleep(delay)  # sleep-ok: stub that stalls
        finally:
            if in_flight is not None:
                in_flight[0] -= 1
        return httpx.Response(200, content=bodies[request.url.path])

    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(
        external_calendar,
        "client",
        lambda: httpx.AsyncClient(transport=transport, trust_env=False),
    )


@pytest.mark.usefixtures("public_dns")
async def test_the_run_budget_defers_feeds_that_would_start_late(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.database import async_session_factory

    studio = await _studio(db_async, async_client)
    await _connect(async_client, studio, url=f"https://{HOST}/ics/a.ics")
    second = await _second_provider(async_client, studio)
    await async_client.post(
        f"{API}/org/external-calendars",
        headers=studio.headers,
        json={"provider_id": second, "url": f"https://{HOST}/ics/b.ics"},
    )
    body = _ics((_stamp(utc_at(10)), _stamp(utc_at(11))))
    log: list[str] = []
    _slow_routed_client(
        monkeypatch, {"/ics/a.ics": body, "/ics/b.ics": body}, delay=0.2, log=log
    )
    monkeypatch.setattr(external_calendar, "WORKER_CONCURRENCY", 1)
    # A scripted clock: the run starts at 0, the first feed is started at 0 and the
    # second is checked at 300 s, past the budget. No timing or DB startup involved.
    readings = iter([0.0, 0.0, 300.0])
    succeeded = await external_calendar.refresh_due_feeds(
        async_session_factory, clock=lambda: next(readings)
    )
    assert succeeded == 1
    assert len(log) == 1, "the second feed must wait for the next run"


@pytest.mark.usefixtures("public_dns")
async def test_feeds_are_read_least_recently_attempted_first(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.database import async_session_factory

    studio = await _studio(db_async, async_client)
    await _connect(async_client, studio, url=f"https://{HOST}/ics/never.ics")
    second = await _second_provider(async_client, studio)
    old = await async_client.post(
        f"{API}/org/external-calendars",
        headers=studio.headers,
        json={"provider_id": second, "url": f"https://{HOST}/ics/old.ics"},
    )
    third = await _second_provider(async_client, studio)
    recent = await async_client.post(
        f"{API}/org/external-calendars",
        headers=studio.headers,
        json={"provider_id": third, "url": f"https://{HOST}/ics/recent.ics"},
    )
    await db_async.execute(
        update(ExternalCalendarFeed)
        .where(ExternalCalendarFeed.id == uuid.UUID(old.json()["id"]))
        .values(last_attempt_at=utc_now() - timedelta(days=2))
    )
    await db_async.execute(
        update(ExternalCalendarFeed)
        .where(ExternalCalendarFeed.id == uuid.UUID(recent.json()["id"]))
        .values(last_attempt_at=utc_now() - timedelta(hours=1))
    )
    await db_async.commit()
    body = _ics((_stamp(utc_at(10)), _stamp(utc_at(11))))
    log: list[str] = []
    _slow_routed_client(
        monkeypatch,
        {
            "/ics/never.ics": body,
            "/ics/old.ics": body,
            "/ics/recent.ics": body,
        },
        delay=0,
        log=log,
    )
    monkeypatch.setattr(external_calendar, "WORKER_CONCURRENCY", 1)
    await external_calendar.refresh_due_feeds(async_session_factory)
    assert log == ["/ics/never.ics", "/ics/old.ics", "/ics/recent.ics"]


@pytest.mark.usefixtures("public_dns")
async def test_a_failing_feed_moves_to_the_back_after_its_attempt(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.database import async_session_factory

    studio = await _studio(db_async, async_client)
    await _connect(async_client, studio, url=f"https://{HOST}/ics/failing.ics")
    second = await _second_provider(async_client, studio)
    await async_client.post(
        f"{API}/org/external-calendars",
        headers=studio.headers,
        json={"provider_id": second, "url": f"https://{HOST}/ics/good.ics"},
    )
    body = _ics((_stamp(utc_at(10)), _stamp(utc_at(11))))
    await db_async.execute(
        update(ExternalCalendarFeed)
        .where(ExternalCalendarFeed.organisation_id == studio.org_id)
        .where(ExternalCalendarFeed.url.endswith("/ics/good.ics"))
        .values(last_attempt_at=utc_now() - timedelta(days=1))
    )
    await db_async.commit()
    monkeypatch.setattr(external_calendar, "WORKER_CONCURRENCY", 1)
    # Run 1: failing (never attempted, so first) fails; good is read after it.
    log: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        log.append(request.url.path)
        if request.url.path == "/ics/failing.ics":
            return httpx.Response(500)
        return httpx.Response(200, content=body)

    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(
        external_calendar,
        "client",
        lambda: httpx.AsyncClient(transport=transport, trust_env=False),
    )
    await external_calendar.refresh_due_feeds(async_session_factory)
    assert log == ["/ics/failing.ics", "/ics/good.ics"]
    # Run 2: a feed added since has never been attempted, so it goes first.
    third = await _second_provider(async_client, studio)
    await async_client.post(
        f"{API}/org/external-calendars",
        headers=studio.headers,
        json={"provider_id": third, "url": f"https://{HOST}/ics/fresh.ics"},
    )
    log.clear()
    await external_calendar.refresh_due_feeds(async_session_factory)
    # Never attempted first, then least recently attempted: the failing feed is no
    # longer at the front once a newer feed exists.
    assert log == ["/ics/fresh.ics", "/ics/failing.ics", "/ics/good.ics"]


@pytest.mark.usefixtures("public_dns")
async def test_one_organisation_never_holds_more_than_one_slot(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.database import async_session_factory

    studio = await _studio(db_async, async_client)
    await _connect(async_client, studio, url=f"https://{HOST}/ics/a.ics")
    second = await _second_provider(async_client, studio)
    await async_client.post(
        f"{API}/org/external-calendars",
        headers=studio.headers,
        json={"provider_id": second, "url": f"https://{HOST}/ics/b.ics"},
    )
    body = _ics((_stamp(utc_at(10)), _stamp(utc_at(11))))
    in_flight = [0, 0]
    log: list[str] = []
    _slow_routed_client(
        monkeypatch,
        {"/ics/a.ics": body, "/ics/b.ics": body},
        delay=0.05,
        log=log,
        in_flight=in_flight,
    )
    monkeypatch.setattr(external_calendar, "WORKER_CONCURRENCY", 5)
    await external_calendar.refresh_due_feeds(async_session_factory)
    assert sorted(log) == ["/ics/a.ics", "/ics/b.ics"], "each feed read exactly once"
    assert in_flight[1] == 1, "one organisation never holds more than one slot"


async def test_dns_resolution_is_inside_the_fetch_deadline(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def slow_dns(_host: str) -> list[str]:
        await asyncio.sleep(5)  # sleep-ok: stub that stalls
        return [PUBLIC_ADDRESS]

    monkeypatch.setattr(ssrf, "resolve_host", slow_dns)
    monkeypatch.setattr(external_calendar, "FETCH_DEADLINE_SECONDS", 0.2)
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _request: httpx.Response(200)),
        trust_env=False,
    ) as http:
        started = time.perf_counter()
        with pytest.raises(external_calendar.FeedFetchError) as caught:
            await external_calendar._fetch_body(URL, http)
        elapsed = time.perf_counter() - started
    assert caught.value.code == external_calendar.ERROR_FETCH_FAILED
    assert elapsed < 3.0, f"DNS was not bounded by the deadline ({elapsed:.2f}s)"


# --- Review follow-ups (#1977): clients, supersession, failed runs, limits --------


async def test_each_feed_read_uses_its_own_client(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Two hosts on one address must never share a pooled connection."""
    from src.database import async_session_factory

    other_host = "other.example.test"

    async def resolve(host: str) -> list[str]:
        return [PUBLIC_ADDRESS] if host in {HOST, other_host} else []

    monkeypatch.setattr(ssrf, "resolve_host", resolve)
    studio = await _studio(db_async, async_client)
    await _connect(async_client, studio, url=f"https://{HOST}/ics/a.ics")
    second = await _second_provider(async_client, studio)
    await async_client.post(
        f"{API}/org/external-calendars",
        headers=studio.headers,
        json={"provider_id": second, "url": f"https://{other_host}/ics/b.ics"},
    )
    body = _ics((_stamp(utc_at(10)), _stamp(utc_at(11))))
    created: list[httpx.AsyncClient] = []

    def factory() -> httpx.AsyncClient:
        transport = httpx.MockTransport(
            lambda _request: httpx.Response(200, content=body)
        )
        made = httpx.AsyncClient(transport=transport, trust_env=False)
        created.append(made)
        return made

    monkeypatch.setattr(external_calendar, "client", factory)
    await external_calendar.refresh_due_feeds(async_session_factory)
    assert len(created) == 2
    assert created[0] is not created[1]
    assert all(made.is_closed for made in created)


@pytest.mark.usefixtures("public_dns")
async def test_a_result_for_a_superseded_attempt_is_not_stored(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
) -> None:
    studio = await _studio(db_async, async_client)
    feed = await _connect(async_client, studio)
    feed_id = uuid.UUID(feed["id"])
    current = utc_now()
    await db_async.execute(
        update(ExternalCalendarFeed)
        .where(ExternalCalendarFeed.id == feed_id)
        .values(last_attempt_at=current)
    )
    await db_async.commit()
    reading = ics_reader.FeedReading(busy=[(utc_at(10), utc_at(11))])
    stored = await external_calendar._store_result(
        db_async,
        feed_id,
        outcome=external_calendar.ReadOutcome(reading, None),
        attempted_at=current - timedelta(minutes=5),
    )
    assert stored is False
    await db_async.commit()
    count = await db_async.scalar(
        select(func.count())
        .select_from(ExternalBusyPeriod)
        .where(ExternalBusyPeriod.feed_id == feed_id)
    )
    assert count == 0


@pytest.mark.usefixtures("public_dns")
async def test_a_run_that_stores_nothing_is_a_failed_run(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.database import async_session_factory

    studio = await _studio(db_async, async_client)
    await _connect(async_client, studio)
    _feed_client(monkeypatch, _ics((_stamp(utc_at(10)), _stamp(utc_at(11)))))

    async def broken(*_args: object, **_kwargs: object) -> bool:
        raise RuntimeError("database unavailable")

    monkeypatch.setattr(external_calendar, "_store_result", broken)
    with pytest.raises(external_calendar.ExternalCalendarStoreError):
        await external_calendar.refresh_due_feeds(async_session_factory)


@pytest.mark.usefixtures("public_dns")
async def test_a_truncated_body_keeps_the_last_busy_time(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.database import async_session_factory

    studio = await _studio(db_async, async_client)
    feed = await _connect(async_client, studio, url=f"https://{HOST}/ics/a.ics")
    good = _ics((_stamp(utc_at(10)), _stamp(utc_at(11))))
    bodies = {"/ics/a.ics": good}
    _routed_client(monkeypatch, bodies)
    await external_calendar.refresh_due_feeds(async_session_factory)

    bodies["/ics/a.ics"] = good[: good.rindex(b"END:VCALENDAR")]
    await external_calendar.refresh_due_feeds(async_session_factory)

    db_async.expire_all()
    row = await db_async.get(ExternalCalendarFeed, uuid.UUID(feed["id"]))
    assert row is not None
    assert row.last_error == external_calendar.ERROR_NOT_CALENDAR
    count = await db_async.scalar(
        select(func.count())
        .select_from(ExternalBusyPeriod)
        .where(ExternalBusyPeriod.feed_id == row.id)
    )
    assert count == 1


async def test_concurrent_creates_cannot_pass_the_organisation_limit(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(external_calendar, "MAX_FEEDS_PER_ORGANISATION", 1)
    studio = await _studio(db_async, async_client)
    first = await _second_provider(async_client, studio)
    second = await _second_provider(async_client, studio)

    def create(provider: str) -> Any:
        return async_client.post(
            f"{API}/org/external-calendars",
            headers=studio.headers,
            json={"provider_id": provider, "url": URL},
        )

    responses = await asyncio.gather(create(first), create(second))
    assert sorted(response.status_code for response in responses) == [201, 409]


async def test_a_control_character_in_the_address_is_refused_without_echo(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    response = await async_client.post(
        f"{API}/org/external-calendars",
        headers=studio.headers,
        json={
            "provider_id": studio.provider_id,
            "url": f"https://{HOST}/ics/a\u0000b.ics",
        },
    )
    assert response.status_code == 422, response.text
    assert HOST not in response.text
    assert "ics/a" not in response.text


@pytest.mark.usefixtures("public_dns")
async def test_a_claim_matches_only_an_enabled_feed_with_no_newer_attempt(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
) -> None:
    from src.database import async_session_factory

    studio = await _studio(db_async, async_client)
    feed = await _connect(async_client, studio)
    feed_id = uuid.UUID(feed["id"])
    now = utc_now()
    assert await external_calendar._claim_attempt(async_session_factory, feed_id, now)
    # The same attempt time is not strictly newer than the recorded one.
    assert not await external_calendar._claim_attempt(
        async_session_factory, feed_id, now
    )
    await db_async.execute(
        update(ExternalCalendarFeed)
        .where(ExternalCalendarFeed.id == feed_id)
        .values(enabled=False)
    )
    await db_async.commit()
    later = now + timedelta(seconds=5)
    assert not await external_calendar._claim_attempt(
        async_session_factory, feed_id, later
    )


@pytest.mark.usefixtures("public_dns")
async def test_one_failed_store_does_not_stop_the_other_feeds(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.database import async_session_factory

    studio = await _studio(db_async, async_client)
    first = await _connect(async_client, studio, url=f"https://{HOST}/ics/a.ics")
    other = await _second_provider(async_client, studio)
    second = await async_client.post(
        f"{API}/org/external-calendars",
        headers=studio.headers,
        json={"provider_id": other, "url": f"https://{HOST}/ics/b.ics"},
    )
    assert second.status_code == 201, second.text
    _feed_client(monkeypatch, _ics((_stamp(utc_at(10)), _stamp(utc_at(11)))))
    failing_id = first["id"]
    original = external_calendar._store_result

    async def selective(
        session: AsyncSession, feed_id: uuid.UUID, **kwargs: Any
    ) -> bool:
        if str(feed_id) == failing_id:
            raise RuntimeError("database unavailable")
        return await original(session, feed_id, **kwargs)

    monkeypatch.setattr(external_calendar, "_store_result", selective)
    with pytest.raises(external_calendar.ExternalCalendarStoreError):
        await external_calendar.refresh_due_feeds(async_session_factory)
    db_async.expire_all()
    stored = await db_async.scalar(
        select(func.count())
        .select_from(ExternalBusyPeriod)
        .where(ExternalBusyPeriod.feed_id == uuid.UUID(second.json()["id"]))
    )
    assert stored == 1, "the other feed is still processed and stored"


@pytest.mark.usefixtures("public_dns")
async def test_feed_parsing_runs_off_the_event_loop_thread(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Recurrence expansion is CPU-bound: it must not block the event loop (#2473)."""
    _routed_client(
        monkeypatch, {SECRET_PATH: _ics((_stamp(utc_at(10)), _stamp(utc_at(11))))}
    )
    original = external_calendar._read_busy
    threads: list[int] = []

    def read(body: bytes, zone_name: str, now: datetime) -> Any:
        threads.append(threading.get_ident())
        return original(body, zone_name, now)

    monkeypatch.setattr(external_calendar, "_read_busy", read)
    outcome = await external_calendar.read_target(URL, "America/Grenada", utc_now())
    assert outcome.error is None
    assert outcome.reading is not None
    assert threads
    assert threads[0] != threading.get_ident()
