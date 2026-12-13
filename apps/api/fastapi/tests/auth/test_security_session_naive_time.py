"""Security session times read from the database are serialised as UTC (#3292).

The database column is naive UTC. A session's times must come out of the
response as the same UTC instant, never shifted by the local zone.
"""

from datetime import UTC, datetime

from src.auth.modern_schemas import SecuritySessionPublic


def naive_utc(year: int, month: int, day: int, hour: int) -> datetime:
    """A DB-style value: naive, meaning UTC."""
    return datetime(year, month, day, hour, tzinfo=UTC).replace(tzinfo=None)


def _session(last_used: datetime, expires: datetime) -> SecuritySessionPublic:
    return SecuritySessionPublic(
        id="s-1",
        client_type="web",
        last_used_at=last_used,
        expires_at=expires,
    )


def test_naive_database_times_serialise_as_the_same_utc_instant() -> None:
    naive = _session(naive_utc(2027, 1, 5, 9), naive_utc(2027, 1, 12, 9))
    aware = _session(
        datetime(2027, 1, 5, 9, tzinfo=UTC), datetime(2027, 1, 12, 9, tzinfo=UTC)
    )
    assert naive.model_dump(mode="json") == aware.model_dump(mode="json")


def test_naive_database_times_serialise_with_a_utc_suffix() -> None:
    session = _session(naive_utc(2027, 1, 5, 9), naive_utc(2027, 1, 12, 9))
    dumped = session.model_dump(mode="json")
    assert dumped["last_used_at"] == "2027-01-05T09:00:00Z"
    assert dumped["expires_at"] == "2027-01-12T09:00:00Z"
