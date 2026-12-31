"""Single source of truth for UTC now (timezone-aware, stored as naive for DB compatibility)."""

import re
from datetime import UTC, datetime

_TIMESTAMP = re.compile(
    r"[0-9]{4}-[0-9]{2}-[0-9]{2}T(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]"
    r"(?:\.[0-9]{1,6})?(?:Z|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])"
)


def utc_now() -> datetime:
    """Return current UTC time as naive datetime for DB columns and consistency."""
    return datetime.now(UTC).replace(tzinfo=None)


def device_timestamp(value: object) -> datetime:
    """The aware time in a device's text, in one written form only.

    ``fromisoformat`` reads many more and changes some without a word: it drops what
    follows the sixth decimal and turns ``-03:60`` into ``-04:00``."""
    if isinstance(value, str):
        if _TIMESTAMP.fullmatch(value) is None:
            raise ValueError("Expected a time such as 2026-12-23T09:00:00Z or -04:00")
        value = datetime.fromisoformat(value)
    if not isinstance(value, datetime) or value.tzinfo is None:
        raise ValueError("Expected a timestamp with a time zone")
    return value
