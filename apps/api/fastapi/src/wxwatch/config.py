from pathlib import Path

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class WxWatchConfig(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="WXWATCH_",
        env_file=".env.local",
        extra="ignore",
        env_ignore_empty=True,
    )
    DATABASE_URL: str | None = None
    # This process's pool for this database. The defaults are SQLAlchemy's; the
    # worker is given less (docs/env.md connection budget).
    DATABASE_POOL_SIZE: int = 5
    DATABASE_MAX_OVERFLOW: int = 10
    INGEST_TOKEN: SecretStr | None = None
    # Scoped to POST /wxwatch/receiver-alerts only (#4142). While unset, that
    # route still accepts INGEST_TOKEN so a rollout can set the API first.
    RECEIVER_TOKEN: SecretStr | None = None
    LOCAL_IMAGES_DIR: Path | None = None
    LOCAL_ASSET_ROOTS: dict[str, Path] = Field(default_factory=dict)
    NHC_ROOT: Path | None = None
    # Organisation whose notification settings choose who hears about NHC failures.
    ALERT_ORGANISATION_ID: str = "gaa"
    # A collector source is reported as stale when its last finished run is
    # older than this. Collectors run every 15 minutes; a value under 30 is
    # treated as 30. Raise it, or ignore the source, for a collector that is
    # scheduled less often.
    FEED_STALE_MINUTES: int = 180
    # Comma-separated collector sources never reported as stale, for example
    # one that is paused on purpose.
    FEED_IGNORED_SOURCES: str = ""


wxwatch_settings = WxWatchConfig()
