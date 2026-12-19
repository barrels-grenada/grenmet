"""Response bodies of the GMS Pro METAR read: decoded elements and the issued text only.

No observer, QC state, station internals or register ids.
"""

from typing import Literal

from src.models import BaseModel, UtcDateTime


class GmsProMetarWind(BaseModel):
    #: Degrees true; None when variable (``VRB``).
    direction_deg: int | None = None
    variable: bool = False
    speed_kt: int
    gust_kt: int | None = None


class GmsProMetar(BaseModel):
    #: ICAO location indicator.
    icao: str
    #: The METAR text exactly as the observer accepted it.
    raw_text: str
    observed_at: UtcDateTime
    wind: GmsProMetarWind | None = None
    #: Metres; 9999 is 10 km or more (and what CAVOK stands for).
    visibility_m: int | None = None
    #: Lowest BKN/OVC base or vertical visibility, in feet; None when there is no ceiling.
    ceiling_ft: int | None = None
    #: VFR, MVFR, IFR or LIFR (NWS/AWC thresholds); None when the visibility is not stated.
    flight_category: Literal["VFR", "MVFR", "IFR", "LIFR"] | None = None


class GmsProLatestMetar(BaseModel):
    #: None when the register holds no accepted METAR for the aerodrome.
    metar: GmsProMetar | None = None
