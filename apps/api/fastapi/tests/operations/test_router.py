"""Tests for utils router."""

from unittest.mock import patch

import asyncpg
import httpx
import pytest
from sqlalchemy.exc import OperationalError

from src.config import settings


@pytest.mark.usefixtures("db_async")
async def test_health_check_async(async_client: httpx.AsyncClient) -> None:
    """Async test for health check (pattern for future async integration tests)."""
    response = await async_client.get(f"{settings.API_V1_STR}/utils/health-check/")
    assert response.status_code == 200
    assert response.json() is True


@pytest.mark.usefixtures("production_delivery")
@patch("src.operations.router.send_email")
async def test_test_email(
    mock_send_email,
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    """Test email testing endpoint."""
    mock_send_email.return_value = None

    email_to = "test@example.com"
    response = await async_client.post(
        f"{settings.API_V1_STR}/utils/test-email/?email_to={email_to}",
        headers=superuser_token_headers_async,
    )

    assert response.status_code == 201
    content = response.json()
    assert "message" in content

    mock_send_email.assert_called_once()
    call_args = mock_send_email.call_args
    assert call_args.kwargs["email_to"] == email_to
    assert "subject" in call_args.kwargs
    assert "html_content" in call_args.kwargs


@pytest.mark.usefixtures("db_async")
async def test_ready_ok(async_client: httpx.AsyncClient) -> None:
    response = await async_client.get(f"{settings.API_V1_STR}/utils/ready/")
    assert response.status_code == 200
    assert response.json() == {"status": "ready"}


@pytest.mark.usefixtures("db_async")
async def test_ready_reports_the_deployed_release(
    async_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The staging journeys read the served commit here (#3063)."""
    sha = "0123456789abcdef0123456789abcdef01234567"
    monkeypatch.setenv("SENTRY_RELEASE", sha)
    response = await async_client.get(f"{settings.API_V1_STR}/utils/ready/")
    assert response.status_code == 200
    assert response.json() == {"status": "ready", "release": sha}


@pytest.mark.usefixtures("db_async")
async def test_ready_omits_release_when_the_deploy_sets_none(
    async_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("SENTRY_RELEASE", " ")
    response = await async_client.get(f"{settings.API_V1_STR}/utils/ready/")
    assert response.json() == {"status": "ready"}


@pytest.mark.usefixtures("db_async")
async def test_ready_schema_behind_is_503(async_client: httpx.AsyncClient) -> None:
    """A database this release can still migrate forward is not ready (503).

    Returned, not raised, so Sentry is quiet."""
    with patch(
        "src.operations.schema_release._migration_heads", return_value=frozenset({"x"})
    ):
        response = await async_client.get(f"{settings.API_V1_STR}/utils/ready/")
    assert response.status_code == 503
    assert response.json() == {"detail": "Database schema is behind this release"}


async def test_known_revisions_include_the_heads() -> None:
    from src.operations.schema_release import _known_revisions, _migration_heads

    assert _migration_heads() <= _known_revisions()


@pytest.mark.usefixtures("db_async")
@pytest.mark.parametrize(
    "error",
    [
        OperationalError("select 1", {}, Exception("postgresql://u:pw@db/x")),
        asyncpg.exceptions.CannotConnectNowError("starting up"),
        asyncpg.exceptions.TooManyConnectionsError("too many"),
        asyncpg.exceptions.InvalidPasswordError("bad password"),
        asyncpg.exceptions.InterfaceError("closed"),
        ConnectionRefusedError("refused"),
        TimeoutError("timed out"),
    ],
    ids=lambda e: type(e).__name__,
)
async def test_ready_expected_failures_are_503_and_not_reported(
    async_client: httpx.AsyncClient,
    error: Exception,
) -> None:
    """Expected outages answer 503, are not re-raised and never reach Sentry."""
    with (
        patch("src.operations.router.logger") as log,
        patch("src.operations.schema_release._migration_heads", side_effect=error),
        patch("sentry_sdk.capture_exception") as capture,
    ):
        response = await async_client.get(f"{settings.API_V1_STR}/utils/ready/")
    assert response.status_code == 503
    assert response.json() == {"detail": "Database unreachable"}
    capture.assert_not_called()
    # Exact template + exception class name only: no DSN or driver message text.
    log.warning.assert_called_once_with(
        "Readiness check failed: %s", type(error).__name__
    )


@pytest.mark.usefixtures("db_async")
async def test_ready_unexpected_exception_still_propagates(
    async_client: httpx.AsyncClient,
) -> None:
    """A genuine bug must stay an exception (reported 500), not hidden as 503."""
    with (
        patch(
            "src.operations.schema_release._migration_heads",
            side_effect=ValueError("bug"),
        ),
        pytest.raises(ValueError, match="bug"),
    ):
        await async_client.get(f"{settings.API_V1_STR}/utils/ready/")


_SECRET = "turnstile-test-secret-01"
_AUTH_SECRET = "auth-turnstile-test-secret-01"


def _production(
    monkeypatch: pytest.MonkeyPatch,
    *,
    enabled: bool = True,
    secret: str | None = _SECRET,
    auth_secret: str | None = _AUTH_SECRET,
    emergency_off: bool = False,
) -> None:
    from src import turnstile

    ts = turnstile.turnstile_settings
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    monkeypatch.setattr(ts, "TURNSTILE_ENABLED", enabled)
    monkeypatch.setattr(ts, "TURNSTILE_SECRET_KEY", secret)
    monkeypatch.setattr(ts, "AUTH_TURNSTILE_SECRET_KEY", auth_secret)
    monkeypatch.setattr(ts, "TURNSTILE_EMERGENCY_OFF", emergency_off)


@pytest.mark.usefixtures("db_async")
async def test_ready_production_with_bot_check_on_is_ok(
    async_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _production(monkeypatch)
    response = await async_client.get(f"{settings.API_V1_STR}/utils/ready/")
    assert response.status_code == 200


_SETTING_NAMES = (
    "TURNSTILE_ENABLED",
    "TURNSTILE_SECRET_KEY",
    "AUTH_TURNSTILE_SECRET_KEY",
    "TURNSTILE_EMERGENCY_OFF",
)


@pytest.mark.usefixtures("db_async")
@pytest.mark.parametrize(
    ("enabled", "secret", "auth_secret", "reasons"),
    [
        (False, _SECRET, _AUTH_SECRET, ["production needs TURNSTILE_ENABLED=true"]),
        (True, None, _AUTH_SECRET, ["production needs TURNSTILE_SECRET_KEY"]),
        (True, "  ", _AUTH_SECRET, ["production needs TURNSTILE_SECRET_KEY"]),
        (True, _SECRET, None, ["production needs AUTH_TURNSTILE_SECRET_KEY"]),
        (True, _SECRET, " \t", ["production needs AUTH_TURNSTILE_SECRET_KEY"]),
        # Two gaps at once: both are found.
        (
            False,
            _SECRET,
            None,
            [
                "production needs TURNSTILE_ENABLED=true",
                "production needs AUTH_TURNSTILE_SECRET_KEY",
            ],
        ),
        # Everything missing.
        (
            False,
            None,
            None,
            [
                "production needs TURNSTILE_ENABLED=true",
                "production needs TURNSTILE_SECRET_KEY",
                "production needs AUTH_TURNSTILE_SECRET_KEY",
            ],
        ),
    ],
    ids=[
        "switch-off",
        "no-secret",
        "blank-secret",
        "no-sign-in-secret",
        "blank-sign-in-secret",
        "two-gaps",
        "nothing-set",
    ],
)
async def test_ready_production_without_bot_check_is_a_generic_503(
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    enabled: bool,
    secret: str | None,
    auth_secret: str | None,
    reasons: list[str],
) -> None:
    from src import turnstile

    _production(monkeypatch, enabled=enabled, secret=secret, auth_secret=auth_secret)
    assert turnstile.production_requirement_gaps("production") == reasons
    with caplog.at_level("WARNING", logger="src.operations.router"):
        response = await async_client.get(f"{settings.API_V1_STR}/utils/ready/")
    assert response.status_code == 503
    # Anonymous probe: a generic answer and a constant log line, no setting named.
    assert response.json() == {"detail": "Not ready"}
    assert "bot check configuration incomplete" in caplog.text
    for name in (*_SETTING_NAMES, "test-secret-01"):
        assert name not in response.text
        assert name not in caplog.text


@pytest.mark.usefixtures("db_async")
async def test_ready_enabled_switch_without_secret_is_a_generic_503(
    async_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Outside production too, a missing secret is not named to anonymous callers."""
    _production(monkeypatch, enabled=True, secret=None, auth_secret=None)
    monkeypatch.setattr(settings, "ENVIRONMENT", "staging")
    response = await async_client.get(f"{settings.API_V1_STR}/utils/ready/")
    assert response.status_code == 503
    assert response.json() == {"detail": "Not ready"}


@pytest.mark.usefixtures("db_async")
async def test_ready_production_emergency_off_is_ok_and_flagged(
    async_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _production(
        monkeypatch, enabled=False, secret=None, auth_secret=None, emergency_off=True
    )
    response = await async_client.get(f"{settings.API_V1_STR}/utils/ready/")
    assert response.status_code == 200
    # A plain flag: no setting name and no secret in the answer.
    assert response.json() == {"status": "ready", "bot_check": "emergency_off"}
    for name in _SETTING_NAMES:
        assert name not in response.text


@pytest.mark.usefixtures("db_async")
async def test_ready_emergency_off_does_not_excuse_an_enabled_switch_without_secret(
    async_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The switch waives the production requirement only: forms that are switched
    on still need their secret, so that gap still fails readiness."""
    _production(
        monkeypatch, enabled=True, secret=None, auth_secret=None, emergency_off=True
    )
    response = await async_client.get(f"{settings.API_V1_STR}/utils/ready/")
    assert response.status_code == 503
    assert response.json() == {"detail": "Not ready"}


@pytest.mark.usefixtures("db_async")
async def test_ready_production_without_the_switch_has_no_flag(
    async_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    _production(monkeypatch)
    response = await async_client.get(f"{settings.API_V1_STR}/utils/ready/")
    assert response.json() == {"status": "ready"}


@pytest.mark.usefixtures("db_async")
@pytest.mark.parametrize("environment", ["local", "staging"])
@pytest.mark.parametrize("emergency_off", [False, True])
async def test_ready_outside_production_needs_no_bot_check(
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    environment: str,
    emergency_off: bool,
) -> None:
    _production(
        monkeypatch,
        enabled=False,
        secret=None,
        auth_secret=None,
        emergency_off=emergency_off,
    )
    monkeypatch.setattr(settings, "ENVIRONMENT", environment)
    response = await async_client.get(f"{settings.API_V1_STR}/utils/ready/")
    assert response.status_code == 200
    # The switch does nothing outside production, so it is never flagged there.
    assert response.json() == {"status": "ready"}


def _load_emergency_off(monkeypatch: pytest.MonkeyPatch, value: str | None) -> bool:
    """TURNSTILE_EMERGENCY_OFF as the settings class reads it from the environment."""
    from src.turnstile import TurnstileSettings

    if value is None:
        monkeypatch.delenv("TURNSTILE_EMERGENCY_OFF", raising=False)
    else:
        monkeypatch.setenv("TURNSTILE_EMERGENCY_OFF", value)
    return TurnstileSettings(_env_file=None).TURNSTILE_EMERGENCY_OFF


@pytest.mark.parametrize(
    "value",
    [
        None,
        "",
        "false",
        "False ",
        "ture",
        "0",
        "1",
        "yes",
        "on",
        "True",
        "TRUE",
        " true",
        "true ",
    ],
)
def test_only_the_exact_word_true_switches_the_requirement_off(
    monkeypatch: pytest.MonkeyPatch, value: str | None
) -> None:
    """An odd value never waives the bot check, and never stops the API starting."""
    assert _load_emergency_off(monkeypatch, value) is False


def test_the_exact_word_true_switches_the_requirement_off(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert _load_emergency_off(monkeypatch, "true") is True


def _report(environment: str, emergency_off: bool, monkeypatch: pytest.MonkeyPatch):
    """Run the start-up alert; returns (result, capture mock)."""
    from src import turnstile

    monkeypatch.setattr(
        turnstile.turnstile_settings, "TURNSTILE_EMERGENCY_OFF", emergency_off
    )
    with patch("src.turnstile.sentry_sdk.capture_message") as capture:
        return turnstile.report_emergency_off(environment), capture


def test_emergency_off_is_reported_as_an_error_on_start(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    from src import turnstile

    with caplog.at_level("WARNING", logger="src.turnstile"):
        reported, capture = _report("production", False, monkeypatch)
    assert reported is False
    capture.assert_not_called()
    assert caplog.records == []

    with caplog.at_level("WARNING", logger="src.turnstile"):
        reported, capture = _report("production", True, monkeypatch)
    assert reported is True
    # Error level, so Sentry reports it; one fingerprint keeps it on one issue.
    assert [record.levelname for record in caplog.records] == ["ERROR"]
    assert caplog.records[0].getMessage() == turnstile.EMERGENCY_OFF_MESSAGE
    capture.assert_called_once()
    assert capture.call_args.args == (turnstile.EMERGENCY_OFF_MESSAGE,)
    assert capture.call_args.kwargs["level"] == "error"
    assert capture.call_args.kwargs["fingerprint"] == ["bot-check-emergency-off"]
    for name in _SETTING_NAMES:
        assert name not in turnstile.EMERGENCY_OFF_MESSAGE


@pytest.mark.parametrize("environment", ["local", "staging"])
def test_emergency_off_is_not_reported_outside_production(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    environment: str,
) -> None:
    """The switch does nothing there, so no production-worded Sentry error."""
    with caplog.at_level("WARNING", logger="src.turnstile"):
        reported, capture = _report(environment, True, monkeypatch)
    assert reported is False
    capture.assert_not_called()
    assert caplog.records == []


def test_a_failing_alert_never_stops_start_up(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    from src import turnstile

    monkeypatch.setattr(turnstile.turnstile_settings, "TURNSTILE_EMERGENCY_OFF", True)
    with (
        patch(
            "src.turnstile.sentry_sdk.capture_message",
            side_effect=RuntimeError("sentry is down"),
        ),
        caplog.at_level("WARNING", logger="src.turnstile"),
    ):
        # No exception reaches the caller (the API lifespan).
        assert turnstile.report_emergency_off("production") is True
    messages = [record.getMessage() for record in caplog.records]
    assert turnstile.EMERGENCY_OFF_MESSAGE in messages
    assert "The bot check emergency switch alert failed" in messages


def test_lifespan_calls_the_guarded_alert_with_the_running_environment(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Start-up goes through the guarded alert, so a failing alert cannot stop it."""
    import inspect

    from src import main, turnstile

    source = inspect.getsource(main.lifespan)
    assert "turnstile.report_emergency_off(settings.ENVIRONMENT)" in source
    monkeypatch.setattr(settings, "ENVIRONMENT", "production")
    monkeypatch.setattr(turnstile.turnstile_settings, "TURNSTILE_EMERGENCY_OFF", True)
    with patch(
        "src.turnstile.sentry_sdk.capture_message",
        side_effect=RuntimeError("sentry is down"),
    ):
        assert turnstile.report_emergency_off(settings.ENVIRONMENT) is True


_TEST_SECRET = "1x0000000000000000000000000000000AA"


@pytest.mark.usefixtures("db_async")
@pytest.mark.parametrize("name", ["TURNSTILE_SECRET_KEY", "AUTH_TURNSTILE_SECRET_KEY"])
@pytest.mark.parametrize("emergency_off", [False, True])
@pytest.mark.parametrize(
    "value",
    [_TEST_SECRET, f"  {_TEST_SECRET}\t", "2x0000000000000000000000000000000AA"],
    ids=["test-key", "padded-test-key", "always-fails-test-key"],
)
async def test_ready_test_turnstile_secret_in_production_is_a_generic_503(
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    name: str,
    emergency_off: bool,
    value: str,
) -> None:
    """Production never runs on a Cloudflare test secret: it passes every token.

    The emergency switch does not waive this, and surrounding whitespace is
    stripped before the comparison, so a padded test key is refused too."""
    from src import turnstile

    _production(monkeypatch, emergency_off=emergency_off)
    monkeypatch.setattr(turnstile.turnstile_settings, name, value)
    assert turnstile.production_test_key_settings() == [
        f"{name} is a Cloudflare test key"
    ]
    with caplog.at_level("WARNING", logger="src.operations.router"):
        response = await async_client.get(f"{settings.API_V1_STR}/utils/ready/")
    assert response.status_code == 503
    # Anonymous probe: the generic answer, and neither the setting nor the key
    # in the answer or the log.
    assert response.json() == {"detail": "Not ready"}
    assert "a Turnstile test key is set in production" in caplog.text
    for text in (response.text, caplog.text):
        assert name not in text
        assert value.strip() not in text


@pytest.mark.usefixtures("db_async")
@pytest.mark.parametrize(
    "value",
    [
        # The shape of a real Cloudflare key.
        "0x4AAAAAAAturnstile-fixture-01",
        # Cloudflare's test keys are published in this exact case. A lower-case
        # form is not one of them (Cloudflare would not accept it as a test key),
        # so it is treated as any other value and not refused here.
        "1x0000000000000000000000000000000aa",
    ],
    ids=["real-shaped-key", "lowercase-is-not-a-test-key"],
)
async def test_ready_production_accepts_keys_that_are_not_test_keys(
    async_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch, value: str
) -> None:
    from src import turnstile

    _production(monkeypatch, secret=value, auth_secret=value)
    assert turnstile.production_test_key_settings() == []
    response = await async_client.get(f"{settings.API_V1_STR}/utils/ready/")
    assert response.status_code == 200
    assert response.json() == {"status": "ready"}


@pytest.mark.usefixtures("db_async")
async def test_ready_staging_runs_on_test_keys(
    async_client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Staging uses the Cloudflare test keys on purpose."""
    _production(monkeypatch, secret=_TEST_SECRET, auth_secret=_TEST_SECRET)
    monkeypatch.setattr(settings, "ENVIRONMENT", "staging")
    response = await async_client.get(f"{settings.API_V1_STR}/utils/ready/")
    assert response.status_code == 200
    assert response.json() == {"status": "ready"}
