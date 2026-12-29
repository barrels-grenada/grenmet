"""How long an email is worth sending. No database access.

Whoever queues a mail can say when it stops being useful: a code at its expiry, a
reminder when the event starts. Without a time a mail is useful for ``DEFAULT``. The
time travels in the outbox payload as ``useless_after`` (naive UTC, ISO format), so an
older server queues and reads rows without it. A row without it has no limit.

A warning gets no limit of its own: ``cap.mail_check`` asks right before the send
whether the warning is still in force, which is the better test.
"""

from collections.abc import Mapping
from datetime import UTC, datetime, timedelta
from typing import Any

from src.utils.datetime import utc_now

DEFAULT = timedelta(hours=24)
PAYLOAD_KEY = "useless_after"
_CHECKED_BY_ITS_OWNER = frozenset({"cap-alert"})


def _naive(moment: datetime) -> datetime:
    if moment.tzinfo is None:
        return moment
    return moment.astimezone(UTC).replace(tzinfo=None)


def entry(moment: datetime) -> dict[str, str]:
    return {PAYLOAD_KEY: _naive(moment).isoformat()}


def in_payload(
    useless_after: datetime | None,
    *,
    template: str | None,
    run_at: datetime | None,
) -> dict[str, str]:
    """The payload entry of a mail being queued. The default counts from ``run_at``,
    so a mail queued days ahead is not late when its time comes."""
    if useless_after is None:
        if template in _CHECKED_BY_ITS_OWNER:
            return {}
        useless_after = (run_at or utc_now()) + DEFAULT
    return entry(useless_after)


def from_payload(payload: Mapping[str, Any]) -> datetime | None:
    """The time in a payload; None when there is none or it cannot be read, because a
    mail is never dropped on a guess."""
    value = payload.get(PAYLOAD_KEY)
    if not isinstance(value, str):
        return None
    try:
        return _naive(datetime.fromisoformat(value))
    except ValueError:
        return None
