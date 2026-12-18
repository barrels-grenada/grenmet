"""Uptime history for the GMS QMS availability targets.

Website at least 99.5 percent, CAP feed at least 99.9 percent. The worker probes
each public URL and stores the outcome; ``availability`` turns a date range into a
percentage. A probe never follows a redirect to another host.
"""

import logging
import time
from dataclasses import dataclass
from datetime import datetime, timedelta
from urllib.parse import urljoin, urlsplit

import httpx
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.config import settings
from src.utils.datetime import utc_now

from .config import monitoring_settings
from .models import UptimeCheck

logger = logging.getLogger(__name__)

WEBSITE = "gms_website"
CAP_FEED = "cap_feed"
#: QMS targets, in percent.
TARGETS_PERCENT = {WEBSITE: 99.5, CAP_FEED: 99.9}
MAX_REDIRECTS = 3
_CAP_FEED_PATH = "/api/cap/latest-active"


@dataclass(frozen=True)
class Availability:
    target: str
    checks: int
    ok_checks: int
    percent: float | None  # None when no checks fall in the range


@dataclass(frozen=True)
class ProbeResult:
    ok: bool
    status: int | None
    latency_ms: int | None


def configured_urls() -> dict[str, str]:
    """Target name to URL for each target that has one."""
    urls: dict[str, str] = {}
    if monitoring_settings.UPTIME_WEBSITE_URL:
        urls[WEBSITE] = monitoring_settings.UPTIME_WEBSITE_URL
    cap = monitoring_settings.UPTIME_CAP_FEED_URL
    if not cap and settings.ENVIRONMENT != "local" and settings.API_BASE_URL:
        cap = str(settings.API_BASE_URL).rstrip("/") + _CAP_FEED_PATH
    if cap:
        urls[CAP_FEED] = cap
    return urls


async def probe(
    client: httpx.AsyncClient, url: str, *, max_redirects: int = MAX_REDIRECTS
) -> ProbeResult:
    """GET ``url`` (body not read). Redirects are followed only within the same host."""
    started = time.monotonic()
    status: int | None = None
    current = url
    try:
        for _ in range(max_redirects + 1):
            async with client.stream("GET", current, follow_redirects=False) as resp:
                status = resp.status_code
                location = resp.headers.get("location")
            if status in {301, 302, 303, 307, 308} and location:
                nxt = urljoin(current, location)
                if urlsplit(nxt).hostname != urlsplit(url).hostname:
                    return ProbeResult(False, status, _ms(started))
                current = nxt
                continue
            return ProbeResult(200 <= status < 400, status, _ms(started))
        return ProbeResult(False, status, _ms(started))
    except httpx.HTTPError, httpx.InvalidURL, ValueError:
        # A bad Location header or URL fails this target only.
        return ProbeResult(False, status, None)


def _ms(started: float) -> int:
    return round((time.monotonic() - started) * 1000)


async def run_checks(
    session: AsyncSession, *, client: httpx.AsyncClient | None = None
) -> int:
    """Probe every configured target and add one row each. The caller commits."""
    urls = configured_urls()
    if not urls:
        return 0
    owned = client is None
    http = client or httpx.AsyncClient(
        timeout=httpx.Timeout(monitoring_settings.UPTIME_TIMEOUT_SECONDS, connect=5.0),
        headers={"User-Agent": "barrels-uptime/1"},
    )
    try:
        for target, url in urls.items():
            result = await probe(http, url)
            if not result.ok:
                logger.warning(
                    "Uptime check failed",
                    extra={"target": target, "status": result.status},
                )
            session.add(
                UptimeCheck(
                    target=target,
                    checked_at=utc_now(),
                    ok=result.ok,
                    status=result.status,
                    latency_ms=result.latency_ms,
                )
            )
    finally:
        if owned:
            await http.aclose()
    return len(urls)


async def availability(
    session: AsyncSession, *, target: str, start: datetime, end: datetime
) -> Availability:
    """Share of passing checks with ``start <= checked_at < end`` (naive UTC)."""
    total, passed = (
        await session.execute(
            select(
                func.count(),
                func.count().filter(UptimeCheck.ok.is_(True)),
            ).where(
                UptimeCheck.target == target,
                UptimeCheck.checked_at >= start,
                UptimeCheck.checked_at < end,
            )
        )
    ).one()
    percent = round(passed * 100 / total, 3) if total else None
    return Availability(target, total, passed, percent)


async def purge_old(session: AsyncSession, *, now: datetime | None = None) -> int:
    """Delete rows older than the retention window. The caller commits."""
    moment = now or utc_now()
    cutoff = moment - timedelta(days=monitoring_settings.UPTIME_RETENTION_DAYS)
    result = await session.execute(
        delete(UptimeCheck).where(UptimeCheck.checked_at < cutoff)
    )
    return int(getattr(result, "rowcount", 0) or 0)
