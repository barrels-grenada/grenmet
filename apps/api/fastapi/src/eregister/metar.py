"""The METAR an observation implies, and a check of a typed METAR against it.

One entry gives two reports at the top of the register: the SYNOP and the METAR. The
register builds the METAR from the coded groups (this module), the observer may edit
it, and any element that disagrees with the observation is a warning.

Rounding follows ICAO Annex 3 Appendix 3, as carried in WMO-No. 49 Vol. II (2018,
updated 2021), which is the edition on file. Annex 3 Amendment 82 (applicable from
27 November 2025) is not on file: re-check these steps against it.

- 4.1.5.1  wind direction to 10 degrees and speed to 1 kt, rounded to the nearest step
- 4.1.5.2  gusts reported at 10 kt or more above the mean; under 1 kt is calm
- 4.2.4.1  visibility in 50 m steps under 800 m, 100 m steps to 5 km, 1 km steps to
           10 km, 9999 from 10 km, rounded down
- 4.5.4    cloud base in 100 ft steps to 10 000 ft, rounded down; FEW 1-2, SCT 3-4,
           BKN 5-7, OVC 8 oktas; layers by the criteria of 4.5.4.3 (e)
- 4.6.2.1  temperature and dew point to the nearest whole degree, 0.5 rounded up
- 4.7.3.1  QNH in whole hPa, rounded down

All functions are pure. A SYNOP code stands for a range (it was itself rounded down), so
the expected values are sets of everything the observation allows, and ``text`` shows
one natural choice for the observer to copy.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from math import floor

from . import value_limits
from .corrections import COR_MODIFIER
from .schemas import SynopDecoded, SynopValidationIssue, SynopWorkbook

# Grenada (Maurice Bishop International): the identifier of a station with no aerodrome
# set in the station registry (78958 is seeded with it, migration eregister_0010).
ICAO = "TGPY"
FIELD = "metar_text"
KNOTS_PER_MS = 1.943_84
FEET_PER_METRE = 3.280_84
METRES_PER_HUNDRED_FEET = 30.48
OPERATIONAL_CLOUD_M = 1500.0  # 5000 ft; GMS may use the higher minimum sector altitude
GUST_EXCESS_KT = 10
CALM_BELOW_KT = 1
OBSCURED = 9
CUMULONIMBUS = 9
# CL 3 and 9 are cumulonimbus, and CL 2 can be towering cumulus.
LOW_TYPES_NOT_SIGNIFICANT = frozenset({0, 1, 4, 5, 6, 7, 8})
LOW_GENERA = frozenset({6, 7, 8})  # Sc, St and Cu (Code table 0500)
LOWEST_HEIGHTS_ABOVE_1500_M = frozenset({7, 8, 9})  # Code table 1600
VISIBILITY_TEN_KM = 10_000
VISIBILITY_METAR_TOP = 9999
VISIBILITY_FINE_LIMIT = 800
VISIBILITY_MEDIUM_LIMIT = 5000
WIND_NO_DIRECTION = 99
SAFE_FLOAT_MARGIN = 1e-9
# Code table 4377 for VV 90 to 99 (metres, lower bound of each class).
_COARSE_VISIBILITY = (0, 50, 200, 500, 1000, 2000, 4000, 10000, 20000, 50000)
VISIBILITY_COARSE_FIRST = 90
VISIBILITY_FINE_LAST = 50
VISIBILITY_KM_FIRST = 56
VISIBILITY_KM_30 = 80
VISIBILITY_70KM = 88  # the last 5 km step; 89 is over 70 km
AMOUNT_WORDS = (("FEW", 1, 2), ("SCT", 3, 4), ("BKN", 5, 7), ("OVC", 8, 8))
CLOUD_OVER_21KM = 89
HUNDREDS_TO_THOUSAND_STEP = 100  # above 10 000 ft bases are in 1000 ft steps
TREND_WORDS = frozenset({"TEMPO", "BECMG", "NOSIG"})
REMARK_WORDS = ("RMK", "REMARK")  # also as RMKS, RMK: or REMARKS

_WIND = re.compile(r"^(VRB|\d{3})(\d{2,3})(?:G(\d{2,3}))?KT$")
_VARIATION = re.compile(r"^(\d{3})V(\d{3})$")
_SHEAR = re.compile(r"^WS\d{3}/(\d{3})\d{2}KT$")
# NDV: an automatic station that cannot tell whether a direction differs.
_VISIBILITY = re.compile(r"^(\d{4})(?:NDV)?$")
# Three slashes at the end: an automatic station that cannot tell the kind of cloud.
_LAYER = re.compile(r"^(FEW|SCT|BKN|OVC)(\d{3}|///)(CB|TCU|///)?$")
_VERTICAL = re.compile(r"^VV(\d{3}|///)$")
_TEMPERATURE = re.compile(r"^(M?\d{2})/(M?\d{2}|//)?$")
_QNH = re.compile(r"^Q(\d{4})$")
# A wind or temperature in any form that can be read, right or not: only for its number.
# Slashes are an element that was not observed. Without a direction only two or three
# digits are a speed: 0905KT is 09005KT with a digit left out, not 905 kt.
_ANY_WIND = re.compile(
    r"^(?:(VRB|///|\d{3})(?:P?(\d{2,4})|///?)|P?(\d{2,3}))"
    r"(?:G(?:P?(\d{2,4})|//))?(KTS?|MPS)$"
)
_ANY_TEMPERATURE = re.compile(
    r"^(?:([M-]?\d{1,4})/([M-]?\d{1,4}|//)?|///([M-]?\d{1,2}))$"
)
# Every group the main part of a report can have, as it is written (FM 15 and the forms
# in use abroad). A typed group that is not one of these is named and refused.
_GROUP = re.compile(
    r"^(?:METAR|SPECI|COR|CC[A-Z]|AUTO|NIL|\d{6}Z|TEMPO|BECMG|NOSIG"
    # Wind: 09015KT, 09015G25KT, VRB02KT, and its variation 060V120.
    r"|(?:VRB|(?:[0-2]\d|3[0-6])\d)(?:\d\d|[1-9]\d\d)(?:G(?:\d\d|[1-9]\d\d))?(?:KT|MPS)"
    r"|\d{3}V\d{3}|WS|TKOF|LDG|ALL|WS\d{3}/\d{5}KT"
    # Visibility (1 1/2SM is joined to 11/2SM: nothing reads miles), and runways:
    # visual range, state.
    r"|CAVOK|(?:\d{4}|////)(?:NDV|[NS]?[EW]?)"
    r"|[PM]?\d{1,3}(?:/\d{1,2})?SM|////SM|\d{1,2}KM"
    r"|RWY|R(?:WY)?\d\d[LCR]{0,2}(?:/(?:[PM]?\d{4}(?:V[PM]?\d{4})?(?:FT)?/?[UDN]?|/{4,5}"
    r"|[\d/]{6}|CLRD(?:[\d/]{2})?))?|(?:R/)?SNOCLO"
    # Weather, also recent; the colour of a military aerodrome.
    r"|RE//|BLU|WHT|GRN|YLO|AMB|RED"
    r"|(?:[+-]|VC|RE)?(?=[A-Z])(?:MI|BC|PR|DR|BL|SH|TS|FZ)?"
    r"(?:DZ|RA|SN|SG|PL|IC|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PY|PO|SQ|FC|SS|DS)*"
    # Cloud.
    r"|(?:FEW|SCT|BKN|OVC)(?:\d{3}|///)(?:CB|TCU|///)?|///\d{3}(?:CB|TCU|///)?"
    r"|///(?:///)?(?:CB|TCU|///)?|VV(?:\d{3}|///)|NSC|NCD|SKC|CLR"
    # Temperature and dew point, pressure, sea; an element that was not observed.
    r"|M?\d\d/(?:M?\d\d|//)?|[QA](?:\d{4}|////)|QFE\d{3,4}(?:\.\d)?|W(?:M?\d\d|//)/[SH/][\d/]{1,3}"
    r"|//|/////)$"
)
_STATION = re.compile(r"^(?:[A-Z]{4}|K[A-Z\d]{3})$")
_BEFORE_STATION = re.compile(r"^(?:METAR|SPECI)?(?:COR|CC[A-Z])?$")
LONGEST_START = 8  # METARCCA, when every letter is typed apart
LONGEST_SPLIT = 5  # VRB 05 G 15 KT
VISIBILITY_STEP = 50  # the finest step a visibility is reported in
# Only for the words of the message, not for what is refused.
_LIKE_WIND = re.compile(r"^(?:VRB|K|G\d)|\d[GK]|KTS?$|MPS")
_LIKE_TEMPERATURE = re.compile(r"\d.*[/-]|[/-].*\d|^\d\d$")
_WIND_FORM = "Type it like 09015KT or 09015G25KT."
_TEMPERATURE_FORM = "Type it like 28/21, or 28/// without a dew point."
_ANOTHER_GROUP = "If it is another group, check how it is typed or type it after RMK."
_CHECK_GROUP = "Check how it is typed, or type it after RMK."
SHOWN_GROUP = 20


@dataclass(frozen=True)
class Layer:
    word: str
    allowed: tuple[int, ...]  # hundreds of feet the observation allows
    shown: int | None  # None: the base cannot be decoded, shown as ///
    cumulonimbus: bool
    optional: bool = False  # not of operational significance: accepted, not required


@dataclass(frozen=True)
class Expected:
    wind: str | None
    wind_direction: int | None
    wind_variable: bool
    wind_knots: int | None
    wind_tolerance: int
    gust: int | None
    visibility: tuple[int, ...] | None
    clear_sky: bool
    layers: tuple[Layer, ...]
    cloud_placeholder: str | None  # N > 0 but no layer keyed: cloud is not compared
    obscured: tuple[int, ...] | None
    temperature: frozenset[str] | None
    dew_point: frozenset[str] | None
    qnh: int | None


def _digits(value: str | None, width: int) -> int | None:
    text = (value or "").strip()
    return (
        int(text)
        if (text.isascii() and text.isdecimal()) and len(text) == width
        else None
    )


def _scale_value(metres: float) -> int:
    """A visibility rounded down onto the METAR scale."""
    if metres >= VISIBILITY_TEN_KM:
        return VISIBILITY_METAR_TOP
    if metres < VISIBILITY_FINE_LIMIT:
        return int(metres // 50 * 50)
    if metres < VISIBILITY_MEDIUM_LIMIT:
        return int(metres // 100 * 100)
    return int(metres // 1000 * 1000)


def visibility_range_m(code: int) -> tuple[float, float] | None:
    """Metres a visibility code VV stands for, as [low, high); None for unused codes."""
    if code >= VISIBILITY_COARSE_FIRST:
        index = code - VISIBILITY_COARSE_FIRST
        high = (
            _COARSE_VISIBILITY[index + 1]
            if index + 1 < len(_COARSE_VISIBILITY)
            else float("inf")
        )
        return float(_COARSE_VISIBILITY[index]), float(high)
    if code <= VISIBILITY_FINE_LAST:
        return code * 100.0, code * 100.0 + 100.0
    if code < VISIBILITY_KM_FIRST:
        return None
    if code < VISIBILITY_KM_30:
        low = (code - 50) * 1000.0
        return low, low + 1000.0
    # Code table 4377: 80 = 30 km, 81 to 88 = 35 to 70 km in 5 km steps (a reading
    # is coded down to its step, as derive.visibility_code_from_km does), 89 = over
    # 70 km. Readings are tenths of a kilometre, so 88 is 70.0 km alone.
    if code < VISIBILITY_70KM:
        low = 30_000.0 + (code - VISIBILITY_KM_30) * 5_000.0
        return low, low + 5_000.0
    if code == VISIBILITY_70KM:
        return 70_000.0, 70_100.0
    return 70_100.0, float("inf")


def visibility_values(code: int) -> tuple[int, ...] | None:
    """Every METAR visibility the code allows, lowest first."""
    span = visibility_range_m(code)
    if span is None:
        return None
    low, high = span
    values = {_scale_value(low)}
    step = (
        50
        if low < VISIBILITY_FINE_LIMIT
        else 100
        if low < VISIBILITY_MEDIUM_LIMIT
        else 1000
    )
    metres = low
    while metres < min(high, VISIBILITY_TEN_KM + 1):
        values.add(_scale_value(metres))
        metres += step
    return tuple(sorted(values))


def _height_metres(code: int) -> tuple[float, float] | None:
    """Metres a cloud height code stands for (Code table 1677); None for unused codes."""
    if code == 0:
        return 0.0, 30.0
    if 1 <= code <= 50:
        return code * 30.0, code * 30.0 + 30.0
    if 56 <= code <= 80:  # 300 m steps from 1800 m
        low = (code - 50) * 300.0
        return low, low + 300.0
    if 81 <= code <= 88:  # 10 500 m upward in 1500 m steps
        low = 10_500.0 + (code - 81) * 1500.0
        return low, low + 1500.0
    if code == CLOUD_OVER_21KM:
        return 21_000.0, float("inf")
    return None


def cloud_hundreds(code: int) -> tuple[tuple[int, ...], int] | None:
    """Hundreds of feet a METAR may give for a height code, and the natural choice."""
    span = _height_metres(code)
    if span is None:
        return None
    low, high = span
    lowest = floor(low * FEET_PER_METRE / 100 + SAFE_FLOAT_MARGIN)
    # Open-ended top class (over 21 000 m): the base is only bounded below.
    highest = (
        lowest
        if high == float("inf")
        else floor(high * FEET_PER_METRE / 100 - SAFE_FLOAT_MARGIN)
    )
    # The step whose 100 ft (30.48 m) lies inside the range: 600 m is 020, not 019.
    shown = -(-int(low * 100) // int(METRES_PER_HUNDRED_FEET * 100))
    if shown > highest:
        shown = highest

    def step(hundreds: int) -> int:
        # Above 10 000 ft a base is reported in 1000 ft steps, rounded down.
        if hundreds < HUNDREDS_TO_THOUSAND_STEP:
            return hundreds
        return hundreds // 10 * 10

    allowed = tuple(sorted({step(h) for h in range(lowest, highest + 1)}))
    return allowed, step(shown)


def _round_half_up(value: float) -> int:
    return floor(value + 0.5)


def _temperature_tokens(tenths: str | None) -> frozenset[str] | None:
    group = (tenths or "").strip()
    if not (group.isascii() and group.isdecimal()) or len(group) not in (3, 4):
        return None
    negative = len(group) == 4 and group[0] == "1"
    return _degree_tokens((-1 if negative else 1) * int(group[-3:]) / 10)


def _decoded_tokens(kelvin: float | None) -> frozenset[str] | None:
    """METAR tokens for a decoded temperature (the value after any 2 9UUU conversion)."""
    return None if kelvin is None else _degree_tokens(round(kelvin - 273.15, 1))


def _degree_tokens(degrees: float) -> frozenset[str]:
    rounded = _round_half_up(degrees)
    if rounded == 0:
        # Observed below zero but rounded to zero is identified as negative (4.6.2.2).
        return frozenset({"00", "M00"}) if degrees < 0 else frozenset({"00"})
    return frozenset({f"M{abs(rounded):02d}" if rounded < 0 else f"{rounded:02d}"})


def _wind(
    workbook: SynopWorkbook,
) -> tuple[str | None, int | None, bool, int | None, int, int | None]:
    direction = _digits(workbook.wind_dir, 2)
    raw = (workbook.wind_speed or "").strip()
    speed = (
        int(raw) if (raw.isascii() and raw.isdecimal()) and len(raw) in (2, 3) else None
    )
    if direction is None or speed is None:
        return None, None, False, None, 0, None
    metres = (workbook.wind_indicator or "").strip() in ("0", "1")
    knots = _round_half_up(speed * KNOTS_PER_MS) if metres else speed
    tolerance = 1 if metres else 0
    gust: int | None = None
    gust_raw = (workbook.wind_gust or "").strip()
    if (gust_raw.isascii() and gust_raw.isdecimal()) and len(gust_raw) in (2, 3):
        gust_knots = (
            _round_half_up(int(gust_raw) * KNOTS_PER_MS) if metres else int(gust_raw)
        )
        gust = gust_knots if gust_knots - knots >= GUST_EXCESS_KT else None
    if knots < CALM_BELOW_KT:
        return "00000KT", 0, False, 0, 0, None
    gust_text = f"G{gust:02d}" if gust else ""
    if direction == WIND_NO_DIRECTION:
        return f"VRB{knots:02d}{gust_text}KT", None, True, knots, tolerance, gust
    group = f"{direction * 10:03d}{knots:02d}{gust_text}KT"
    return group, direction * 10, False, knots, tolerance, gust


def _placeholder(total: int | None) -> str | None:
    """A cloud group with an unknown base, for N > 0 when no layer was keyed."""
    if total is None or total == 0:
        return None
    if total == OBSCURED:
        return "VV///"
    word = next((w for w, low, high in AMOUNT_WORDS if low <= total <= high), None)
    return None if word is None else f"{word}///"


def _layers(
    workbook: SynopWorkbook,
) -> tuple[bool, tuple[Layer, ...], tuple[int, ...] | None, str | None]:
    """(clear sky, layers, vertical visibility hundreds if obscured, placeholder).

    Layers of no operational significance (non-Cb above 1500 m) are kept as optional so
    an observer who types them is not warned. With N > 0 but no layer keyed (the paper
    row has only N) the cloud cannot be compared: the placeholder is the group to show.
    """
    total = _digits(workbook.total_cloud, 1)
    if total == 0:
        return True, (), None, None
    obscured: tuple[int, ...] | None = None
    layers: list[Layer] = []
    for n in (1, 2, 3, 4):
        amount = _digits(getattr(workbook, f"s3_layer{n}_amount"), 1)
        form = _digits(getattr(workbook, f"s3_layer{n}_form"), 1)
        code = _digits(getattr(workbook, f"s3_layer{n}_height"), 2)
        if amount is None:
            continue
        if amount == OBSCURED:
            hundreds = None if code is None else cloud_hundreds(code)
            obscured = hundreds[0] if hundreds else ()
            continue
        word = next((w for w, low, high in AMOUNT_WORDS if low <= amount <= high), None)
        if word is None or code is None:
            continue
        height = _height_metres(code)
        is_cb = form == CUMULONIMBUS
        if height is None:
            if is_cb:
                layers.append(Layer(word, (), None, True))
            continue
        allowed, shown = cloud_hundreds(code) or ((), 0)
        quiet = height[0] > OPERATIONAL_CLOUD_M and not is_cb
        layers.append(Layer(word, allowed, shown, is_cb, optional=quiet))
    if obscured is None and total == OBSCURED:
        obscured = ()  # also beside a layer: the vertical visibility can be lower
    placeholder = None if obscured is not None or layers else _placeholder(total)
    return False, tuple(layers), obscured, placeholder


def _no_significant_cloud(workbook: SynopWorkbook, want: Expected) -> bool:
    """Whether the entry says there is only cloud above 1500 m, no Cb or TCU.

    A blank or a slash can hide a low cloud or a cumulonimbus, so it is never read as
    their absence: the layers have to be complete, and the total cloud, the low cloud
    amount Nh, type CL and lowest height h have to be keyed and agree with them.
    """
    total = _digits(workbook.total_cloud, 1)
    low_amount = _digits(workbook.low_cloud_amount, 1)
    low_type = _digits(workbook.low_cloud_type, 1)
    if total is None or not 0 < total < OBSCURED or low_amount not in range(total + 1):
        return False
    keyed = 0
    for n in (1, 2, 3, 4):
        amount, form, height = (
            (getattr(workbook, f"s3_layer{n}_{part}") or "").strip()
            for part in ("amount", "form", "height")
        )
        if amount or form or height:
            keyed += 1
            genus = _digits(form, 1)
            if genus is None or (genus in LOW_GENERA and low_type == 0):
                return False
            if (_digits(amount, 1) or 0) > total:
                return False
    return (
        # A layer that cannot be decoded is not among ``want.layers``.
        0 < keyed == len(want.layers)
        and all(layer.optional for layer in want.layers)
        and low_type in LOW_TYPES_NOT_SIGNIFICANT
        and _digits(workbook.cloud_base, 1) in LOWEST_HEIGHTS_ABOVE_1500_M
    )


def expected(workbook: SynopWorkbook, decoded: SynopDecoded) -> Expected:
    wind, direction, variable, knots, tolerance, gust = _wind(workbook)
    code = _digits(workbook.visibility, 2)
    clear, layers, obscured, placeholder = _layers(workbook)
    qnh = None if decoded.qnh_pa is None else int(decoded.qnh_pa) // 100
    return Expected(
        wind=wind,
        wind_direction=direction,
        wind_variable=variable,
        wind_knots=knots,
        wind_tolerance=tolerance,
        gust=gust,
        visibility=None if code is None else visibility_values(code),
        clear_sky=clear,
        layers=layers,
        cloud_placeholder=placeholder,
        obscured=obscured,
        temperature=_temperature_tokens(workbook.air_temp),
        dew_point=_decoded_tokens(decoded.dew_point_k),
        qnh=qnh,
    )


def _layer_text(layer: Layer) -> str:
    base = "///" if layer.shown is None else f"{layer.shown:03d}"
    return f"{layer.word}{base}{'CB' if layer.cumulonimbus else ''}"


def _choice(tokens: frozenset[str] | None) -> str:
    if not tokens:
        return "//"
    # Observed below zero but rounded to zero is reported M00 (4.6.2.2).
    return "M00" if "M00" in tokens else min(tokens)


def text(
    workbook: SynopWorkbook,
    decoded: SynopDecoded,
    *,
    aerodrome: str | None = None,
    want: Expected | None = None,
    correction: bool = False,
) -> str | None:
    """The METAR the observation implies, for the observer to copy and edit.

    ``aerodrome`` is the station's ICAO indicator (default ``ICAO``); ``want`` is an
    already computed ``expected`` for the same workbook and decoded values;
    ``correction`` adds the ``COR`` modifier of a corrected report.
    """
    want = want or expected(workbook, decoded)
    day = (workbook.day or "").strip().rjust(2, "0")
    hour = (workbook.time_utc or "").strip().rjust(2, "0")
    if not (
        (day.isascii() and day.isdecimal())
        and (hour.isascii() and hour.isdecimal())
        and want.wind
    ):
        return None
    kind = f"METAR {COR_MODIFIER}" if correction else "METAR"
    parts = [f"{kind} {aerodrome or ICAO} {day}{hour}00Z", want.wind]
    parts.append(f"{want.visibility[0]:04d}" if want.visibility else "////")
    if want.obscured is not None:
        parts.append(f"VV{want.obscured[-1]:03d}" if want.obscured else "VV///")
    elif want.clear_sky:
        parts.append("NSC")
    elif want.cloud_placeholder:
        parts.append(want.cloud_placeholder)
    elif shown := [layer for layer in want.layers if not layer.optional]:
        parts += [_layer_text(layer) for layer in shown]
    elif _no_significant_cloud(workbook, want):
        parts.append("NSC")
    temperature = _choice(want.temperature)
    dew = _choice(want.dew_point)
    parts.append(f"{temperature}/{dew}")
    parts.append(f"Q{want.qnh:04d}=" if want.qnh is not None else "Q////=")
    return " ".join(parts)


def _warn(code: str, message: str) -> SynopValidationIssue:
    return SynopValidationIssue(
        field=FIELD, code=code, message=message, severity="warning"
    )


def _whole_degrees(token: str) -> int:
    return -int(token[1:]) if token.startswith(("M", "-")) else int(token)


def _is_group(token: str, tokens: list[str], at: int) -> bool:
    """Whether a token is a whole group; ``tokens`` up to ``at`` stand before it."""
    if _GROUP.match(token):
        return True
    if at > LONGEST_START or not _STATION.match(token):
        return False
    return bool(_BEFORE_STATION.match("".join(tokens[:at])))


def _is_number(token: str) -> bool:
    """A wind or temperature in another form, which can still be read for its number."""
    return bool(_ANY_WIND.match(token) or _ANY_TEMPERATURE.match(token))


def is_readable(groups: list[str], at: int) -> bool:
    """Whether the typed group ``at`` this place is one that a report can have."""
    return _is_group(groups[at], groups, at) or _is_number(groups[at])


def _can_be_visibility(token: str) -> bool:
    seen = _VISIBILITY.match(token)
    return seen is not None and (
        int(seen[1]) % VISIBILITY_STEP == 0 or int(seen[1]) == VISIBILITY_METAR_TOP
    )


def _joined(tokens: list[str]) -> list[str]:
    """The groups that were typed, without the blanks inside them.

    One rule: of all ways to join neighbours, the one that leaves the fewest tokens
    unread, then the fewest in another form, then the fewest joined. Neighbours are
    joined only into a group that can be read, and never two plain numbers: 28 21 is a
    temperature without its slash, not a visibility of 2821 m. Nor a visibility and a
    wind: 0800 5KT is not 08005KT.
    """
    # For each place, the cost of the best way to it and where its last group starts.
    best: list[tuple[tuple[int, int, int], int]] = [((0, 0, 0), 0)]
    for end in range(1, len(tokens) + 1):
        ways = []
        for start in range(max(0, end - LONGEST_SPLIT), end):
            word = "".join(tokens[start:end])
            blanks = end - start - 1
            group = _is_group(word, tokens, start)
            read = group or _is_number(word)
            if blanks and (
                not read
                or word.isdecimal()
                or (_can_be_visibility(tokens[start]) and _ANY_WIND.match(word))
            ):
                continue
            unread, other, joins = best[start][0]
            cost = (unread + (not read), other + (not group), joins + blanks)
            ways.append((cost, start))
        best.append(min(ways))
    groups: list[str] = []
    end = len(tokens)
    while end:
        start = best[end][1]
        groups.append("".join(tokens[start:end]))
        end = start
    return groups[::-1]


def main_groups(typed: str) -> list[str]:
    """The groups of a typed METAR before any trend or remark, blanks in them removed.

    The only place that splits a typed METAR: the check, both comparisons and the public
    decoder read the same groups.
    """
    tokens = main_body([t for t in re.split(r"[\s=]+", typed.upper()) if t])
    return main_body(_joined(tokens))


def _unreadable(token: str) -> tuple[str, str]:
    shown = token if len(token) <= SHOWN_GROUP else f"{token[:SHOWN_GROUP]}…"
    if _LIKE_WIND.search(token):
        element, form = "wind", _WIND_FORM
    elif _LIKE_TEMPERATURE.search(token):
        element, form = "temperature and dew point", _TEMPERATURE_FORM
    else:
        return "invalid_format", f"METAR group {shown} cannot be read. {_CHECK_GROUP}"
    return (
        "invalid_format",
        f"METAR group {shown} cannot be read as a {element}. {form} {_ANOTHER_GROUP}",
    )


def _group_problems(groups: list[str], at: int) -> list[tuple[str, str]]:
    """(code, sentence) for the typed group ``at`` this place if it cannot be saved."""
    token = groups[at]
    shear = _SHEAR.match(token)
    ends = shear or _VARIATION.match(token)
    standard = ends or _WIND.match(token) or _TEMPERATURE.match(token)
    named = "" if standard else f" ({token})"
    problems: list[str | None]
    if ends:
        form = _WIND_FORM
        label = "METAR wind shear" if shear else "METAR wind variation"
        problems = [
            value_limits.direction_problem(label, int(end)) for end in ends.groups()
        ]
    elif wind := _ANY_WIND.match(token):
        direction, directed, alone, gust, unit = wind.groups()
        indicator = "1" if unit == "MPS" else ""
        form = _WIND_FORM
        problems = [
            value_limits.wind_problem(f"METAR {label}{named}", int(typed), indicator)
            for label, typed in (("wind", directed or alone), ("gust", gust))
            if typed is not None
        ]
        if direction and direction.isdecimal():
            label = f"METAR wind direction{named}"
            problems.insert(0, value_limits.direction_problem(label, int(direction)))
    elif pair := _ANY_TEMPERATURE.match(token):
        air, dew, dew_alone = pair.groups()
        form = _TEMPERATURE_FORM
        problems = [
            value_limits.temperature_problem(
                f"METAR {label}{named}", _whole_degrees(typed)
            )
            for label, typed in (("temperature", air), ("dew point", dew or dew_alone))
            if typed not in (None, "//")
        ]
    else:
        return [] if _is_group(token, groups, at) else [_unreadable(token)]
    hint = "" if standard else f" {form}"
    return [("out_of_range", f"{problem}{hint}") for problem in problems if problem]


def impossible(workbook: SynopWorkbook) -> list[SynopValidationIssue]:
    """Errors for a typed group outside ``value_limits`` or that cannot be read.

    Apart from ``compare``, which needs an observation to compare with: a report without
    one is checked too. A wind or temperature that is not in the standard form is read
    for its number and named in the sentence; with a possible number it stays a warning.
    Any other group has to be one that a report can have: a number in a group that
    nobody can read would be saved without a check.
    """
    groups = main_groups(workbook.metar_text or "")
    found = [
        problem for at in range(len(groups)) for problem in _group_problems(groups, at)
    ]
    return [
        SynopValidationIssue(field=FIELD, code=code, message=message)
        for code, message in dict.fromkeys(found)
    ]


def _wind_issues(want: Expected, tokens: list[str]) -> list[SynopValidationIssue]:
    typed = next((m for t in tokens if (m := _WIND.match(t))), None)
    if want.wind is None:
        return []
    if typed is None:
        return [
            _warn(
                "metar_wind",
                f"The METAR has no wind group; the observation gives {want.wind}.",
            )
        ]
    direction, speed, gust = typed.group(1), int(typed.group(2)), typed.group(3)
    found: list[SynopValidationIssue] = []
    if (
        want.wind_knots is not None
        and abs(speed - want.wind_knots) > want.wind_tolerance
    ):
        found.append(
            _warn(
                "metar_wind",
                f"METAR wind speed {speed:02d} kt differs from the observation ({want.wind}).",
            )
        )
    if (
        want.wind_variable != (direction == "VRB")
        and not (direction == "VRB" and (want.wind_knots or 0) < 3)
    ) or (
        direction != "VRB"
        and want.wind_direction is not None
        and int(direction) != want.wind_direction
        and want.wind_knots
    ):
        found.append(
            _warn(
                "metar_wind",
                f"METAR wind direction {direction} differs from the observation ({want.wind}).",
            )
        )
    if (want.gust is None) != (gust is None) or (
        gust is not None
        and want.gust is not None
        and abs(int(gust) - want.gust) > want.wind_tolerance
    ):
        shown = f"G{want.gust:02d}" if want.gust else "no gust"
        found.append(
            _warn(
                "metar_gust",
                f"METAR gust {('G' + gust) if gust else 'none'} differs from the observation ({shown}; a gust is reported at 10 kt above the mean or more).",
            )
        )
    return found


def _visibility_issues(
    want: Expected, tokens: list[str], cavok: bool
) -> list[SynopValidationIssue]:
    if want.visibility is None:
        return []
    if cavok:
        unsupported = (
            want.visibility[0] < VISIBILITY_METAR_TOP
            or any(not layer.optional for layer in want.layers)
            or want.obscured is not None
        )
        return (
            [
                _warn(
                    "metar_cavok",
                    "CAVOK needs visibility of 10 km or more and no cloud of operational significance; the observation does not support that.",
                )
            ]
            if unsupported
            else []
        )
    typed = next((int(m[1]) for t in tokens if (m := _VISIBILITY.match(t))), None)
    if typed is None:
        return [
            _warn(
                "metar_visibility",
                f"The METAR has no visibility; the observation gives {want.visibility[0]:04d}.",
            )
        ]
    if typed not in want.visibility:
        shown = "/".join(f"{v:04d}" for v in want.visibility[:3])
        return [
            _warn(
                "metar_visibility",
                f"METAR visibility {typed:04d} differs from the observation ({shown}; visibility is rounded down).",
            )
        ]
    return []


def _cloud_issues(
    want: Expected, tokens: list[str], cavok: bool
) -> list[SynopValidationIssue]:
    layers = [m for t in tokens if (m := _LAYER.match(t))]
    vertical = next((m for t in tokens if (m := _VERTICAL.match(t))), None)
    found: list[SynopValidationIssue] = []
    if cavok:
        return found
    if want.obscured is not None:
        if vertical is None:
            found.append(
                _warn(
                    "metar_cloud_missing",
                    "The sky is obscured: the METAR needs the vertical visibility group (VVhhh).",
                )
            )
        elif want.obscured:
            height = vertical[1]
            if height == "///" or int(height) not in want.obscured:
                shown = f"VV{want.obscured[-1]:03d}"
                found.append(
                    _warn(
                        "metar_vertical_visibility",
                        f"METAR vertical visibility {vertical[0]} differs from the observation ({shown}).",
                    )
                )
        return found
    if want.clear_sky:
        if layers or vertical is not None:
            found.append(
                _warn(
                    "metar_cloud_extra",
                    "The observation has a clear sky (N=0) but the METAR reports cloud.",
                )
            )
        return found
    if not want.layers:
        # N > 0 with no layer keyed: nothing to compare with, and no claim of clear sky.
        return found
    remaining = list(layers)
    for layer in sorted(want.layers, key=lambda item: item.optional):
        match = next(
            (
                m
                for m in remaining
                if m.group(1) == layer.word
                and (
                    m.group(2) == "///"
                    or int(m.group(2)) in layer.allowed
                    or not layer.allowed
                )
                and ((m.group(3) == "CB") == layer.cumulonimbus)
            ),
            None,
        )
        if match is not None:
            remaining.remove(match)
        elif not layer.optional:
            found.append(
                _warn(
                    "metar_cloud_missing",
                    f"The observation has {_layer_text(layer)} but the METAR has no matching layer.",
                )
            )
    for extra in remaining:
        found.append(
            _warn(
                "metar_cloud_extra",
                f"METAR layer {extra.group(0)} is not in the observation.",
            )
        )
    return found


def _temperature_issues(
    want: Expected, tokens: list[str]
) -> list[SynopValidationIssue]:
    typed = next((m for t in tokens if (m := _TEMPERATURE.match(t))), None)
    if want.temperature is None and want.dew_point is None:
        return []
    dew = typed.group(2) if typed else None
    if typed is None:
        # ///21, as ``text`` writes a dew point without an air temperature.
        alone = (m.group(3) for t in tokens if (m := _ANY_TEMPERATURE.match(t)))
        dew = next(filter(None, alone), None)
    if typed is None and dew is None:
        return [
            _warn(
                "metar_temperature", "The METAR has no temperature and dew point group."
            )
        ]
    found: list[SynopValidationIssue] = []
    air = typed.group(1) if typed else None
    if want.temperature and air not in want.temperature:
        shown = "/".join(sorted(want.temperature))
        found.append(
            _warn(
                "metar_temperature",
                f"The METAR has no temperature; the observation gives {shown}."
                if air is None
                else f"METAR temperature {air} differs from the observation ({shown}; 0.5 rounds up).",
            )
        )
    if want.dew_point is not None and dew not in want.dew_point:
        shown = "/".join(sorted(want.dew_point))
        found.append(
            _warn(
                "metar_dew_point",
                f"The METAR has no dew point; the observation gives {shown}."
                if dew in (None, "//")
                else f"METAR dew point {dew} differs from the observation ({shown}).",
            )
        )
    return found


def _pressure_issues(want: Expected, tokens: list[str]) -> list[SynopValidationIssue]:
    typed = next((m for t in tokens if (m := _QNH.match(t))), None)
    if want.qnh is None:
        return []
    if typed is None:
        return [
            _warn(
                "metar_qnh",
                f"The METAR has no QNH; the observation gives Q{want.qnh:04d}.",
            )
        ]
    if int(typed.group(1)) != want.qnh:
        return [
            _warn(
                "metar_qnh",
                f"METAR QNH Q{typed.group(1)} differs from the observation (Q{want.qnh:04d}; QNH is rounded down to a whole hPa).",
            )
        ]
    return []


def main_body(tokens: list[str]) -> list[str]:
    """The tokens before any trend or remark, whose cloud groups are not the main body."""
    ends = (
        i
        for i, token in enumerate(tokens)
        if token in TREND_WORDS or token.startswith(REMARK_WORDS)
    )
    return tokens[: next(ends, len(tokens))]


def compare(
    workbook: SynopWorkbook, decoded: SynopDecoded, want: Expected | None = None
) -> list[SynopValidationIssue]:
    """Warnings for every element of the typed METAR that disagrees with the observation.

    ``want`` is an already computed ``expected`` for the same workbook and decoded values.
    """
    if not (workbook.metar_text or "").strip():
        return []
    tokens = main_groups(workbook.metar_text or "")
    want = want or expected(workbook, decoded)
    cavok = "CAVOK" in tokens
    return [
        *_wind_issues(want, tokens),
        *_visibility_issues(want, tokens, cavok),
        *_cloud_issues(want, tokens, cavok),
        *_temperature_issues(want, tokens),
        *_pressure_issues(want, tokens),
    ]
