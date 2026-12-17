"""External ICS calendars: a provider's busy time from another system (issue #1977).

A business that already uses another booking tool keeps that tool's calendar for
each provider. The business gives Barrels Bookings the calendar's https address;
the worker reads it every 15 minutes and stores the busy periods, which availability
subtracts exactly like time off. Nothing from the calendar is stored except the
busy times: no title, description, location or attendee.

Trust rules:

- The address is a secret token. It is stored as given, never logged, never sent to
  Sentry and never echoed back (responses show the host only, see ``mask_url``).
- Every fetch goes through the outbound guard: https only, no credentials, every
  resolved address public (``src.webhooks_out.ssrf``), connection pinned to the
  checked address, redirects refused, a total deadline that includes DNS, and a
  size cap (``src.webhooks_out.pinned_fetch``). Each feed read uses its own HTTP client, so no
  connection is ever shared between two feeds. No database transaction is open
  during a read.
- A failed or incomplete read keeps the last known busy periods and records a short
  error code. Availability keeps subtracting them, and Studio shows the feed as
  ``stale``. A stale feed is never treated as all free.
- A result is stored only if the attempt it belongs to is still the feed's current
  attempt, so a newer manual refresh is never overwritten.
- One feed's failure never stops the others in the same worker run. A run in which
  no result could be stored at all is a failed run.
"""

import asyncio
import logging
import time
import uuid
from collections import Counter, defaultdict
from collections.abc import Callable
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any, cast
from urllib.parse import urlsplit

import httpx
from sqlalchemy import delete, func, or_, select, text, update
from sqlalchemy.engine import CursorResult
from sqlalchemy.ext.asyncio import AsyncSession

from src.utils.datetime import utc_now
from src.utils.timezones import zone
from src.webhooks_out import ssrf
from src.webhooks_out.pinned_fetch import PinnedFetchError, fetch_pinned

from . import ics_reader
from .exceptions import (
    BookingConflictError,
    BookingNotFoundError,
    BookingValidationError,
    ExternalCalendarLimitError,
)
from .models import (
    BookingProfile,
    ExternalBusyPeriod,
    ExternalCalendarFeed,
    Provider,
)

logger = logging.getLogger(__name__)

# httpx logs every request line, with its full URL, at INFO. A feed URL is a secret
# token, so httpx's own request lines stay at WARNING for the whole process.
logging.getLogger("httpx").setLevel(logging.WARNING)

MAX_FEED_BYTES = 2 * 1024 * 1024
#: Total time for one feed read, from DNS to the last byte (httpx's own timeout is
#: per read, so it does not bound a slow-drip response).
FETCH_DEADLINE_SECONDS = 20.0
#: No new feed read starts after this many seconds into a run. The worker job times
#: out at 300 s; a feed left for the next run is read then.
RUN_BUDGET_SECONDS = 240.0
#: How long a result store waits for a row lock before failing (the next run retries).
STORE_LOCK_TIMEOUT = "5s"
#: Busy time is read from one day ago to this far ahead: beyond the longest booking
#: horizon (365 days) plus a month, so no bookable day lacks its busy time.
HORIZON_BEFORE = timedelta(days=1)
HORIZON_AFTER = timedelta(days=400)
#: "Refresh now" is refused this soon after the last attempt.
REFRESH_COOLDOWN = timedelta(minutes=1)
MAX_FEEDS_PER_ORGANISATION = 50
WORKER_CONCURRENCY = 5
DEFAULT_ZONE = "America/Grenada"

#: Short error codes stored in ``last_error``. Never the remote text.
ERROR_UNSAFE_URL = "unsafe_url"
ERROR_FETCH_FAILED = "fetch_failed"
ERROR_NOT_CALENDAR = "not_calendar"


