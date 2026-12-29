"""The API refuses to start with missing or weak secrets outside local (#2369)."""

import importlib.util
import os
import re
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from pydantic import SecretStr

from src.auth.apps import all_apps
from src.auth.config import (
    REQUIRED_SSO_CLIENT_SECRETS,
    SSO_CLIENT_SECRET_FIELDS,
    AuthConfig,
)
from src.auth.startup_secrets import StartupSecretsError, check_api_secrets
from src.billing.config import BillingConfig
from src.config import Settings
from src.payments.config import PaymentsConfig

API_ROOT = Path(__file__).resolve().parents[1]
REPO = Path(__file__).resolve().parents[4]
RENDER_ENV = REPO / "scripts" / "production" / "render-env.py"

STRONG_KEY = "startup-test-signing-value-0123456789"
PEPPER = "startup-test-email-hash-pepper-01"
TRUSTED = "startup-test-trusted-web-value-0123456789"


def _sso(name: str) -> str:
    return f"{name.lower()}-test-value-01"


def _settings(environment: str = "production", **overrides: Any) -> Settings:
    values: dict[str, Any] = {
        "PROJECT_NAME": "test",
        "POSTGRES_SERVER": "localhost",
        "POSTGRES_USER": "user",
        "POSTGRES_PASSWORD": "abc123" * 3,
        "FIRST_SUPERUSER": "admin@example.com",
        "FIRST_SUPERUSER_PASSWORD": "abc123" * 2,
        "EMAIL_HASH_PEPPER": PEPPER,
        "TRUSTED_WEB_SECRET": TRUSTED,
    }
    values.update(overrides)
    return Settings(ENVIRONMENT=environment, _env_file=None, **values)


def _auth(environment: str = "production", **overrides: Any) -> AuthConfig:
    values: dict[str, Any] = {
        "SECRET_KEY": STRONG_KEY,
        "BCRYPT_ROUNDS": 12,
        "AUTH_PRIVILEGED_MFA_MODE": "disabled",
        **dict.fromkeys(SSO_CLIENT_SECRET_FIELDS.values(), ""),
        **{field: _sso(field) for field in REQUIRED_SSO_CLIENT_SECRETS},
    }
    values.update(overrides)
    return AuthConfig(ENVIRONMENT=environment, _env_file=None, **values)


def _problems(settings: Settings, auth: AuthConfig) -> str:
    with pytest.raises(StartupSecretsError) as caught:
        check_api_secrets(settings, auth)
    return str(caught.value)


