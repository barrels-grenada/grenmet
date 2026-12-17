"""Aviation met settings. Decoupled from global Settings (fastapi-best-practices)."""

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


aviationmet_settings = AviationmetConfig()
