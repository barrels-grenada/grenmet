"""How long Cloudflare may keep a public CAP answer, and when it may outlive an outage.

A new, changed or cancelled warning must be readable within 15 seconds. The server's
own copy lives five seconds at most (``cache.PUBLIC_FEED_TTL_SECONDS``; publishing and
cancelling drop it at once) and Cloudflare's eight, both counted from the start of the
read. Two seconds are left for the way.

``stale-if-error`` is the outage copy. It works only without ``s-maxage``,
``must-revalidate`` and ``proxy-revalidate``, which forbid any stale answer
(docs/operations/cloudflare-storm-cache.md). Only an answer that says when it was
written gets one, and it ends when the first part in it starts or ends: a kept copy
can't add a warning that has begun or drop one that is over. An answer without a
warning gets none, because during an outage it would read as an all-clear. It lasts an
hour at most: each Cloudflare location keeps its own copy, and one that nobody asked for
since can hold a warning that was cancelled before the outage, or lack a newer one.
"""

import math
from collections.abc import Iterable
from datetime import datetime

from src.cap.common import _as_naive
from src.cap.leading import has_ended, is_all_clear
from src.cap.schemas import CapAlertPublic

#: Cloudflare's copy, and with it a browser's: ``Age`` counts towards it.
EDGE_FRESH_SECONDS = 8
#: The longest an outage copy of a warning is served.
OUTAGE_COPY_SECONDS = 3600
#: For pictures of hazards, which no warning can end or change.
ICONS = f"public, max-age={EDGE_FRESH_SECONDS}, stale-if-error=86400"


def _fresh(started: datetime, now: datetime) -> int:
    """What is left of the eight seconds after a read that began at ``started``."""
    spent = (_as_naive(now) - _as_naive(started)).total_seconds()
    return max(0, EDGE_FRESH_SECONDS - math.ceil(spent))


def undated(*, started: datetime, now: datetime) -> str:
    """The header of an answer that doesn't tell its age: no outage copy."""
    return f"public, max-age={_fresh(started, now)}, stale-if-error=0"


def has_warning(alerts: Iterable[CapAlertPublic], now: datetime) -> bool:
    """Whether a part that is not over warns. An All Clear alone does not."""
    instant = _as_naive(now)
    return any(
        not is_all_clear(info) and not has_ended(info, instant)
        for alert in alerts
        for info in alert.info
    )


def first_change(alerts: Iterable[CapAlertPublic], now: datetime) -> datetime | None:
    """When the first part starts or ends; None if never.

    A start counts in every feed. The map would leave out a warning that has begun
    since, and the RSS entry of an alert would still tell the part before it, which
    can be an All Clear.
    """
    instant = _as_naive(now)
    moments = (
        _as_naive(moment)
        for alert in alerts
        for info in alert.info
        for moment in (info.effective, info.expires)
        if moment is not None
    )
    return min((moment for moment in moments if moment > instant), default=None)


def seconds_until(end: datetime | None, now: datetime, *, limit: int) -> int:
    """Whole seconds left until ``end``, at most ``limit`` and never negative."""
    if end is None:
        return limit
    left = int((_as_naive(end) - _as_naive(now)).total_seconds())
    return max(0, min(limit, left))


def dated_feed(
    *, warns: bool, ends: datetime | None, started: datetime, now: datetime
) -> str:
    """The header of a feed that carries the time it was written."""
    fresh = seconds_until(ends, now, limit=_fresh(started, now))
    if not warns:
        return f"public, max-age={fresh}, stale-if-error=0"
    # Counted from the end of the fresh time, so both together stop at ``ends``.
    kept = seconds_until(ends, now, limit=OUTAGE_COPY_SECONDS + fresh) - fresh
    return f"public, max-age={fresh}, stale-if-error={kept}"
