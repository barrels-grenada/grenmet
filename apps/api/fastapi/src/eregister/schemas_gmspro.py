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
    #: Lowest BKN/OVC base or vertical visibility stated, in feet. None alone does not
    #: mean a sky without a ceiling: read it with ``ceiling_unknown``.
    ceiling_ft: int | None = None
    #: The ceiling can be lower than ``ceiling_ft``, or present where that is None: a
    #: height (BKN///, VV///) or amount (///015) was not observed, a group in the place of
    #: the cloud cannot be read, or the report has no cloud group.
    ceiling_unknown: bool = False
    #: VFR, MVFR, IFR or LIFR (NWS/AWC thresholds); None when the visibility is not
    #: stated, or when the ceiling is not known and what is known is not IFR already. IFR
    #: with ``ceiling_unknown`` is IFR or worse.
    flight_category: Literal["VFR", "MVFR", "IFR", "LIFR"] | None = None


class GmsProLatestMetar(BaseModel):
    #: None when the register holds no accepted METAR for the aerodrome.
    metar: GmsProMetar | None = None
