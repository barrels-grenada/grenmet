"""Shared set-up for the operations tests."""

import pytest

from src.auth.lockout import LoginLockout
from src.operations import router


@pytest.fixture(autouse=True)
def no_mailbox_cap(monkeypatch: pytest.MonkeyPatch) -> None:
    """Never count test emails on the shared Redis; ``test_test_email_limits.py`` does it
    on a private store."""
    monkeypatch.setattr(
        router,
        "TEST_EMAIL_MAILBOX_LIMIT",
        LoginLockout(
            redis_url=None, max_attempts=10**6, lockout_seconds=1, window_seconds=1
        ),
    )
