"""Reference-forecast settings (#2426). Decoupled from global Settings."""

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class ReferenceConfig(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env.local",
        env_ignore_empty=True,
        extra="ignore",
    )

    # Open-Meteo free API (no key). Off until the owner turns it on: the free tier is
    # for non-commercial use, so the licence or plan is decided first (#2426).
    OPEN_METEO_ENABLED: bool = False
    OPEN_METEO_BASE_URL: str = "https://api.open-meteo.com/v1/forecast"
    OPEN_METEO_CONNECT_TIMEOUT_SECONDS: float = Field(default=10.0, gt=0, le=60)
    OPEN_METEO_READ_TIMEOUT_SECONDS: float = Field(default=30.0, gt=0, le=120)
    # The job runs once a day; stale after this many hours since the last fetch.
    OPEN_METEO_STALE_AFTER_HOURS: int = Field(default=50, ge=1)

    # ECMWF IFS 0.25 degree, fetched as a JSON series through the same Open-Meteo
    # endpoint (`models=ecmwf_ifs025`), so no GRIB decoding. Needs OPEN_METEO_ENABLED
    # too: it is the same host and the same licence question (#2426).
    ECMWF_ENABLED: bool = False
    ECMWF_STALE_AFTER_HOURS: int = Field(default=50, ge=1)

    @field_validator("OPEN_METEO_BASE_URL")
    @classmethod
    def _https_only(cls, value: str) -> str:
        if not value.startswith("https://"):
            raise ValueError("OPEN_METEO_BASE_URL must start with https://")
        return value


reference_settings = ReferenceConfig()
