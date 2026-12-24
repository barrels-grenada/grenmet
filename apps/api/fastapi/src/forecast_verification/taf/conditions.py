"""What a METAR or a TAF group says, in the categories the scores use.

TAF text is read by ``src.iwxxm.taf`` (the platform's one TAF reader); this file
only turns its groups into categories. METARs are read here because the register's
decoder belongs to another product (ADR-0077). An element a report leaves out or
sends as slashes is ``None``: unknown, never fair weather.
"""

import re
from bisect import bisect_left, bisect_right
from dataclasses import dataclass, field
from enum import Enum

from src.iwxxm import aviation_rules
from src.iwxxm import taf as taf_reader

METRES_PER_STATUTE_MILE = 1609.344
CAVOK_VISIBILITY_M = 9999

#: Upper limit in feet, inclusive, of ceiling categories 1 to 7. Category 8 is a
#: ceiling above 12,000 ft or no ceiling (cloud is reported in hundreds of feet).
CEILING_LIMITS_FT = (100, 400, 900, 1900, 3000, 6500, 12000)
NO_CEILING = 8
CEILING_LABELS = (
    "below 200 ft",
    "200 to 400 ft",
    "500 to 900 ft",
    "1000 to 1900 ft",
    "2000 to 3000 ft",
    "3100 to 6500 ft",
    "6600 to 12000 ft",
    "above 12000 ft or no ceiling",
)
#: Lower limit in statute miles, inclusive, of visibility categories 2 to 5.
#: Category 5 runs to 5 miles inclusive and category 6 is anything better.
VISIBILITY_LIMITS_SM = (0.5, 1.0, 2.0, 3.0)
VISIBILITY_TOP_SM = 5.0
VISIBILITY_LABELS = (
    "below 1/2 mile (800 m)",
    "1/2 to below 1 mile (1600 m)",
    "1 to below 2 miles (3200 m)",
    "2 to below 3 miles (4800 m)",
    "3 to 5 miles (8000 m)",
    "above 5 miles",
)
FLIGHT_LABELS = ("LIFR", "IFR", "MVFR", "VFR")
#: Flight category (1 LIFR to 4 VFR) of each ceiling and visibility category.
_CEILING_FLIGHT = (1, 1, 2, 3, 3, 4, 4, 4)
_VISIBILITY_FLIGHT = (1, 1, 2, 2, 3, 4)
#: Visibility category that is MVFR on its own.
_MVFR_VISIBILITY = 5

#: A gust below this is ignored on both sides.
MIN_GUST_KT = 16


class TafPhenomenon(str, Enum):
    THUNDERSTORM = "thunderstorm"
    RAIN = "rain"
    #: Fog, mist and haze, scored as one.
    OBSCURATION = "obscuration"


NO_WEATHER: frozenset[TafPhenomenon] = frozenset()


@dataclass(frozen=True)
class Wind:
    #: ``None`` when variable.
    direction: int | None
    speed: int
    gust: int | None = None


@dataclass(frozen=True)
class Exact:
    """The values behind the categories, for scores that use limits of their own.
    ``None`` is an element that is not known (a report) or not stated (a TAF group)."""

    #: 10,000 for 10 km or more.
    visibility_m: int | None = None
    #: Moderate or heavy precipitation, or a thunderstorm.
    precipitation: bool | None = None
    #: ``(amount, feet)``, the amount from 1 FEW to 4 OVC or vertical visibility.
    layers: tuple[tuple[int, int], ...] | None = None


@dataclass(frozen=True)
class Conditions:
    """A full set of conditions; ``None`` is an element that is not known."""

    wind: Wind | None = None
    visibility: int | None = None
    ceiling: int | None = None
    weather: frozenset[TafPhenomenon] | None = None
    #: Not part of what makes two sets of conditions equal.
    exact: Exact = field(default=Exact(), compare=False)


#: A report that says nothing, such as one of slashes only.
NOTHING = Conditions()


