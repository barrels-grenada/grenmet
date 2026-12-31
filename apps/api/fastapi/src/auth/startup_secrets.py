"""The API refuses to start with missing or weak secrets outside local (#2369).

Only the API process runs this check (``src/main.py``). The worker, the NHC worker
and prestart build the same settings but do not receive the API-only secrets in
``infra/docker/docker-compose.deploy.yml`` (no single sign-on secrets, and the NHC
worker has no ``EMAIL_HASH_PEPPER``), so a check inside ``Settings`` itself would
stop them from starting on every deploy.

The single sign-on rules are the deploy's own (``scripts/production/render-env.py``),
so a configuration the deploy accepts always starts. Messages name the setting,
never its value.
"""

from src.auth.config import (
    MIN_SSO_CLIENT_SECRET_LENGTH,
    REQUIRED_SSO_CLIENT_SECRETS,
    SSO_CLIENT_SECRET_FIELDS,
    AuthConfig,
)
from src.config import Settings

#: Shortest ``TRUSTED_WEB_SECRET`` the API uses (src/rate_limit.py, render-env.py).
MIN_TRUSTED_WEB_SECRET_LENGTH = 32


class StartupSecretsError(RuntimeError):
    """One or more secrets are missing or too weak for this environment."""


def _sso_problems(auth: AuthConfig) -> list[str]:
    problems: list[str] = []
    values = {
        field: auth.sso_client_secret(field)
        for field in SSO_CLIENT_SECRET_FIELDS.values()
    }
    for field in REQUIRED_SSO_CLIENT_SECRETS:
        if not values[field]:
            problems.append(f"{field} is required")
    for field, value in values.items():
        if value and len(value) < MIN_SSO_CLIENT_SECRET_LENGTH:
            problems.append(
                f"{field} must contain at least "
                f"{MIN_SSO_CLIENT_SECRET_LENGTH} characters"
            )
    set_values = [value for value in values.values() if value]
    if len(set(set_values)) != len(set_values):
        problems.append("Each *_SSO_CLIENT_SECRET must be different per app")
    return problems


def _trusted_web_problems(settings: Settings, auth: AuthConfig) -> list[str]:
    value = settings.TRUSTED_WEB_SECRET
    # Empty is allowed: rate limits then key on the connecting address (docs/env.md).
    if not value:
        return []
    if len(value) < MIN_TRUSTED_WEB_SECRET_LENGTH:
        return [
            "TRUSTED_WEB_SECRET must be empty or contain at least "
            f"{MIN_TRUSTED_WEB_SECRET_LENGTH} characters"
        ]
    signing = [auth.SECRET_KEY, *auth.AUTH_PREVIOUS_SECRET_KEYS]
    others = {key.get_secret_value() for key in signing} | {
        auth.sso_client_secret(field) for field in SSO_CLIENT_SECRET_FIELDS.values()
    }
    if value in others:
        return [
            "TRUSTED_WEB_SECRET must differ from SECRET_KEY and every "
            "*_SSO_CLIENT_SECRET"
        ]
    return []


def secret_problems(settings: Settings, auth: AuthConfig) -> list[str]:
    """Every reason these settings may not start the API; empty when they may."""
    if settings.ENVIRONMENT == "local":
        return []
    problems: list[str] = []
    if not settings.EMAIL_HASH_PEPPER:
        problems.append("EMAIL_HASH_PEPPER is required")
    problems += _trusted_web_problems(settings, auth)
    problems += _sso_problems(auth)
    return problems


def check_api_secrets(settings: Settings, auth: AuthConfig) -> None:
    """Raise ``StartupSecretsError`` naming every problem; do nothing when local."""
    problems = secret_problems(settings, auth)
    if problems:
        raise StartupSecretsError(
            f"Refusing to start the API in the {settings.ENVIRONMENT} environment: "
            + "; ".join(problems)
        )
