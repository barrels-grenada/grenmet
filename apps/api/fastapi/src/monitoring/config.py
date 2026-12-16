from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

MIN_PROBE_TOKEN_LENGTH = 32


class MonitoringConfig(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="MONITORING_",
        env_file=".env.local",
        extra="ignore",
        env_ignore_empty=True,
    )
    # Bearer secret for the uptime probe route (Better Stack sends it as a header).
    # Unset, or shorter than 32 characters, the route answers 404 as if absent.
    PROBE_TOKEN: SecretStr | None = None
    # Phone-app error reports forwarded to Sentry per hour, across all addresses
    # (src/monitoring/forward_budget.py). Above it, reports are counted and kept back.
    CLIENT_ERROR_FORWARD_PER_HOUR: int = 600

    # Uptime history (src/monitoring/uptime.py). Public URLs the worker checks every
    # five minutes. Unset website: not checked. Unset CAP feed: the public
    # latest-active feed of API_BASE_URL outside local; locally nothing is checked.
    UPTIME_WEBSITE_URL: str | None = None
    UPTIME_CAP_FEED_URL: str | None = None
    UPTIME_TIMEOUT_SECONDS: float = 10.0
    # At least 30, so a 0 or negative value cannot purge the table.
    UPTIME_RETENTION_DAYS: int = Field(default=400, ge=30)

    def probe_secret(self) -> str | None:
        if self.PROBE_TOKEN is None:
            return None
        value = self.PROBE_TOKEN.get_secret_value()
        return value if len(value) >= MIN_PROBE_TOKEN_LENGTH else None


monitoring_settings = MonitoringConfig()