@dataclass(frozen=True)
class Group:
    """What one TAF group states; ``None`` is an element it does not mention."""

    wind: Wind | None = None
    visibility: int | None = None
    ceiling: int | None = None
    #: Empty for NSW or CAVOK: the group says there is no weather.
    weather: frozenset[TafPhenomenon] | None = None
    #: It names weather that the coding rules forbid (MIRA): what it means is unknown.
    weather_unknown: bool = False
    exact: Exact = field(default=Exact(), compare=False)


def ceiling_category(feet: int | None) -> int:
    """1 to 8; ``None`` is a sky without a ceiling."""
    return NO_CEILING if feet is None else bisect_left(CEILING_LIMITS_FT, feet) + 1


def visibility_category(metres: int) -> int:
    """1 to 6. Metres are compared in statute miles, as the register's flight
    category does, so 8000 m is still inside 5 miles."""
    miles = metres / METRES_PER_STATUTE_MILE
    if miles > VISIBILITY_TOP_SM:
        return len(VISIBILITY_LABELS)
    return bisect_right(VISIBILITY_LIMITS_SM, miles) + 1


def flight_category(ceiling: int, visibility: int) -> int:
    """1 LIFR, 2 IFR, 3 MVFR, 4 VFR: the worse of the two decides."""
    return min(_CEILING_FLIGHT[ceiling - 1], _VISIBILITY_FLIGHT[visibility - 1])


def scored_weather(
    weather: frozenset[TafPhenomenon], visibility: int | None
) -> frozenset[TafPhenomenon]:
    """Drop fog, mist and haze that do not matter to a pilot.

    They count when visibility is below 3 miles, or when they alone hold it at 3 to
    5 miles; light haze in good visibility, or mist in rain, is not scored."""
    if TafPhenomenon.OBSCURATION not in weather:
        return weather
    matters = visibility is not None and (
        visibility < _MVFR_VISIBILITY
        or (visibility == _MVFR_VISIBILITY and TafPhenomenon.RAIN not in weather)
    )
    return weather if matters else weather - {TafPhenomenon.OBSCURATION}


_WEATHER = re.compile(
    r"^(?:\+|-)?(?:MI|BC|PR|DR|BL|SH|TS|FZ)?"
    r"(?:DZ|RA|SN|SG|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PO|SQ|FC|SS|DS){0,3}$"
)


_PRECIPITATION = frozenset({"DZ", "RA", "SN", "SG", "PL", "GR", "GS", "UP"})
_AMOUNTS = {"FEW": 1, "SCT": 2, "BKN": 3, "OVC": 4}
UNLIMITED_VISIBILITY_M = 10_000


def _exact_visibility(metres: int) -> int:
    return UNLIMITED_VISIBILITY_M if metres >= CAVOK_VISIBILITY_M else metres


def _precipitates(token: str) -> bool:
    """Precipitation of any intensity, or a thunderstorm, at the aerodrome."""
    code = token.lstrip("+-")
    if code.startswith("VC"):
        return False
    pairs = {code[i : i + 2] for i in range(0, len(code), 2)}
    return bool(pairs & (_PRECIPITATION | {"TS"}))


def _matters(token: str) -> bool:
    """Moderate or heavy precipitation, or a thunderstorm, at the aerodrome."""
    code = token.lstrip("+-")
    if code.startswith("VC"):
        return False
    pairs = {code[i : i + 2] for i in range(0, len(code), 2)}
    return "TS" in pairs or (not token.startswith("-") and bool(pairs & _PRECIPITATION))


def _phenomena(token: str, *, light_rain: bool = True) -> frozenset[TafPhenomenon]:
    """What a weather token names. Weather in the vicinity is not at the aerodrome.

    ``light_rain`` off leaves out rain of light intensity."""
    code = token.lstrip("+-")
    if code.startswith("VC"):
        return NO_WEATHER
    found = set()
    if code.startswith("TS"):
        found.add(TafPhenomenon.THUNDERSTORM)
        code = code[2:]
    pairs = {code[i : i + 2] for i in range(0, len(code), 2)}
    if "RA" in pairs and (light_rain or not token.startswith("-")):
        found.add(TafPhenomenon.RAIN)
    if pairs & {"FG", "BR", "HZ"}:
        found.add(TafPhenomenon.OBSCURATION)
    return frozenset(found)


def _gust(value: int | None) -> int | None:
    return None if value is None or value < MIN_GUST_KT else value


