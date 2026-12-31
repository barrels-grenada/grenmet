"""Aviation met settings. Decoupled from global Settings (fastapi-best-practices)."""

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class AviationmetConfig(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env.local",
        env_ignore_empty=True,
        extra="ignore",
    )

    # The organisation whose issued TAFs GMS Pro readers see, labelled
    # "Grenada Meteorological Service". Same organisation the codebase already
    # treats as GMS (default ``gaa``). An empty value returns nothing.
    AVIATIONMET_ISSUER_ORGANISATION_ID: str = "gaa"

    # Plain-language TAF/METAR summary (``summary.py``). Off until BOTH the feature
    # flag ``aviationmet-plain-summary`` is on and the owner adds the key. Empty
    # means no summary and no call. The owner adds it as a secret; nothing here
    # writes an env file.
    AVIATIONMET_ANTHROPIC_API_KEY: SecretStr = SecretStr("")
    # Hard ceiling on billed calls per UTC day; past it the summary is null.
    AVIATIONMET_SUMMARY_DAILY_CALL_CAP: int = Field(default=200, ge=0, le=10_000)

    # Look our METARs, SPECIs and TAFs up at aviationweather.gov every ten minutes
    # (``report_lookup.py``): two requests, no key, nothing about us but the aerodrome.
    AVIATIONMET_REPORT_LOOKUP_ENABLED: bool = True


aviationmet_settings = AviationmetConfig()
