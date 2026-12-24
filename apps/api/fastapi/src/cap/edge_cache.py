"""How long Cloudflare may keep a public CAP answer, and when it may outlive an outage.

A new, changed or cancelled warning must be readable within 15 seconds. The server's
own copy lives five seconds at most (``cache.PUBLIC_FEED_TTL_SECONDS``; publishing and
cancelling drop it at once) and Cloudflare's ten.

``stale-if-error`` is the outage copy. It works only without ``s-maxage``,
``must-revalidate`` and ``proxy-revalidate``, which forbid any stale answer
(docs/operations/cloudflare-storm-cache.md). Only an answer that says when it was
written gets one, and it ends when the first warning in it does: a kept copy can't
drop a warning that is over. An answer without a warning gets none, because during an
outage it would read as an all-clear.
"""

from collections.abc import Iterable
from datetime import datetime

from src.cap.common import _as_naive
from src.cap.schemas import CapAlertPublic

#: Cloudflare's copy, and with it a browser's: ``Age`` counts towards it.
EDGE_FRESH_SECONDS = 10
#: The longest an outage copy is served.
OUTAGE_COPY_SECONDS = 86_400

NO_OUTAGE_COPY = f"public, max-age={EDGE_FRESH_SECONDS}, stale-if-error=0"
#: For what no warning can end or change, such as a published CAP document.
FIXED_CONTENT = (
    f"public, max-age={EDGE_FRESH_SECONDS}, stale-if-error={OUTAGE_COPY_SECONDS}"
)


def first_expiry(alerts: Iterable[CapAlertPublic], now: datetime) -> datetime | None:
    """When the first part that is not over ends; None when no end is stated."""
    instant = _as_naive(now)
    ends = (
        _as_naive(info.expires)
        for alert in alerts
        for info in alert.info
        if info.expires is not None
    )
    return min((end for end in ends if end > instant), default=None)


def seconds_until(end: datetime | None, now: datetime, *, limit: int) -> int:
    """Whole seconds left until ``end``, at most ``limit`` and never negative."""
    if end is None:
        return limit
    left = int((_as_naive(end) - _as_naive(now)).total_seconds())
    return max(0, min(limit, left))


def dated_feed(*, has_warning: bool, ends: datetime | None, now: datetime) -> str:
    """The header of a feed that carries the time it was written."""
    fresh = seconds_until(ends, now, limit=EDGE_FRESH_SECONDS)
    if not has_warning:
        return f"public, max-age={fresh}, stale-if-error=0"
    # Counted from the end of the fresh time, so both together stop at ``ends``.
    kept = seconds_until(ends, now, limit=OUTAGE_COPY_SECONDS + fresh) - fresh
    return f"public, max-age={fresh}, stale-if-error={kept}"
