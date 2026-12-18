"""Shared fixtures for the monitoring tests."""

import pytest
from limits.storage import MemoryStorage
from limits.strategies import FixedWindowRateLimiter

from src.rate_limit import limiter


@pytest.fixture
def memory_limiter(monkeypatch: pytest.MonkeyPatch) -> None:
    """Count rate limits in process memory, so a test needs no Redis.

    The app limiter is Redis-backed whenever ``REDIS_URL`` is set. Its in-memory
    fallback covers a failed ``hit`` but not ``reset``, so a test that resets or
    counts against it errors when nothing answers on that URL (#4300).
    """
    storage = MemoryStorage()
    monkeypatch.setattr(limiter, "_storage", storage)
    monkeypatch.setattr(limiter, "_limiter", FixedWindowRateLimiter(storage))
    monkeypatch.setattr(limiter, "_storage_dead", False)
