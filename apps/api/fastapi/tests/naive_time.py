"""Naive UTC datetimes for tests of code that stores or parses naive UTC values."""

from datetime import UTC, datetime


def naive_utc(
    year: int,
    month: int,
    day: int,
    hour: int = 0,
    minute: int = 0,
    second: int = 0,
    microsecond: int = 0,
) -> datetime:
    """A naive datetime holding a UTC wall-clock time.

    Several columns, parsers and service functions work in naive UTC. Their tests
    build the expected and input values with this instead of ``datetime(...)``, so
    the missing time zone is explicit rather than an accident.
    """
    return datetime(
        year, month, day, hour, minute, second, microsecond, tzinfo=UTC
    ).replace(tzinfo=None)