# --- METAR and SPECI ----------------------------------------------------------------

_TREND = ("NOSIG", "BECMG", "TEMPO", "RMK")
_TIME = re.compile(r"^\d{6}Z$")
_WIND = re.compile(r"^(VRB|\d{3})(\d{2,3})(?:G(\d{2,3}))?KT$")
_VISIBILITY = re.compile(r"^(\d{4})(?:NDV)?$")
_CLOUD = re.compile(r"^(FEW|SCT|BKN|OVC)(\d{3})(?:CB|TCU|///)?$")
_VERTICAL = re.compile(r"^VV(\d{3})$")
_CLEAR = ("NSC", "NCD", "SKC", "CLR")
#: A ceiling is stated but its height is not: the ceiling is unknown, not absent.
_UNKNOWN_CEILING = re.compile(r"^(?:(?:BKN|OVC)///|VV///|/{6})")


def _ceiling_ft(layers: list[tuple[int, int]]) -> int | None:
    """The lowest BKN or OVC, or the vertical visibility."""
    return min((feet for amount, feet in layers if amount >= 3), default=None)


def read_report(text: str, *, light_rain: bool = True) -> Conditions | None:
    """The conditions a METAR or SPECI reports; ``None`` for NIL, an empty text or one
    in which nothing could be read.

    Weather stands before the cloud in a report, so its absence means fair weather
    only when the report goes on to the cloud. A text cut short says nothing, and nor
    does a station that measured neither the visibility nor the cloud. Weather that
    the coding rules forbid is unknown weather.
    ``light_rain`` off reads light rain as no rain."""
    tokens = [t for t in re.split(r"[\s=]+", text.strip().upper()) if t]
    end = next((i for i, t in enumerate(tokens) if t in _TREND), len(tokens))
    body = tokens[:end]
    if not body or "NIL" in body:
        return None
    wind: Wind | None = None
    metres: int | None = None
    layers: list[tuple[int, int]] = []
    matters = False
    sky_stated = ceiling_unknown = weather_stated = False
    weather_unknown = "//" in body
    weather: frozenset[TafPhenomenon] = NO_WEATHER
    # A station can be called like a weather group: SASA is an aerodrome.
    begin = next((i + 1 for i, t in enumerate(body) if _TIME.match(t)), 0)
    for token in body[begin:]:
        if match := _WIND.match(token):
            direction, speed, gust = match.groups()
            wind = Wind(
                None if direction == "VRB" else int(direction),
                int(speed),
                _gust(int(gust) if gust else None),
            )
        elif token == "CAVOK":
            metres = CAVOK_VISIBILITY_M
            sky_stated = True
        elif metres is None and (match := _VISIBILITY.match(token)):
            metres = int(match.group(1))
        elif match := _CLOUD.match(token):
            sky_stated = True
            layers.append((_AMOUNTS[match.group(1)], int(match.group(2)) * 100))
        elif match := _VERTICAL.match(token):
            sky_stated = True
            layers.append((_AMOUNTS["OVC"], int(match.group(1)) * 100))
        elif token in _CLEAR:
            sky_stated = True
        elif _UNKNOWN_CEILING.match(token):
            ceiling_unknown = True
        elif (
            _WEATHER.match(token) or aviation_rules.WEATHER.match(token)
        ) and not aviation_rules.is_allowed_weather(token):
            weather_unknown = True
        elif _WEATHER.match(token):
            weather_stated = True
            weather |= _phenomena(token, light_rain=light_rain)
            matters = matters or _matters(token)
    past_weather = sky_stated or ceiling_unknown
    if (
        wind is None
        and metres is None
        and not (past_weather or weather_stated or weather_unknown)
    ):
        return None
    looked = sky_stated or (ceiling_unknown and metres is not None)
    if not (weather_stated or looked):
        weather_unknown = True
    ceiling = (
        None
        if ceiling_unknown or not sky_stated
        else ceiling_category(_ceiling_ft(layers))
    )
    return Conditions(
        wind,
        None if metres is None else visibility_category(metres),
        ceiling,
        None if weather_unknown else weather,
        Exact(
            None if metres is None else _exact_visibility(metres),
            None if weather_unknown else matters,
            None if ceiling_unknown or not sky_stated else tuple(layers),
        ),
    )


