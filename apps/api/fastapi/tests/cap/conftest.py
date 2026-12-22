"""Fixtures shared with the weather products tests, used to raise saved alerts."""

import pytest

from src.cap import cache as cap_cache
from tests.wxproducts.test_authoring import actor as actor
from tests.wxproducts.test_authoring import weather_sessions as weather_sessions


@pytest.fixture(autouse=True)
def no_shared_redis_cache(monkeypatch: pytest.MonkeyPatch) -> None:
    """Make the public feed cache transparent for every CAP test.

    CI has Redis and the feeds are cached for 30 seconds, so a failed
    invalidation (by design bounded by that lifetime) would let one test read
    another's stale body. Tests that need a cache install their own fake client
    after this fixture runs.
    """
    monkeypatch.setattr(cap_cache, "_get_client", lambda: None)