class FeedFetchError(Exception):
    """The feed could not be read; ``code`` is the short error code to record."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


class ExternalCalendarStoreError(Exception):
    """Feeds were read but no result could be stored in this run (a failed run)."""


@dataclass(frozen=True)
class FeedView:
    """What Studio may see of a feed: the masked address and the stale flag."""

    id: uuid.UUID
    provider_id: uuid.UUID
    url_masked: str
    enabled: bool
    stale_after_minutes: int
    last_attempt_at: datetime | None
    last_success_at: datetime | None
    last_error: str | None
    recurring_skipped: int
    invalid_events: int
    stale: bool
    created_at: datetime


@dataclass(frozen=True)
class RefreshClaim:
    """A read this request won. ``attempted_at`` identifies the attempt in the row."""

    feed_id: uuid.UUID
    url: str = field(repr=False)
    zone_name: str
    attempted_at: datetime


@dataclass(frozen=True)
class ReadOutcome:
    """The result of reading one feed, before it is stored."""

    reading: ics_reader.FeedReading | None
    error: str | None


@dataclass(frozen=True)
class _Target:
    """One enabled feed to read in a run. ``url`` is kept out of ``repr``."""

    feed_id: uuid.UUID
    org_id: str
    url: str = field(repr=False)
    zone_name: str


def mask_url(url: str) -> str:
    """The https host and nothing else: the path and query are secrets."""
    host = urlsplit(url).hostname or "unknown-host"
    return f"https://{host}/…"


def is_stale(feed: ExternalCalendarFeed, now: datetime) -> bool:
    """An enabled feed whose last success is older than its window, or never was."""
    if not feed.enabled:
        return False
    if feed.last_success_at is None:
        return True
    return now - feed.last_success_at > timedelta(minutes=feed.stale_after_minutes)


def to_view(feed: ExternalCalendarFeed, now: datetime | None = None) -> FeedView:
    return FeedView(
        id=feed.id,
        provider_id=feed.provider_id,
        url_masked=mask_url(feed.url),
        enabled=feed.enabled,
        stale_after_minutes=feed.stale_after_minutes,
        last_attempt_at=feed.last_attempt_at,
        last_success_at=feed.last_success_at,
        last_error=feed.last_error,
        recurring_skipped=feed.recurring_skipped,
        invalid_events=feed.invalid_events,
        stale=is_stale(feed, now or utc_now()),
        created_at=feed.created_at,
    )


def _check_shape(url: str) -> None:
    """Shape only, no network: a bad address is refused when it is saved. The
    messages never repeat the address."""
    if any(ord(char) < 32 or ord(char) == 127 for char in url):
        raise BookingValidationError(
            "The address contains characters that are not allowed"
        )
    try:
        ssrf.parse_url(url)
    except ssrf.UnsafeTargetError as exc:
        raise BookingValidationError(str(exc)) from None


async def get_feed(
    session: AsyncSession, feed_id: uuid.UUID, *, organisation_id: str
) -> ExternalCalendarFeed:
    feed = await session.scalar(
        select(ExternalCalendarFeed).where(
            ExternalCalendarFeed.id == feed_id,
            ExternalCalendarFeed.organisation_id == organisation_id,
        )
    )
    if feed is None:
        raise BookingNotFoundError("External calendar")
    return feed


async def list_feeds(
    session: AsyncSession, organisation_id: str, now: datetime | None = None
) -> list[FeedView]:
    rows = await session.scalars(
        select(ExternalCalendarFeed)
        .where(ExternalCalendarFeed.organisation_id == organisation_id)
        .order_by(ExternalCalendarFeed.created_at)
    )
    return [to_view(feed, now) for feed in rows]


async def create_feed(
    session: AsyncSession,
    *,
    organisation_id: str,
    created_by: uuid.UUID,
    provider_id: uuid.UUID,
    url: str,
    enabled: bool,
    stale_after_minutes: int,
) -> ExternalCalendarFeed:
    # Creates for one organisation are serialised until this transaction ends, so the
    # count below cannot be raced past the limit by concurrent requests.
    await session.execute(
        text("SELECT pg_advisory_xact_lock(hashtext(:key))"),
        {"key": f"external-calendar:{organisation_id}"},
    )
    provider = await session.scalar(
        select(Provider.id).where(
            Provider.id == provider_id, Provider.organisation_id == organisation_id
        )
    )
    if provider is None:
        raise BookingNotFoundError("Provider")
    count = await session.scalar(
        select(func.count())
        .select_from(ExternalCalendarFeed)
        .where(ExternalCalendarFeed.organisation_id == organisation_id)
    )
    if (count or 0) >= MAX_FEEDS_PER_ORGANISATION:
        raise ExternalCalendarLimitError(MAX_FEEDS_PER_ORGANISATION)
    _check_shape(url)
    existing = await session.scalar(
        select(ExternalCalendarFeed.id).where(
            ExternalCalendarFeed.provider_id == provider_id
        )
    )
    if existing is not None:
        raise BookingConflictError("This provider already has an external calendar")
    now = utc_now()
    feed = ExternalCalendarFeed(
        organisation_id=organisation_id,
        provider_id=provider_id,
        url=url.strip(),
        enabled=enabled,
        stale_after_minutes=stale_after_minutes,
        created_by=created_by,
        created_at=now,
        updated_at=now,
        recurring_skipped=0,
        invalid_events=0,
    )
    session.add(feed)
    await session.flush()
    return feed


async def update_feed(
    session: AsyncSession,
    feed_id: uuid.UUID,
    *,
    organisation_id: str,
    enabled: bool | None,
    stale_after_minutes: int | None,
) -> ExternalCalendarFeed:
    feed = await get_feed(session, feed_id, organisation_id=organisation_id)
    if enabled is not None:
        feed.enabled = enabled
    if stale_after_minutes is not None:
        feed.stale_after_minutes = stale_after_minutes
    feed.updated_at = utc_now()
    await session.flush()
    return feed


async def delete_feed(
    session: AsyncSession, feed_id: uuid.UUID, *, organisation_id: str
) -> None:
    feed = await get_feed(session, feed_id, organisation_id=organisation_id)
    await session.delete(feed)
    await session.flush()


async def claim_refresh(
    session: AsyncSession,
    feed_id: uuid.UUID,
    *,
    organisation_id: str,
    now: datetime | None = None,
) -> RefreshClaim:
    """Win the right to read a feed now, atomically, before any network call.

    One UPDATE sets ``last_attempt_at`` only when the cooldown has passed, so two
    concurrent requests cannot both win: the second waits on the row lock and then
    matches nothing. The caller commits right after, so no transaction is open
    while the feed is fetched.
    """
    moment = now or utc_now()
    zone_name = await session.scalar(
        select(BookingProfile.timezone).where(
            BookingProfile.organisation_id == organisation_id
        )
    )
    claimed = (
        await session.execute(
            update(ExternalCalendarFeed)
            .where(
                ExternalCalendarFeed.id == feed_id,
                ExternalCalendarFeed.organisation_id == organisation_id,
                or_(
                    ExternalCalendarFeed.last_attempt_at.is_(None),
                    ExternalCalendarFeed.last_attempt_at < moment - REFRESH_COOLDOWN,
                ),
            )
            .values(last_attempt_at=moment)
            .returning(ExternalCalendarFeed.id, ExternalCalendarFeed.url)
            .execution_options(synchronize_session=False)
        )
    ).one_or_none()
    if claimed is None:
        # Not found (404) or read a moment ago (409). Nothing was changed.
        await get_feed(session, feed_id, organisation_id=organisation_id)
        raise BookingConflictError("This calendar was refreshed a moment ago")
    return RefreshClaim(
        claimed.id, claimed.url, zone_name or DEFAULT_ZONE, attempted_at=moment
    )


async def _fetch_body(url: str, client: httpx.AsyncClient) -> bytes:
    """GET the feed through the outbound guard. Raises ``FeedFetchError``.

    The whole read, DNS resolution included, is inside ``FETCH_DEADLINE_SECONDS``.
    """
    try:
        async with asyncio.timeout(FETCH_DEADLINE_SECONDS):
            try:
                _, addresses = await ssrf.check_url(url)
            except ssrf.UnsafeTargetError:
                raise FeedFetchError(ERROR_UNSAFE_URL) from None
            try:
                fetched = await fetch_pinned(
                    client,
                    url,
                    address=addresses[0],
                    max_bytes=MAX_FEED_BYTES,
                    total_timeout=FETCH_DEADLINE_SECONDS,
                )
            except PinnedFetchError:
                # Never pass the refusal on: the caller sees only a fixed code.
                raise FeedFetchError(ERROR_FETCH_FAILED) from None
            return fetched.body
    except TimeoutError:
        raise FeedFetchError(ERROR_FETCH_FAILED) from None


def _read_busy(body: bytes, zone_name: str, now: datetime) -> ics_reader.FeedReading:
    try:
        return ics_reader.read_busy(
            body,
            zone=zone(zone_name),
            window_start=now - HORIZON_BEFORE,
            window_end=now + HORIZON_AFTER,
        )
    except ics_reader.IcsReadError:
        raise FeedFetchError(ERROR_NOT_CALENDAR) from None


async def read_target(url: str, zone_name: str, now: datetime) -> ReadOutcome:
    """Fetch and parse one feed with no database session open.

    Each read uses its own HTTP client: connection pools are keyed by address, so a
    shared pool could send one feed's request over a connection authenticated for
    another feed's host. Never raises: an unexpected failure is recorded as
    ``fetch_failed`` (its type name is logged, never the URL or the remote text).
    """
    try:
        async with client() as http:
            body = await _fetch_body(url, http)
        # Parsing and recurrence expansion are CPU-bound (bounded by the feed byte
        # cap and MAX_FEED_PERIODS): run them in a worker thread, off the loop.
        reading = await asyncio.to_thread(_read_busy, body, zone_name, now)
        return ReadOutcome(reading, None)
    except FeedFetchError as exc:
        return ReadOutcome(None, exc.code)
    except Exception as exc:
        logger.warning(
            "External calendar read failed unexpectedly",
            extra={"error_type": type(exc).__name__},
        )
        return ReadOutcome(None, ERROR_FETCH_FAILED)


async def _store_result(
    session: AsyncSession,
    feed_id: uuid.UUID,
    *,
    outcome: ReadOutcome,
    attempted_at: datetime,
) -> bool:
    """Record a read's result, only if ``attempted_at`` is still the feed's attempt.

    Busy periods are replaced only on success, in the same transaction. Returns False
    when a newer attempt (a manual refresh) owns the row, or the feed was deleted, so
    nothing was written. Waits at most ``STORE_LOCK_TIMEOUT`` for the row lock.
    """
    await session.execute(text(f"SET LOCAL lock_timeout = '{STORE_LOCK_TIMEOUT}'"))
    values: dict[str, object]
    if outcome.reading is None:
        values = {"last_error": outcome.error}
    else:
        values = {
            "last_success_at": attempted_at,
            "last_error": None,
            "recurring_skipped": outcome.reading.recurring_skipped,
            "invalid_events": outcome.reading.invalid_events,
        }
    result = cast(
        CursorResult[Any],
        await session.execute(
            update(ExternalCalendarFeed)
            .where(
                ExternalCalendarFeed.id == feed_id,
                ExternalCalendarFeed.last_attempt_at == attempted_at,
            )
            .values(**values)
            .execution_options(synchronize_session=False)
        ),
    )
    if result.rowcount == 0:
        return False
    if outcome.reading is not None:
        await session.execute(
            delete(ExternalBusyPeriod).where(ExternalBusyPeriod.feed_id == feed_id)
        )
        session.add_all(
            ExternalBusyPeriod(feed_id=feed_id, starts_at=start, ends_at=end)
            for start, end in outcome.reading.busy
        )
    await session.flush()
    return True


async def store_refresh(
    session: AsyncSession, claim: RefreshClaim, outcome: ReadOutcome
) -> FeedView:
    """Store a claimed read's result and return the feed's view. The route commits."""
    await _store_result(
        session, claim.feed_id, outcome=outcome, attempted_at=claim.attempted_at
    )
    feed = await session.get(
        ExternalCalendarFeed, claim.feed_id, populate_existing=True
    )
    if feed is None:
        raise BookingNotFoundError("External calendar")
    return to_view(feed, utc_now())


SessionFactory = Callable[[], AbstractAsyncContextManager[AsyncSession]]


async def _targets(session_factory: SessionFactory) -> list[_Target]:
    """Enabled feeds, least recently attempted first (fair rotation).

    A feed never attempted comes first, then the oldest attempt; ``id`` breaks ties.
    Every attempt moves the feed to the back, so a feed that keeps failing cannot hold
    the front of every run.
    """
    async with session_factory() as session:
        rows = await session.execute(
            select(
                ExternalCalendarFeed.id,
                ExternalCalendarFeed.organisation_id,
                ExternalCalendarFeed.url,
                BookingProfile.timezone,
            )
            .outerjoin(
                BookingProfile,
                BookingProfile.organisation_id == ExternalCalendarFeed.organisation_id,
            )
            .where(ExternalCalendarFeed.enabled.is_(True))
            .order_by(
                ExternalCalendarFeed.last_attempt_at.asc().nulls_first(),
                ExternalCalendarFeed.id.asc(),
            )
        )
        return [
            _Target(feed_id, org_id, url, timezone or DEFAULT_ZONE)
            for feed_id, org_id, url, timezone in rows.all()
        ]


async def _claim_attempt(
    session_factory: SessionFactory, feed_id: uuid.UUID, attempted_at: datetime
) -> bool:
    """Record that this run is reading the feed now, if that is still true.

    Matches only an enabled feed whose recorded attempt is older than ``attempted_at``
    (or none). Returns False, with nothing changed, when the feed was deleted or
    disabled or a newer attempt is already recorded, so no read starts for it.
    """
    async with session_factory() as session:
        result = cast(
            CursorResult[Any],
            await session.execute(
                update(ExternalCalendarFeed)
                .where(
                    ExternalCalendarFeed.id == feed_id,
                    ExternalCalendarFeed.enabled.is_(True),
                    or_(
                        ExternalCalendarFeed.last_attempt_at.is_(None),
                        ExternalCalendarFeed.last_attempt_at < attempted_at,
                    ),
                )
                .values(last_attempt_at=attempted_at)
                .execution_options(synchronize_session=False)
            ),
        )
        await session.commit()
    return result.rowcount == 1


async def refresh_due_feeds(
    session_factory: SessionFactory,
    *,
    clock: Callable[[], float] = time.monotonic,
) -> int:
    """Read enabled feeds (ARQ ``refresh_external_calendars``). Returns successes.

    Scheduling rules, so one tenant cannot starve the others:

    - feeds are read in ``_targets`` order;
    - no read starts after ``RUN_BUDGET_SECONDS`` on ``clock``; the rest wait;
    - an organisation has at most one read in flight, so its slow feeds never
      occupy more than one of the ``WORKER_CONCURRENCY`` slots.

    Each feed's attempt time is taken when its slot is acquired and recorded with a
    conditional claim; a feed whose claim does not match is not read. The result is
    stored only while that attempt is still the feed's current one. Every feed is
    processed even when some stores fail; if any store failed, the run then raises
    ``ExternalCalendarStoreError``. Only counts are logged.
    """
    targets = await _targets(session_factory)
    started = clock()
    gate = asyncio.Semaphore(WORKER_CONCURRENCY)
    org_locks: defaultdict[str, asyncio.Lock] = defaultdict(asyncio.Lock)

    async def one(target: _Target) -> str:
        async with org_locks[target.org_id], gate:
            if clock() - started > RUN_BUDGET_SECONDS:
                return "deferred"
            attempted_at = utc_now()
            try:
                claimed = await _claim_attempt(
                    session_factory, target.feed_id, attempted_at
                )
            except Exception as exc:
                logger.warning(
                    "External calendar attempt could not be recorded",
                    extra={"error_type": type(exc).__name__},
                )
                return "store_error"
            if not claimed:
                return "skipped"
            outcome = await read_target(target.url, target.zone_name, utc_now())
            try:
                async with session_factory() as session:
                    stored = await _store_result(
                        session,
                        target.feed_id,
                        outcome=outcome,
                        attempted_at=attempted_at,
                    )
                    await session.commit()
            except Exception as exc:
                logger.warning(
                    "External calendar result could not be stored",
                    extra={"error_type": type(exc).__name__},
                )
                return "store_error"
            if not stored:
                return "superseded"
            return "ok" if outcome.reading is not None else "failed"

    outcomes = Counter(
        result if isinstance(result, str) else "store_error"
        for result in await asyncio.gather(
            *(one(target) for target in targets), return_exceptions=True
        )
    )
    logger.info(
        "External calendars read: %d succeeded, %d failed, %d deferred, "
        "%d skipped, %d superseded, %d store errors",
        outcomes["ok"],
        outcomes["failed"],
        outcomes["deferred"],
        outcomes["skipped"],
        outcomes["superseded"],
        outcomes["store_error"],
    )
    if outcomes["store_error"]:
        raise ExternalCalendarStoreError(
            f"{outcomes['store_error']} external calendar results could not be stored"
        )
    return outcomes["ok"]


async def busy_exceptions(
    session: AsyncSession,
    provider_ids: list[uuid.UUID],
    *,
    window_start: datetime,
    window_end: datetime,
) -> list[tuple[uuid.UUID, datetime, datetime]]:
    """Stored busy periods of enabled feeds, as ``(provider_id, start, end)``.

    Availability subtracts these as time off. A stale feed still counts: its last
    known busy time is kept rather than dropped (Studio shows it as stale).
    """
    if not provider_ids:
        return []
    rows = await session.execute(
        select(
            ExternalCalendarFeed.provider_id,
            ExternalBusyPeriod.starts_at,
            ExternalBusyPeriod.ends_at,
        )
        .join(
            ExternalCalendarFeed, ExternalCalendarFeed.id == ExternalBusyPeriod.feed_id
        )
        .where(
            ExternalCalendarFeed.provider_id.in_(provider_ids),
            ExternalCalendarFeed.enabled.is_(True),
            ExternalBusyPeriod.starts_at < window_end,
            ExternalBusyPeriod.ends_at > window_start,
        )
    )
    return [(row.provider_id, row.starts_at, row.ends_at) for row in rows]


#: Client-level timeout for feed reads (httpx's implicit default was 5 s per phase); the
#: whole fetch is also bounded by ``FETCH_DEADLINE_SECONDS``.
FEED_CLIENT_TIMEOUT = httpx.Timeout(connect=5.0, read=5.0, write=5.0, pool=5.0)


def client() -> httpx.AsyncClient:
    """A new client for one feed read, ignoring proxy environment variables."""
    return httpx.AsyncClient(trust_env=False, timeout=FEED_CLIENT_TIMEOUT)
