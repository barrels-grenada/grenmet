import warnings
from typing import Annotated, Any, Literal, Self

from pydantic import (
    AnyUrl,
    BeforeValidator,
    EmailStr,
    Field,
    HttpUrl,
    PostgresDsn,
    computed_field,
    field_validator,
    model_validator,
)
from pydantic_core import MultiHostUrl
from pydantic_settings import BaseSettings, SettingsConfigDict

from src import db_timeouts

# bcrypt reads only the first 72 bytes of a password. The kernel owns the number
# so settings can check FIRST_SUPERUSER_PASSWORD without importing auth;
# src.auth.password_policy re-exports it for the schemas.
BCRYPT_MAX_BYTES = 72


def parse_cors(v: Any) -> list[str] | str:
    if isinstance(v, str) and not v.startswith("["):
        return [i.strip() for i in v.split(",")]
    if isinstance(v, list | str):
        return v
    raise ValueError(v)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        # Use .env file from project root
        env_file=".env.local",
        env_ignore_empty=True,
        extra="ignore",
    )
    API_V1_STR: str = "/api/v1"
    API_BASE_URL: HttpUrl | None = None
    FRONTEND_HOST: str | None = None
    ENVIRONMENT: Literal["local", "staging", "production"] = "local"

    BACKEND_CORS_ORIGINS: Annotated[
        list[AnyUrl] | str, BeforeValidator(parse_cors)
    ] = []

    @computed_field  # type: ignore[prop-decorator]
    @property
    def all_cors_origins(self) -> list[str]:
        base = [str(origin).rstrip("/") for origin in self.BACKEND_CORS_ORIGINS]
        return base + (
            [self.FRONTEND_HOST.rstrip("/")]
            if isinstance(self.FRONTEND_HOST, str) and self.FRONTEND_HOST
            else []
        )

    PROJECT_NAME: str
    SENTRY_DSN: HttpUrl | None = None
    POSTGRES_SERVER: str
    POSTGRES_PORT: int = 5432
    POSTGRES_USER: str
    POSTGRES_PASSWORD: str = ""
    POSTGRES_DB: str = ""
    # Main async pool, per API or worker process. Five other engines (wxproducts,
    # eregister, wxwatch, janitorial, transport) keep SQLAlchemy's 5+10 default,
    # so keep (size + overflow) x processes well under Postgres max_connections.
    DB_POOL_SIZE: int = 5
    DB_MAX_OVERFLOW: int = 10
    # Fail a request after this many seconds waiting for a free connection
    # instead of hanging for SQLAlchemy's default 30.
    DB_POOL_TIMEOUT: int = 10
    # Replace connections older than this, so proxies and Postgres restarts never
    # hand a request a dead socket (pre-ping covers the rest).
    DB_POOL_RECYCLE: int = 1800
    # Alembic (main database) waits this long for a lock before it fails. A migration
    # queued behind a leaked session then fails fast and the deploy stops, instead of
    # queueing every app query behind it. Postgres interval: 10s, 500ms, 1min; 0 disables.
    MIGRATION_LOCK_TIMEOUT: str = "10s"
    # Seconds a main-database connection may stay inside an open transaction with no
    # statement running before Postgres ends it. A request holds its transaction only
    # while it runs, so this mainly ends leaked sessions. 0 disables.
    DB_IDLE_IN_TRANSACTION_TIMEOUT: int = 300
    # Seconds one query may run before Postgres cancels it, on every API engine (main
    # and secondary). A runaway query then frees its pooled connection instead of
    # starving the pool. 0 disables. The worker has its own, longer limit; migrations
    # and scripts have none. A transaction can raise it with SET LOCAL (Printix export).
    DB_STATEMENT_TIMEOUT_SECONDS: int = 30
    DB_WORKER_STATEMENT_TIMEOUT_SECONDS: int = 300
    # Row-level security pilot (ADR-0071, #2194): set the tenant of each Bookings
    # transaction (``src/rls.py``). The policies exist but are not switched on in any
    # environment, so turning this on alone changes no result. With it off the
    # after_begin listener is a no-op that issues no query. Owner decision; the
    # pilot must not be deployed with it on before the ADR-0071 step 3 gates.
    DB_RLS_TENANT_CONTEXT_ENABLED: bool = False

    @field_validator("MIGRATION_LOCK_TIMEOUT")
    @classmethod
    def _check_migration_lock_timeout(cls, value: str) -> str:
        return db_timeouts.parse_lock_timeout(value)

    @computed_field  # type: ignore[prop-decorator]
    @property
    def SQLALCHEMY_DATABASE_URI(self) -> PostgresDsn:
        return MultiHostUrl.build(  # type: ignore[return-value]
            scheme="postgresql+psycopg",
            username=self.POSTGRES_USER,
            password=self.POSTGRES_PASSWORD,
            host=self.POSTGRES_SERVER,
            port=self.POSTGRES_PORT,
            path=self.POSTGRES_DB,
        )

    # Secret key for hashing suppressed and unsubscribed email addresses
    # (src/utils/email_hash.py). Required outside local; never reuse SECRET_KEY.
    EMAIL_HASH_PEPPER: str = ""

    # Shared secret the Next.js web hosts present with ``X-Visitor-IP`` so rate
    # limits key on the real visitor (src/rate_limit.py). Empty (the default)
    # ignores the header and keys on the connecting address.
    TRUSTED_WEB_SECRET: str = ""

    # Proxies in front of the API that append to X-Forwarded-For: 1 is Traefik
    # alone (the default; uvicorn's address is used as is), 2 is Cloudflare's
    # proxy then Traefik (docs/operations/cloudflare-proxy.md). Rate limits on
    # direct browser calls then key on the visitor, not a Cloudflare edge.
    VISITOR_IP_PROXY_HOPS: int = Field(default=1, ge=1, le=5)
    # Requests per minute per client address across routes with no limit of their own
    # (src/rate_limit.py); 0 turns the default limit off.
    DEFAULT_RATE_LIMIT_PER_MINUTE: int = Field(default=1000, ge=0, le=100000)
    # log: count and log what would be limited, never answer 429; enforce: answer 429.
    DEFAULT_RATE_LIMIT_MODE: Literal["log", "enforce", "off"] = "log"
    # Compose network of our own containers; a direct call from it (no forwarding
    # header) is never default-limited. Must match infra/docker/docker-compose.deploy.yml.
    INTERNAL_CALLER_NETWORK: str = "172.31.250.0/24"

    FIRST_SUPERUSER: EmailStr
    FIRST_SUPERUSER_PASSWORD: str

    def _check_default_secret(self, var_name: str, value: str | None) -> None:
        if value == "changethis":
            message = (
                f'The value of {var_name} is "changethis", '
                "for security, please change it, at least for deployments."
            )
            if self.ENVIRONMENT == "local":
                warnings.warn(message, stacklevel=1)
            else:
                raise ValueError(message)

    def _validate_secret_strength(self, var_name: str, value: str | None) -> None:
        """Validate secret strength for production environments."""
        if self.ENVIRONMENT == "local":
            return  # Skip validation for local development

        if not value:
            raise ValueError(
                f"{var_name} is required in {self.ENVIRONMENT} environment"
            )

        # Define minimum lengths for different secrets
        min_lengths = {
            "SECRET_KEY": 32,
            "POSTGRES_PASSWORD": 16,
            "FIRST_SUPERUSER_PASSWORD": 12,
        }

        min_length = min_lengths.get(var_name, 8)

        if len(value) < min_length:
            raise ValueError(
                f"{var_name} must be at least {min_length} characters long "
                f"(current: {len(value)} characters)"
            )

        # Check for weak patterns
        if value.isdigit():
            raise ValueError(f"{var_name} cannot be only numbers")

        if value.isalpha():
            raise ValueError(f"{var_name} cannot be only letters")

        # Check for common weak passwords
        weak_passwords = ["password", "123456", "admin", "test", "secret"]
        if value.lower() in weak_passwords:
            raise ValueError(f"{var_name} uses a common weak password")

    @model_validator(mode="after")
    def _enforce_non_default_secrets(self) -> Self:
        # Check for default values
        self._check_default_secret("POSTGRES_PASSWORD", self.POSTGRES_PASSWORD)
        self._check_default_secret(
            "FIRST_SUPERUSER_PASSWORD", self.FIRST_SUPERUSER_PASSWORD
        )

        # bcrypt hashes at most 72 bytes; a longer first superuser password would
        # only fail later, when init_db creates the account.
        if len(self.FIRST_SUPERUSER_PASSWORD.encode("utf-8")) > BCRYPT_MAX_BYTES:
            raise ValueError(
                f"FIRST_SUPERUSER_PASSWORD must be at most {BCRYPT_MAX_BYTES} bytes"
            )

        # Validate secret strength for production
        self._validate_secret_strength("POSTGRES_PASSWORD", self.POSTGRES_PASSWORD)
        self._validate_secret_strength(
            "FIRST_SUPERUSER_PASSWORD", self.FIRST_SUPERUSER_PASSWORD
        )

        # Reject wildcard / overly-broad CORS origins outside local. The CORS
        # middleware runs with allow_credentials=True, so a "*" origin would
        # expose credentialed cross-origin access.
        if self.ENVIRONMENT != "local":
            for origin in self.all_cors_origins:
                if origin == "*" or origin.startswith("*"):
                    raise ValueError(
                        "Wildcard CORS origins are not allowed in the "
                        f"{self.ENVIRONMENT} environment (allow_credentials is enabled)."
                    )

        return self


# Global settings instance for convenience
# Use this for simple imports, but prefer get_settings() dependency for testability
settings = Settings()  # type: ignore


# Dependency for injecting settings
# This allows test overrides and follows best practices
def get_settings() -> Settings:
    """
    Dependency to get settings instance.

    Use this in FastAPI dependencies when you need testable settings.
    The function can be overridden in tests to provide custom settings.

    Example:
        @router.get("/")
        def my_route(settings: Annotated[Settings, Depends(get_settings)]):
            return {"project": settings.PROJECT_NAME}
    """
    return settings