@pytest.fixture(autouse=True)
def _deployed_bcrypt_cost(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("BCRYPT_ROUNDS", raising=False)


@pytest.mark.parametrize("environment", ["staging", "production"])
def test_complete_secrets_pass(environment: str) -> None:
    check_api_secrets(_settings(environment), _auth(environment))


@pytest.mark.parametrize("environment", ["staging", "production"])
def test_empty_email_hash_pepper_refused(environment: str) -> None:
    message = _problems(
        _settings(environment, EMAIL_HASH_PEPPER=""), _auth(environment)
    )
    assert "EMAIL_HASH_PEPPER" in message


def test_short_trusted_web_secret_refused() -> None:
    message = _problems(_settings(TRUSTED_WEB_SECRET="x" * 31), _auth())
    assert "TRUSTED_WEB_SECRET" in message


def test_empty_trusted_web_secret_allowed() -> None:
    """Optional: the deploy does not give it to web-auth (docs/env.md)."""
    check_api_secrets(_settings(TRUSTED_WEB_SECRET=""), _auth())


def test_trusted_web_secret_must_differ_from_signing_key() -> None:
    message = _problems(_settings(TRUSTED_WEB_SECRET=STRONG_KEY), _auth())
    assert "TRUSTED_WEB_SECRET" in message


@pytest.mark.parametrize("field", REQUIRED_SSO_CLIENT_SECRETS)
def test_missing_required_sso_secret_refused(field: str) -> None:
    message = _problems(_settings(), _auth(**{field: ""}))
    assert field in message


def test_optional_sso_secret_may_stay_empty() -> None:
    """An empty secret switches single sign-on off for that app (src/auth/apps.py)."""
    check_api_secrets(_settings(), _auth(EVENTS_SSO_CLIENT_SECRET=""))


def test_short_sso_secret_refused() -> None:
    message = _problems(_settings(), _auth(EVENTS_SSO_CLIENT_SECRET="x" * 31))
    assert "EVENTS_SSO_CLIENT_SECRET" in message


def test_shared_sso_secret_refused() -> None:
    shared = _sso("GAA_ADMIN_SSO_CLIENT_SECRET")
    message = _problems(_settings(), _auth(EVENTS_SSO_CLIENT_SECRET=shared))
    assert "different per app" in message


def test_every_problem_is_named_and_no_value_is_echoed() -> None:
    weak = "weak-value-DO_NOT_ECHO"
    message = _problems(
        _settings(EMAIL_HASH_PEPPER="", TRUSTED_WEB_SECRET=weak),
        _auth(CMS_SSO_CLIENT_SECRET="", EVENTS_SSO_CLIENT_SECRET=weak),
    )
    for name in (
        "EMAIL_HASH_PEPPER",
        "TRUSTED_WEB_SECRET",
        "CMS_SSO_CLIENT_SECRET",
        "EVENTS_SSO_CLIENT_SECRET",
    ):
        assert name in message
    assert "DO_NOT_ECHO" not in message


def test_local_skips_every_check() -> None:
    settings = _settings("local", EMAIL_HASH_PEPPER="", TRUSTED_WEB_SECRET="short")
    auth = _auth(
        "local",
        **dict.fromkeys(SSO_CLIENT_SECRET_FIELDS.values(), ""),
    )
    check_api_secrets(settings, auth)


# --- The API check and the deploy agree ------------------------------------------


def _render_env_list(pattern: str) -> set[str]:
    source = RENDER_ENV.read_text(encoding="utf-8")
    match = re.search(pattern, source)
    assert match, pattern
    return set(re.findall(r"[\"']([A-Z_]+)[\"']", match.group(1)))


def test_required_sso_secrets_match_render_env() -> None:
    required = _render_env_list(r"REQUIRED_SECRETS = \[(.*?)\]")
    deployed = {name for name in required if name.endswith("_SSO_CLIENT_SECRET")}
    assert deployed == set(REQUIRED_SSO_CLIENT_SECRETS)


def test_render_env_requires_the_pepper_too() -> None:
    """The deploy stops at render time on an empty pepper, as the API does at start."""
    assert "EMAIL_HASH_PEPPER" in _render_env_list(r"REQUIRED_SECRETS = \[(.*?)\]")


def test_every_deployed_sso_secret_is_checked() -> None:
    lengths = _render_env_list(r"for key in \[(\"GAA_ADMIN_SSO_CLIENT_SECRET\".*?)\]:")
    assert lengths == set(SSO_CLIENT_SECRET_FIELDS.values())


def test_sso_fields_cover_every_registered_app() -> None:
    """Each app that can take part in single sign-on has a checked secret field."""
    fields = {
        name for name in AuthConfig.model_fields if name.endswith("_SSO_CLIENT_SECRET")
    }
    assert set(SSO_CLIENT_SECRET_FIELDS.values()) == fields
    # A public client (a phone app) has no server to keep a secret. The list of them is
    # pinned in tests/auth/test_public_client_email_code_switch.py.
    sso_capable = {app.key for app in all_apps() if not app.public_client}
    assert set(SSO_CLIENT_SECRET_FIELDS) == sso_capable


# --- Secrets never appear in a settings repr -------------------------------------


def test_auth_secrets_hidden_from_repr() -> None:
    google = "google-test-client-value-01"
    auth = _auth(GOOGLE_CLIENT_SECRET=google)
    text = repr(auth)
    assert STRONG_KEY not in text
    assert google not in text
    for field in REQUIRED_SSO_CLIENT_SECRETS:
        assert _sso(field) not in text
    assert isinstance(auth.SECRET_KEY, SecretStr)


def test_billing_and_payments_secrets_hidden_from_repr() -> None:
    key = "sk_test_startup-test-value-01"
    hook = "whsec_startup-test-value-01"
    billing = BillingConfig(
        _env_file=None, STRIPE_SECRET_KEY=key, STRIPE_WEBHOOK_SECRET=hook
    )
    payments = PaymentsConfig(
        _env_file=None, STRIPE_SECRET_KEY=key, STRIPE_WEBHOOK_SECRET=hook
    )
    for config in (billing, payments):
        assert key not in repr(config)
        assert hook not in repr(config)


# --- The real entry points --------------------------------------------------------


def _deployed_env(**overrides: str) -> dict[str, str]:
    keep = ("PATH", "HOME", "LANG", "SYSTEMROOT", "UV_PROJECT_ENVIRONMENT")
    env = {key: os.environ[key] for key in keep if key in os.environ}
    env.update(
        {
            "PYTHONPATH": str(API_ROOT),
            "ENVIRONMENT": "production",
            "PROJECT_NAME": "ci",
            "SECRET_KEY": STRONG_KEY,
            "AUTH_PRIVILEGED_MFA_MODE": "disabled",
            "POSTGRES_SERVER": "unused",
            "POSTGRES_USER": "ci",
            "POSTGRES_PASSWORD": "ci-database-value-01",
            "POSTGRES_DB": "ci_test",
            "FIRST_SUPERUSER": "ci@example.com",
            "FIRST_SUPERUSER_PASSWORD": "ci-password-long-enough-01",
            "EMAIL_HASH_PEPPER": PEPPER,
            "TRUSTED_WEB_SECRET": TRUSTED,
            **{field: _sso(field) for field in REQUIRED_SSO_CLIENT_SECRETS},
        }
    )
    env.update(overrides)
    return {key: value for key, value in env.items() if value != ""}


def test_api_import_refused_without_pepper(tmp_path: Path) -> None:
    env = _deployed_env(EMAIL_HASH_PEPPER="")
    result = subprocess.run(
        [sys.executable, "-c", "import src.main"],
        cwd=tmp_path,
        env=env,
        capture_output=True,
        text=True,
        timeout=180,
        check=False,
    )
    assert result.returncode != 0
    assert "EMAIL_HASH_PEPPER" in result.stderr


def test_api_import_starts_with_complete_secrets(tmp_path: Path) -> None:
    result = subprocess.run(
        [sys.executable, "-c", "import src.main"],
        cwd=tmp_path,
        env=_deployed_env(),
        capture_output=True,
        text=True,
        timeout=180,
        check=False,
    )
    assert result.returncode == 0, result.stderr


def test_workers_do_not_need_api_only_secrets(tmp_path: Path) -> None:
    """The worker, NHC worker and prestart get neither SSO secrets nor (the NHC
    worker) the pepper in docker-compose.deploy.yml, so they must still start."""
    env = _deployed_env(
        EMAIL_HASH_PEPPER="",
        TRUSTED_WEB_SECRET="",
        **dict.fromkeys(REQUIRED_SSO_CLIENT_SECRETS, ""),
    )
    result = subprocess.run(
        [sys.executable, "-c", "import src.worker.main"],
        cwd=tmp_path,
        env=env,
        capture_output=True,
        text=True,
        timeout=180,
        check=False,
    )
    assert result.returncode == 0, result.stderr


def test_api_env_placeholders_build_valid_local_settings() -> None:
    """scripts/agents/api-env.sh's placeholders must boot Settings() locally."""
    keep = ("PATH", "HOME", "LANG", "UV_PROJECT_ENVIRONMENT")
    env = {key: os.environ[key] for key in keep if key in os.environ}
    env["TEST_DB_AUTO"] = "0"
    env["API_ENV_CHECK_PYTHON"] = sys.executable
    result = subprocess.run(
        [
            "/bin/bash",
            "-c",
            '"$0" "$API_ENV_CHECK_PYTHON" -c "$1"',
            "../../../scripts/agents/api-env.sh",
            "from src.config import Settings\n"
            "from src.auth.config import AuthConfig\n"
            "from src.auth.startup_secrets import check_api_secrets\n"
            "settings = Settings(_env_file=None)\n"
            "auth = AuthConfig(_env_file=None)\n"
            "assert settings.ENVIRONMENT == 'local', settings.ENVIRONMENT\n"
            "check_api_secrets(settings, auth)\n",
        ],
        cwd=API_ROOT,
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    assert result.returncode == 0, result.stderr


# --- The monthly restore drill starts the release API image in production mode ---


def _load_restore_drill() -> Any:
    path = REPO / "scripts" / "production" / "restore-drill.py"
    spec = importlib.util.spec_from_file_location("restore_drill", path)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_restore_drill_api_environment_passes_the_startup_check(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """scripts/production/restore-drill.py runs ``uvicorn src.main:app`` with
    ENVIRONMENT=production; its container settings must satisfy the API check."""
    drill = _load_restore_drill()
    postgres = SimpleNamespace(password="drill-test-database-value-01", owners={})
    api = drill.ApiUnderTest(
        "unused-image", postgres, list(drill.API_DATABASE_VARIABLES.values()), "app"
    )
    plain, secret = api._environment()
    environment = {**plain, **secret}
    assert environment["ENVIRONMENT"] == "production"
    for name in list(os.environ):
        if name.endswith(("_SECRET", "_PEPPER")) or name == "SECRET_KEY":
            monkeypatch.delenv(name, raising=False)
    for name, value in environment.items():
        monkeypatch.setenv(name, value)
    settings = Settings(_env_file=None)
    auth = AuthConfig(_env_file=None)
    check_api_secrets(settings, auth)


def test_rehearsal_environment_starts_prestart_without_api_secrets(
    tmp_path: Path,
) -> None:
    """A rehearsal gives the image prestart's settings only; its programs must load."""
    drill = _load_restore_drill()
    postgres = SimpleNamespace(password="drill-test-database-value-01", owners={})
    rehearsal = drill.Rehearsal(
        "unused-image", postgres, list(drill.API_DATABASE_VARIABLES.values()), "app"
    )
    plain, secret = rehearsal._environment()
    environment = {**plain, **secret}
    assert not [name for name in environment if name.endswith("_CLIENT_SECRET")]
    keep = ("PATH", "HOME", "LANG", "UV_PROJECT_ENVIRONMENT")
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            "import src.operations.rollback_preflight, src.operations.schema_release\n"
            "import scripts.seed_auth_catalogue, scripts.check_onboarding\n",
        ],
        cwd=tmp_path,
        env={
            **{key: os.environ[key] for key in keep if key in os.environ},
            "PYTHONPATH": str(API_ROOT),
            **environment,
        },
        capture_output=True,
        text=True,
        timeout=180,
        check=False,
    )
    assert result.returncode == 0, result.stderr
