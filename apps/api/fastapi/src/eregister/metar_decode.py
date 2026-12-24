"""Decode the elements a METAR gives a pilot: wind, visibility, ceiling, flight category.

Pure, reads typed METAR text only. Reuses the token patterns of ``metar.py`` (the
register's own METAR check), so a group is read the same way in both places.
"""

import re
from dataclasses import dataclass
from typing import Literal

from .metar import _LAYER, _VERTICAL, _VISIBILITY, _WIND, main_groups
from .value_limits import WIND_DIRECTION_MAX, WIND_MAX_KT

FlightCategory = Literal["VFR", "MVFR", "IFR", "LIFR"]

CAVOK_VISIBILITY_M = 9999
METRES_PER_STATUTE_MILE = 1609.344
FEET_PER_HUNDRED = 100

# Flight categories as the U.S. National Weather Service and the Aviation Weather
# Center define them (the usual reference for VFR/MVFR/IFR/LIFR; ICAO Annex 3 has
# no such classes). Ceiling is the lowest BKN or OVC base, or vertical visibility.
#   LIFR  ceiling below 500 ft          and/or visibility below 1 SM
#   IFR   ceiling 500 to below 1000 ft  and/or visibility 1 to below 3 SM
#   MVFR  ceiling 1000 to 3000 ft       and/or visibility 3 to 5 SM (inclusive)
#   VFR   ceiling above 3000 ft         and     visibility above 5 SM
# The worse of the two decides. A ceiling that is not known can only make it worse, so
# IFR and LIFR stand (IFR is then IFR or worse), and VFR and MVFR are not given. The metric report is compared in statute miles.
LIFR_CEILING_FT = 500
IFR_CEILING_FT = 1000
MVFR_CEILING_FT = 3000
LIFR_VISIBILITY_SM = 1
IFR_VISIBILITY_SM = 3
MVFR_VISIBILITY_SM = 5


@dataclass(frozen=True)
class DecodedMetar:
    wind_direction_deg: int | None = None
    wind_variable: bool = False
    wind_speed_kt: int | None = None
    wind_gust_kt: int | None = None
    visibility_m: int | None = None
    #: Lowest BKN/OVC base or vertical visibility that is stated; None without one.
    ceiling_ft: int | None = None
    #: The ceiling can be lower than ``ceiling_ft``, or present where that is None: a
    #: height or amount was not observed, or the report says nothing about the cloud.
    ceiling_unknown: bool = False
    flight_category: FlightCategory | None = None


_NO_CEILING = frozenset({"CAVOK", "NSC", "NCD", "SKC", "CLR"})
# Cloud that can be a ceiling but does not say how high: BKN///, VV///, a layer whose
# amount was not observed (///015, //////CB), or a BKN, OVC or VV that cannot be read
# (BKN0I5, VV02; VV needs a digit or slash, VVTS is an aerodrome). Other elements that
# were not observed have slashes too and are not cloud: a visibility (////), a
# temperature (///21, /////) and a wind (/////KT, ///15KT).
_UNKNOWN_CEILING = re.compile(
    r"^(?:BKN|OVC|VV.*[\d/]|///(?:\d{3}|///|(?:CB|TCU)?$))(?!.*(?:KTS?|MPS)$)"
)


def _rank(value: float, limits: tuple[float, float, float]) -> int:
    """0 LIFR, 1 IFR, 2 MVFR, 3 VFR for a value against its three limits."""
    lifr, ifr, mvfr = limits
    if value < lifr:
        return 0
    if value < ifr:
        return 1
    return 2 if value <= mvfr else 3


_CATEGORIES: tuple[FlightCategory, ...] = ("LIFR", "IFR", "MVFR", "VFR")
_CEILING_LIMITS = (LIFR_CEILING_FT, IFR_CEILING_FT, MVFR_CEILING_FT)
_VISIBILITY_LIMITS = (LIFR_VISIBILITY_SM, IFR_VISIBILITY_SM, MVFR_VISIBILITY_SM)


def flight_category(
    *,
    visibility_m: float | None,
    ceiling_ft: float | None,
    ceiling_unknown: bool = False,
) -> FlightCategory | None:
    """The category of a visibility and a ceiling (None: the sky has no ceiling).

    With ``ceiling_unknown`` the ceiling can be lower than stated: IFR then means IFR
    or worse, and VFR and MVFR, which would claim too much, are None.

    None when the visibility is not known: a METAR always states it, so a report
    without one is not given a category."""
    if visibility_m is None:
        return None
    rank = _rank(visibility_m / METRES_PER_STATUTE_MILE, _VISIBILITY_LIMITS)
    if ceiling_ft is not None:
        rank = min(rank, _rank(ceiling_ft, _CEILING_LIMITS))
    if ceiling_unknown and rank > _CATEGORIES.index("IFR"):
        return None
    return _CATEGORIES[rank]


def _possible_knots(typed: str | None) -> int | None:
    """A typed speed, or None for none and for one outside ``value_limits``."""
    if typed is None or int(typed) > WIND_MAX_KT:
        return None
    return int(typed)


def decode(metar_text: str) -> DecodedMetar:
    """Read wind, visibility and ceiling from the main body of a METAR or SPECI."""
    direction: int | None = None
    variable = False
    speed: int | None = None
    gust: int | None = None
    visibility: int | None = None
    heights: list[int] = []
    sky_stated = ceiling_unknown = False
    for token in main_groups(metar_text):
        if wind := _WIND.match(token):
            raw_direction, raw_speed, raw_gust = wind.groups()
            if raw_direction != "VRB" and int(raw_direction) > WIND_DIRECTION_MAX:
                continue  # a typing error: its speed is not sure either
            variable = raw_direction == "VRB"
            direction = None if variable else int(raw_direction)
            speed = _possible_knots(raw_speed)
            gust = _possible_knots(raw_gust)
        elif token in _NO_CEILING:
            sky_stated = True
            if token == "CAVOK":
                visibility = CAVOK_VISIBILITY_M
        elif visibility is None and (seen := _VISIBILITY.match(token)):
            visibility = int(seen[1])
        elif (layer := _LAYER.match(token)) and (
            layer[1] in ("FEW", "SCT") or layer[2] != "///"
        ):
            sky_stated = True
            if layer[1] in ("BKN", "OVC"):
                heights.append(int(layer[2]) * FEET_PER_HUNDRED)
        elif (vertical := _VERTICAL.match(token)) and vertical[1] != "///":
            sky_stated = True
            heights.append(int(vertical[1]) * FEET_PER_HUNDRED)
        elif _UNKNOWN_CEILING.match(token):
            ceiling_unknown = True
    ceiling = min(heights, default=None)
    ceiling_unknown = ceiling_unknown or not sky_stated
    return DecodedMetar(
        wind_direction_deg=direction,
        wind_variable=variable,
        wind_speed_kt=speed,
        wind_gust_kt=gust,
        visibility_m=visibility,
        ceiling_ft=ceiling,
        ceiling_unknown=ceiling_unknown,
        flight_category=flight_category(
            visibility_m=visibility,
            ceiling_ft=ceiling,
            ceiling_unknown=ceiling_unknown,
        ),
    )
