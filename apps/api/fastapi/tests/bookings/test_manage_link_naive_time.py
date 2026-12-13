"""Manage links with naive, database-style times (#3292).

The database holds naive UTC. ``manage_link`` must read that as UTC, not as the
local clock, when it mints and when it verifies. Each value is built with an
explicit tzinfo and, where the database would hand it over, stripped to naive.
"""

import uuid
from datetime import UTC, datetime, timedelta, timezone

import pytest
from pydantic import SecretStr

from src.auth.config import auth_settings
from src.bookings import manage_link

GRENADA_OFFSET = timezone(timedelta(hours=-4))


@pytest.fixture(autouse=True)
def secret(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(auth_settings, "SECRET_KEY", SecretStr("k" * 40))


def naive_utc(year: int, month: int, day: int, hour: int = 0) -> datetime:
    """A DB-style value: naive, meaning UTC."""
    return datetime(year, month, day, hour, tzinfo=UTC).replace(tzinfo=None)


BOOKING = uuid.UUID(int=7)
ENDS = naive_utc(2027, 3, 1, 12)


def test_a_naive_end_mints_the_same_link_as_the_same_instant_in_utc() -> None:
    assert manage_link.mint(BOOKING, ENDS) == manage_link.mint(
        BOOKING, ENDS.replace(tzinfo=UTC)
    )


def test_a_naive_end_is_not_reread_in_local_time() -> None:
    # Naive 12:00 is 12:00 UTC. The same wall clock read at UTC-4 is 16:00 UTC.
    assert manage_link.mint(BOOKING, ENDS) != manage_link.mint(
        BOOKING, datetime(2027, 3, 1, 12, tzinfo=GRENADA_OFFSET)
    )


def test_a_naive_end_verifies_until_its_grace_ends() -> None:
    token = manage_link.mint(BOOKING, ENDS)
    lapse = ENDS + manage_link.GRACE
    assert manage_link.verify(token, now=lapse - timedelta(seconds=1)) == BOOKING
    assert manage_link.verify(token, now=lapse + timedelta(seconds=1)) is None


def test_a_naive_valid_until_sets_the_expiry() -> None:
    until = naive_utc(2027, 3, 2, 0)
    token = manage_link.mint(BOOKING, ENDS, valid_until=until)
    assert manage_link.verify(token, now=until - timedelta(seconds=1)) == BOOKING
    assert manage_link.verify(token, now=until + timedelta(seconds=1)) is None


def test_a_naive_end_gives_the_same_readable_expiry_as_utc() -> None:
    tag = manage_link._readable_tag("GND-1", BOOKING, "org", "hash")
    common = {
        "reference": "GND-1",
        "booking_id": BOOKING,
        "organisation_id": "org",
        "secret_hash": "hash",
    }
    lapse = ENDS + manage_link.GRACE
    assert manage_link.readable_matches(
        tag, **common, ends_at=ENDS, now=lapse - timedelta(seconds=1)
    )
    assert not manage_link.readable_matches(
        tag, **common, ends_at=ENDS, now=lapse + timedelta(seconds=1)
    )