# --- TAF ----------------------------------------------------------------------------


def _taf_wind(forecast: taf_reader.Forecast) -> Wind | None:
    if forecast.wind_knots is None:
        return None
    return Wind(
        forecast.wind_direction, forecast.wind_knots, _gust(forecast.gust_knots)
    )


def taf_group(
    forecast: taf_reader.Forecast, *, temporary: bool = False, light_rain: bool = True
) -> Group:
    """The elements one group of a TAF states.

    A ``temporary`` group (TEMPO, PROB) that names only weather that is not scored says
    nothing about the weather: showers near by, drizzle, a squall or a funnel cloud do
    not stop the prevailing rain. Drizzle is precipitation to ICAO, so it is stated in
    ``exact``. Weather that the coding rules forbid makes the weather of the group
    unknown."""
    if forecast.cavok:
        return Group(
            wind=_taf_wind(forecast),
            visibility=visibility_category(CAVOK_VISIBILITY_M),
            ceiling=NO_CEILING,
            weather=NO_WEATHER,
            exact=Exact(UNLIMITED_VISIBILITY_M, precipitation=False, layers=()),
        )
    ceiling: int | None = None
    layers: list[tuple[int, int]] | None = None
    if (
        forecast.layers
        or forecast.vertical_visibility_ft is not None
        or forecast.no_significant_cloud
    ):
        layers = [(_AMOUNTS[amount], feet) for amount, feet, _ in forecast.layers]
        if forecast.vertical_visibility_ft is not None:
            layers.append((_AMOUNTS["OVC"], forecast.vertical_visibility_ft))
        ceiling = ceiling_category(_ceiling_ft(layers))
    weather: frozenset[TafPhenomenon] | None = None
    precipitation: bool | None = None
    tokens = forecast.weather
    unknown = not all(map(aviation_rules.is_allowed_weather, tokens))
    # Light rain counts here also when it is read as no rain: it says the rain is light.
    scored = any(_phenomena(token) for token in tokens)
    all_of_it = forecast.no_significant_weather or (bool(tokens) and not temporary)
    if not unknown and (all_of_it or scored):
        weather = NO_WEATHER.union(
            *(_phenomena(token, light_rain=light_rain) for token in tokens)
        )
    if not unknown and (all_of_it or scored or any(map(_precipitates, tokens))):
        precipitation = any(_matters(token) for token in tokens)
    return Group(
        wind=_taf_wind(forecast),
        visibility=(
            None
            if forecast.visibility_m is None
            else visibility_category(forecast.visibility_m)
        ),
        ceiling=ceiling,
        weather=weather,
        weather_unknown=unknown,
        exact=Exact(
            None
            if forecast.visibility_m is None
            else _exact_visibility(forecast.visibility_m),
            precipitation,
            None if layers is None else tuple(layers),
        ),
    )


def stated_in_full(group: Group) -> Conditions:
    """The base forecast or an FM group: silence on cloud or weather means none."""
    unknown = group.weather_unknown
    return Conditions(
        wind=group.wind,
        visibility=group.visibility,
        ceiling=NO_CEILING if group.ceiling is None else group.ceiling,
        weather=None if unknown else group.weather or NO_WEATHER,
        exact=Exact(
            group.exact.visibility_m,
            None if unknown else bool(group.exact.precipitation),
            group.exact.layers or (),
        ),
    )


def changed_by(before: Conditions, group: Group) -> Conditions:
    """A BECMG group: only the elements it states change."""
    old, new = before.exact, group.exact
    weather, precipitation = group.weather, new.precipitation
    if weather is None and not group.weather_unknown:
        weather, precipitation = before.weather, old.precipitation
    return Conditions(
        wind=before.wind if group.wind is None else group.wind,
        visibility=before.visibility if group.visibility is None else group.visibility,
        ceiling=before.ceiling if group.ceiling is None else group.ceiling,
        weather=weather,
        exact=Exact(
            old.visibility_m if new.visibility_m is None else new.visibility_m,
            precipitation,
            old.layers if new.layers is None else new.layers,
        ),
    )
