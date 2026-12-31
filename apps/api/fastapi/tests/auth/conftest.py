"""Auth tests capture outbound email instead of contacting delivery providers."""

from collections.abc import AsyncIterator

import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import app_service, closed_accounts, devices, modern, modern_service
from src.auth.code_risk import CodeRequestRisk
from src.auth.lockout import LoginLockout
from src.auth.routers import login, twofa, users
from src.feature_flags import service as feature_flags
from src.feature_flags.models import FeatureFlag
from src.feature_flags.releases import ACCOUNT_RESTORE


@pytest.fixture(autouse=True)
def auth_emails(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, str]]:
    messages: list[dict[str, str]] = []

    def capture(**kwargs: str) -> None:
        messages.append(kwargs)

    for module in (devices, modern_service, login, users):
        monkeypatch.setattr(module, "send_email", capture)
    return messages


@pytest.fixture(autouse=True)
def no_shared_rate_limits(monkeypatch: pytest.MonkeyPatch) -> None:
    """Every limit counts in the live Redis; tests must not share that state.

    A test that exercises a limit builds its own limiter with a fake Redis and
    patches it in. These disabled limiters never touch Redis.
    """

    def disabled() -> LoginLockout:
        return LoginLockout(
            redis_url=None, max_attempts=10**6, lockout_seconds=1, window_seconds=1
        )

    for name in ("email_code_send_limit", "email_code_cooldown", "email_code_ip_limit"):
        monkeypatch.setattr(app_service, name, disabled())
    for name in (
        "closed_account_send_limit",
        "closed_account_cooldown",
        "email_code_ip_limit",
    ):
        monkeypatch.setattr(closed_accounts, name, disabled())
    # No Redis: the sign-in check is always required, so these tests never share
    # the live counters. A test of the risk rule patches in a fake Redis.
    monkeypatch.setattr(modern, "code_request_risk", CodeRequestRisk(redis_url=None))
    for name in (
        "password_setup_send_limit",
        "password_setup_ip_limit",
        "google_signup_ip_limit",
    ):
        monkeypatch.setattr(modern_service, name, disabled())
    for name in ("password_recovery_send_limit", "password_recovery_ip_limit"):
        monkeypatch.setattr(login, name, disabled())


@pytest.fixture
def reusable_authenticator_codes(monkeypatch: pytest.MonkeyPatch) -> None:
    """Let one authenticator code be used more than once (opt-in).

    Codes are single-use (#2917): a second code inside the same 30-second step is
    a replay. Tests about something else (enrolment, sessions, recovery codes)
    use several codes from ``pyotp.TOTP(secret).now()`` within one step, so they
    opt in here. The code is still checked; only the used-step record is
    skipped. The replay rule itself is tested in ``test_totp_replay.py``.
    """
    from src.auth import totp

    async def always(*_args: object) -> bool:
        return True

    monkeypatch.setattr(totp, "_claim_step", always)


@pytest.fixture
def skip_freshness_gate(monkeypatch: pytest.MonkeyPatch) -> None:
    """Treat every session as freshly confirmed (#3083).

    For tests about what a change checks once it is allowed (the proof in the body,
    its lockouts and limits), whose tokens carry no session. The gate itself is tested
    in ``test_confirm_before_sensitive_changes.py``."""

    async def fresh(*_args: object, **_kwargs: object) -> None:
        return None

    for module in (users, modern, twofa):
        for name in ("require_recent_sign_in", "require_confirmation"):
            if hasattr(module, name):
                monkeypatch.setattr(module, name, fresh)


@pytest_asyncio.fixture
async def deletes_at_once(db_async: AsyncSession) -> AsyncIterator[None]:
    """Turn `account-restore` off: "Delete my account" wipes at once, as on live now."""
    db_async.add(FeatureFlag(key=ACCOUNT_RESTORE.key, enabled=False))
    await db_async.flush()
    feature_flags.clear_cache()
    yield
    feature_flags.clear_cache()
