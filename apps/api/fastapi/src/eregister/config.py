from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

from src.storage.wis2box_incoming import Wis2boxIncomingConfig


class ERegisterConfig(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="EREGISTER_",
        env_file=".env.local",
        extra="ignore",
        env_ignore_empty=True,
    )
    DATABASE_URL: str | None = None
    # Comma-separated addresses that receive "Email observation". Unset means
    # the action answers 409 "No recipients configured".
    OBS_RECIPIENTS: str = ""
    # Email and WIS2 both need state "accepted" (owner decision, 9 Nov 2026).
    # Set false only to let validated, not-yet-accepted observations be emailed
    # for internal use (marked provisional). WIS2 publication always requires
    # "accepted", whatever this says.
    SEND_REQUIRE_ACCEPTED: bool = True
    # How long an observation email is worth sending, counted from the moment it is
    # queued. After that it is given up and duty staff decide about it. One hour,
    # because the next hourly report replaces it.
    OBS_EMAIL_USEFUL_MINUTES: int = Field(default=60, ge=15, le=1440)

    @property
    def recipients(self) -> list[str]:
        seen: dict[str, None] = {}
        for item in self.OBS_RECIPIENTS.replace(";", ",").split(","):
            address = item.strip().lower()
            if address and "@" in address:
                seen.setdefault(address)
        return list(seen)


# BaseSettings is named again because the settings reference (scripts/docs) looks for it.
class Wis2boxConfig(Wis2boxIncomingConfig, BaseSettings):
    """What the SYNOP CSV for wis2box's csv2bufr needs (no prefix: WIS2BOX_*).

    Where it goes is the shared module's part.
    """

    # Said again: the second base brings its own defaults and would win. A deployment
    # passes what nobody set as an empty text, and that must mean the value below.
    model_config = Wis2boxIncomingConfig.model_config

    # Must equal the wis2box dataset topic exactly (object key prefix).
    WIS2BOX_TOPIC_HIERARCHY: str = (
        "origin/a/wis2/gd-metservice/data/core/weather/surface-based-observations/synop"
    )
    WIS2BOX_MAX_ATTEMPTS: int = 5
    # Station metadata the CSV needs (MBIA, 78958); public values.
    WIS2BOX_WIGOS_ID: str = "0-20000-0-78958"
    WIS2BOX_STATION_LATITUDE: float = 12.0042
    WIS2BOX_STATION_LONGITUDE: float = -61.7862
    WIS2BOX_STATION_HEIGHT_M: float = 12.0
    WIS2BOX_BAROMETER_HEIGHT_M: float = 12.2
    WIS2BOX_THERMOMETER_HEIGHT_M: float = 1.7
    WIS2BOX_ANEMOMETER_HEIGHT_M: float = 10.0


class AwcConfig(BaseSettings):
    """Advisory METAR cross-check against the Aviation Weather Center (#2424)."""

    model_config = SettingsConfigDict(
        env_prefix="AWC_", env_file=".env.local", extra="ignore", env_ignore_empty=True
    )
    # Free public data API, no key. One request per run (every 30 minutes).
    CROSSCHECK_ENABLED: bool = True
    BASE_URL: str = "https://aviationweather.gov/api/data"
    TIMEOUT_SECONDS: float = 10.0
    # Redis cache of the raw payload; keeps reruns from asking again.
    CACHE_SECONDS: int = 600
    # Hours of METARs requested per run (the API returns at most 400 entries).
    HOURS: int = 3


eregister_settings = ERegisterConfig()
wis2box_settings = Wis2boxConfig()
awc_settings = AwcConfig()
