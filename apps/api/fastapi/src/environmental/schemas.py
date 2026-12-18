import datetime as dt
from typing import Literal

from pydantic import Field

from src.models import BaseModel, UtcDateTime


class Provenance(BaseModel):
    """Where a value came from. Always external: these are not GMS products."""

    source: str
    issued_at: UtcDateTime | None = None
    fetched_at: UtcDateTime | None = None
    status: Literal["external"] = "external"


class MarineRow(BaseModel):
    time: UtcDateTime
    wave_height_m: float | None = Field(
        default=None, description="Significant wave height (VHM0)"
    )
    swell_height_m: float | None = Field(
        default=None, description="Primary swell height"
    )
    swell_period_s: float | None = Field(
        default=None, description="Primary swell mean period"
    )
    swell_direction_deg: float | None = Field(
        default=None, description="Primary swell mean direction (coming from), degrees"
    )
    sea_surface_temp_c: float | None = None


class AirRow(BaseModel):
    time: UtcDateTime
    uv_index: float | None = Field(
        default=None,
        description=(
            "UV index averaged over the preceding 3-hour forecast step; the "
            "midday peak is higher"
        ),
    )
    dust_aod_550: float | None = Field(
        default=None, description="Dust aerosol optical depth at 550 nm (unitless)"
    )


class _EnvironmentResponse(BaseModel):
    # False when credentials are unset or nothing has been fetched yet; clients
    # must then show an unavailable state, never sample data.
    available: bool
    point: str
    point_name: str
    lat: float
    lon: float
    provenance: Provenance | None = None
    attribution: str
    # Always false: external data labelled "not a GMS product".
    is_gms_product: Literal[False] = False
    # True when older than the forecast freshness limit (12 h by default).
    stale: bool = False


class MarineResponse(_EnvironmentResponse):
    latest: MarineRow | None = None
    series: list[MarineRow] = []


class AirResponse(_EnvironmentResponse):
    latest: AirRow | None = None
    series: list[AirRow] = []


class ClimateDay(BaseModel):
    date: dt.date
    precipitation_mm: float | None = Field(
        default=None, description="Corrected precipitation, mm per day"
    )
    solar_kwh_m2: float | None = Field(
        default=None,
        description="All-sky surface shortwave downward irradiance, kWh/m2 per day",
    )


class ClimateDailyResponse(_EnvironmentResponse):
    """NASA POWER daily series for one point, oldest day first."""

    series: list[ClimateDay] = []


class EarthquakeEvent(BaseModel):
    id: str = Field(description="USGS event id")
    time: UtcDateTime
    magnitude: float
    magnitude_type: str | None = None
    place: str | None = Field(default=None, description="USGS place description")
    lat: float
    lon: float
    depth_km: float | None = None
    distance_km: float = Field(description="Distance from Grenada (12.1N 61.7W), km")
    url: str | None = Field(default=None, description="USGS event page")
    tsunami: bool = Field(
        default=False, description="USGS tsunami flag; not a tsunami warning"
    )


class NaturalEventItem(BaseModel):
    id: str = Field(description="NASA EONET event id")
    title: str
    category: str = Field(description="EONET category id, e.g. volcanoes")
    category_title: str
    time: UtcDateTime = Field(description="Date of the newest position report")
    lat: float
    lon: float
    distance_km: float = Field(description="Distance from Grenada (12.1N 61.7W), km")
    closed_at: UtcDateTime | None = Field(
        default=None, description="Set once EONET has closed the event"
    )
    magnitude_value: float | None = None
    magnitude_unit: str | None = None
    source_id: str | None = Field(
        default=None, description="EONET id of the first reporting source"
    )
    url: str | None = Field(default=None, description="EONET event page")


class NaturalEventsResponse(BaseModel):
    """Recent natural events near Grenada, newest first. Never an official warning."""

    # False when the fetch is switched off or nothing has been stored; clients
    # must then show an unavailable state, never sample data.
    available: bool
    radius_km: float
    provenance: Provenance | None = None
    attribution: str
    # Always false: external data labelled "not a GMS product".
    is_gms_product: Literal[False] = False
    stale: bool = False
    events: list[NaturalEventItem] = []


class EarthquakesResponse(BaseModel):
    """Recent earthquakes near Grenada, newest first. Never an official warning."""

    # False when the fetch is switched off or nothing has been stored; clients
    # must then show an unavailable state, never sample data.
    available: bool
    radius_km: float
    min_magnitude: float
    provenance: Provenance | None = None
    attribution: str
    # Always false: external data labelled "not a GMS product".
    is_gms_product: Literal[False] = False
    stale: bool = False
    events: list[EarthquakeEvent] = []


class SpaceWeatherScaleLevel(BaseModel):
    scale: int | None = Field(
        default=None, ge=0, le=5, description="NOAA scale level, 0 (none) to 5"
    )
    text: str | None = Field(default=None, description="NOAA word for the level")


class SpaceWeatherAlert(BaseModel):
    id: str
    product_id: str = Field(description="SWPC product code, e.g. ALTK06")
    issued_at: UtcDateTime
    headline: str | None = None
    message: str


class SpaceWeatherResponse(BaseModel):
    """Current NOAA space-weather scales and recent alerts. Never an official warning."""

    # False when the fetch is switched off or no fetch has succeeded yet; clients
    # must then show an unavailable state, never sample data.
    available: bool
    provenance: Provenance | None = None
    attribution: str
    source_url: str = Field(description="SWPC site, for the credit link")
    # Always false: external data labelled "not a GMS product".
    is_gms_product: Literal[False] = False
    stale: bool = False
    observed_at: UtcDateTime | None = None
    geomagnetic: SpaceWeatherScaleLevel | None = Field(
        default=None, description="G scale: geomagnetic storms (GNSS, HF at high lat)"
    )
    solar_radiation: SpaceWeatherScaleLevel | None = Field(
        default=None, description="S scale: solar radiation storms"
    )
    radio_blackout: SpaceWeatherScaleLevel | None = Field(
        default=None, description="R scale: HF radio blackouts"
    )
    alerts: list[SpaceWeatherAlert] = []
