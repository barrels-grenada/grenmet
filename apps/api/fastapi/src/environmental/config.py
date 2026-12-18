"""Environmental-data settings. Decoupled from global Settings."""

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class EnvironmentalConfig(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env.local",
        env_ignore_empty=True,
        extra="ignore",
    )

    # Copernicus Marine Service (free account). Both unset = marine disabled.
    COPERNICUSMARINE_SERVICE_USERNAME: str | None = None
    COPERNICUSMARINE_SERVICE_PASSWORD: SecretStr | None = None
    # Global Ocean Waves Analysis and Forecast (GLOBAL_ANALYSISFORECAST_WAV_001_027):
    # 3-hourly instantaneous, 1/12 degree.
    COPERNICUS_WAVE_DATASET_ID: str = "cmems_mod_glo_wav_anfc_0.083deg_PT3H-i"
    # Global Ocean Physics Analysis and Forecast (GLOBAL_ANALYSISFORECAST_PHY_001_024):
    # hourly mean, 1/12 degree; `thetao` at the shallowest level is the SST.
    COPERNICUS_SST_DATASET_ID: str = "cmems_mod_glo_phy_anfc_0.083deg_PT1H-m"

    # Copernicus Atmosphere Data Store (free account). Both unset = air disabled.
    CDSAPI_URL: str = "https://ads.atmosphere.copernicus.eu/api"
    CDSAPI_KEY: SecretStr | None = None
    CAMS_DATASET_ID: str = "cams-global-atmospheric-composition-forecasts"

    # Forecast horizon stored per point.
    ENVIRONMENT_FORECAST_HOURS: int = Field(default=120, ge=24, le=240)
    # Forecasts count as stale after this age (docs: forecasts 12 h).
    ENVIRONMENT_STALE_AFTER_HOURS: int = Field(default=12, ge=1)
    ENVIRONMENT_REQUEST_TIMEOUT_SECONDS: int = Field(default=600, ge=30)

    # NASA POWER daily point data (no key). Off until the owner turns it on (#2425).
    NASA_POWER_ENABLED: bool = False
    NASA_POWER_BASE_URL: str = "https://power.larc.nasa.gov/api/temporal/daily/point"
    # Each run re-fetches this many days back so late revisions overwrite.
    NASA_POWER_LOOKBACK_DAYS: int = Field(default=45, ge=3, le=366)
    NASA_POWER_CONNECT_TIMEOUT_SECONDS: float = Field(default=10.0, gt=0, le=60)
    NASA_POWER_READ_TIMEOUT_SECONDS: float = Field(default=45.0, gt=0, le=120)
    # Daily data lags a few days; stale after this many hours since the last fetch.
    NASA_POWER_STALE_AFTER_HOURS: int = Field(default=48, ge=1)

    # USGS earthquakes within USGS_QUAKES_RADIUS_KM of Grenada (no key). Off until the
    # owner turns it on (#2430).
    USGS_QUAKES_ENABLED: bool = False
    USGS_QUAKES_BASE_URL: str = "https://earthquake.usgs.gov/fdsnws/event/1/query"
    USGS_QUAKES_RADIUS_KM: float = Field(default=500.0, gt=0, le=1000)
    USGS_QUAKES_MIN_MAGNITUDE: float = Field(default=4.0, ge=0, le=9)
    # Each run re-fetches this many days back so USGS revisions overwrite.
    USGS_QUAKES_LOOKBACK_DAYS: int = Field(default=30, ge=1, le=365)
    USGS_QUAKES_CONNECT_TIMEOUT_SECONDS: float = Field(default=10.0, gt=0, le=60)
    USGS_QUAKES_READ_TIMEOUT_SECONDS: float = Field(default=30.0, gt=0, le=120)
    # The job runs hourly; stale after this many hours since the last fetch.
    USGS_QUAKES_STALE_AFTER_HOURS: int = Field(default=3, ge=1)

    # NASA EONET natural events (volcanoes, wildfires, storms) within
    # EONET_RADIUS_KM of Grenada (no key). Off until the owner turns it on (#2430).
    EONET_ENABLED: bool = False
    EONET_BASE_URL: str = "https://eonet.gsfc.nasa.gov/api/v3/events"
    EONET_RADIUS_KM: float = Field(default=1000.0, gt=0, le=2000)
    # Each run re-fetches this many days back so closures and revisions overwrite.
    EONET_LOOKBACK_DAYS: int = Field(default=30, ge=1, le=365)
    EONET_CONNECT_TIMEOUT_SECONDS: float = Field(default=10.0, gt=0, le=60)
    EONET_READ_TIMEOUT_SECONDS: float = Field(default=30.0, gt=0, le=120)
    # The job runs every 3 hours; stale after this many hours since the last fetch.
    EONET_STALE_AFTER_HOURS: int = Field(default=8, ge=1)

    # NOAA SWPC space-weather scales (G, S, R) and alerts (no key). Off until the
    # owner turns it on (#2430). The base URL must stay on a SWPC host.
    SWPC_ENABLED: bool = False
    SWPC_BASE_URL: str = "https://services.swpc.noaa.gov/products/"
    SWPC_CONNECT_TIMEOUT_SECONDS: float = Field(default=10.0, gt=0, le=60)
    SWPC_READ_TIMEOUT_SECONDS: float = Field(default=20.0, gt=0, le=120)
    # The job runs every 15 minutes; stale after this many hours since the last fetch.
    SWPC_STALE_AFTER_HOURS: int = Field(default=1, ge=1)

    @field_validator("EONET_BASE_URL")
    @classmethod
    def _eonet_host(cls, value: str) -> str:
        if not value.startswith("https://eonet.gsfc.nasa.gov/"):
            raise ValueError("EONET_BASE_URL must be on https://eonet.gsfc.nasa.gov/")
        return value

    @property
    def marine_enabled(self) -> bool:
        return bool(
            self.COPERNICUSMARINE_SERVICE_USERNAME
            and self.COPERNICUSMARINE_SERVICE_PASSWORD
            and self.COPERNICUSMARINE_SERVICE_PASSWORD.get_secret_value()
        )

    @property
    def air_enabled(self) -> bool:
        return bool(self.CDSAPI_KEY and self.CDSAPI_KEY.get_secret_value())


environmental_settings = EnvironmentalConfig()
