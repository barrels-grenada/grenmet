"""How long Cloudflare may keep a public CAP answer.

A new, changed or cancelled warning must be readable within 15 seconds. The server's
own copy lives five seconds at most (``cache.PUBLIC_FEED_TTL_SECONDS``; publishing and
cancelling drop it at once) and Cloudflare's eight, both counted from the start of the
read. Two seconds are left for the way.

No answer about warnings may outlive those seconds during an outage. Each Cloudflare
location keeps its own copy, so an old one could hold a warning that was cancelled or
lack a newer one, and a program that reads it does not look at its date. An error is
the safer answer (docs/operations/cloudflare-storm-cache.md). ``must-revalidate`` says so
to every cache. Cloudflare ignores ``stale-if-error`` while its Always Online is on, and
then keeps to this one.
"""

import math
from datetime import datetime

from src.cap.common import _as_naive

#: Cloudflare's copy, and with it a browser's: ``Age`` counts towards it.
EDGE_FRESH_SECONDS = 8
#: For pictures of hazards, which no warning can end or change.
ICONS = f"public, max-age={EDGE_FRESH_SECONDS}, stale-if-error=86400"


def warnings(*, started: datetime, now: datetime) -> str:
    """The header of an answer about warnings, after a read that began at ``started``."""
    # Below zero when the server's clock was set back during the read.
    spent = max(0, (_as_naive(now) - _as_naive(started)).total_seconds())
    fresh = max(0, EDGE_FRESH_SECONDS - math.ceil(spent))
    return f"public, max-age={fresh}, must-revalidate, stale-if-error=0"
