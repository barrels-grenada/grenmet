"""Coding rules for METAR, SPECI and TAF text (pure functions; no I/O).

Sources: WMO-No. 306 Manual on Codes Vol. I.1 (FM 15 METAR, FM 16 SPECI,
FM 51 TAF), ICAO Annex 3 / WMO-No. 49 Vol. II Appendix 3 (METAR/SPECI) and
Appendix 5 (TAF). `error` marks a code violation the message cannot carry to
a receiving decoder; `warning` marks reporting practice. Drafts stay savable:
the composer shows these findings, it does not block saving. The TAF desk stops an
`error` before the check and the issue (#4980), so mark as `error` only what a source
says, and what no sound message of ``tests/fixtures/aviation_corpus`` does.

A single message cannot prove a SPECI was warranted. Without the previous
report SPECI only gets a plausibility warning; with it (``previous_message``)
the report is compared against the Annex 3 App. 3 2.3 criteria, and TAF change
groups are compared with the prevailing forecast against App. 5 1.3
(``aviation_changes``). Both are advisory.

Two products show these findings: the message composer (``aviation_reports``) and the
TAF desk (``aviationmet``), so the rules live in this platform module (ADR-0077, #4102).
"""

import re
from calendar import monthrange
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Literal

from pydantic import BaseModel

from . import aviation_changes as changes

Kind = Literal["METAR", "SPECI", "TAF"]

MIN_TAF_HOURS = 6
MAX_TAF_HOURS = 30
#: BECMG only. A TEMPO or PROB period has no longest length.
MAX_BECMG_HOURS = 4
#: More change groups than this are advised against, not refused.
MAX_CHANGE_GROUPS = 5
MAX_TREND_MINUTES = 120
MAX_CLOUD_LAYERS = 4
MAX_WEATHER_GROUPS = 3

# --- token grammar -----------------------------------------------------------

ICAO = re.compile(r"^[A-Z]{4}$")
TIME_Z = re.compile(r"^(\d{2})(\d{2})(\d{2})Z$")
#: ``P99``: 100 kt or more.
WIND = re.compile(r"^(\d{3}|VRB|///)(P?\d{2}|\d{3}|//)(?:G(P?\d{2}|\d{3}))?(KT|MPS)$")
WIND_VARIATION = re.compile(r"^(\d{3})V(\d{3})$")
VISIBILITY = re.compile(r"^(\d{4}|////)(N|NE|E|SE|S|SW|W|NW|NDV)?$")
RVR = re.compile(r"^R(\d{2})([LCR])?/([MP])?(\d{4})(?:V([MP])?(\d{4}))?([UDN])?$")
CLOUD = re.compile(r"^(FEW|SCT|BKN|OVC)(\d{3}|///)(CB|TCU|///)?$")
VERTICAL_VIS = re.compile(r"^VV(\d{3}|///)$")
SKY_STATES = ("NSC", "NCD", "SKC", "CLR", "//////")
TEMPERATURE = re.compile(r"^(M?\d{2})/(M?\d{2})?$")
QNH = re.compile(r"^(Q)(\d{4})$|^(A)(\d{4})$")
PRECIP = "DZ|RA|SN|SG|PL|GR|GS|UP"
WEATHER = re.compile(
    rf"^(?P<int>[-+]|VC)?(?P<desc>MI|BC|PR|DR|BL|SH|TS|FZ)?"
    rf"(?P<ph>(?:{PRECIP})+|BR|FG|FU|VA|DU|SA|HZ|PO|SQ|FC|SS|DS)?$"
)


def is_weather(token: str) -> bool:
    """A present weather group. Without a phenomenon only TS, VCTS and VCSH say
    anything (``_check_weather``): a bare SH or VC does not."""
    match = WEATHER.match(token)
    if match is None:
        return False
    return bool(match["ph"]) or match["desc"] == "TS" or token == "VCSH"


RECENT = re.compile(
    r"^RE(?:FZ(?:DZ|RA)|SH(?:RA|SN|GR|GS|PL|SG)|TS(?:RA|SN|GR|GS|PL|SG)?|"
    r"DZ|RA|SN|SG|PL|GR|GS|UP|BLSN|BLDU|BLSA|SS|DS|FC|VA)$"
)
WINDSHEAR = re.compile(r"^WS$|^RWY\d{2}[LCR]?$|^ALL$")
TREND_TIME = re.compile(r"^(FM|TL|AT)(\d{2})(\d{2})$")
TAF_PERIOD = re.compile(r"^(\d{2})(\d{2})/(\d{2})(\d{2})$")
#: A period with a space inside, such as ``2500/ 2502``. A reader that
#: works by machine then drops the change, or the whole TAF.
BROKEN_PERIOD = re.compile(r"(?<!\S)(\d{4})(?: / ?|/ )(\d{4})(?![^\s=])")
TAF_FM = re.compile(r"^FM(\d{2})(\d{2})(\d{2})$")
TAF_TEMP = re.compile(r"^(TX|TN)(M?\d{2})/(\d{2})(\d{2})Z$")
PROB = re.compile(r"^PROB(30|40)$")
TAF_STATUS = ("AMD", "COR", "CCA", "CCB")
CAVOK = "CAVOK"
SIGNIFICANT_PHENOMENA = ("TS", "FZ", "SQ", "FC", "GR", "GS", "DS", "SS")
CAVOK_VIS_M = 9999
CAVOK_CEILING_FT = 5000
VISIBILITY_FOG_M = 1000
VISIBILITY_HAZE_M = 5000
RVR_LIMIT_M = 1500
MIN_VIS_ABSOLUTE_M = 1500
MIN_VIS_RELATIVE_LIMIT_M = 5000

# Numeric limits from WMO-No. 306 FM 15/FM 51 and ICAO Annex 3 App. 3 / 5.
MAX_DIRECTION_DEG = 360
DIRECTION_STEP_DEG = 10
VARIATION_MIN_EXTENT_DEG = 60
VARIATION_MAX_EXTENT_DEG = 180
VIS_50M_STEP_BELOW_M = 800
VIS_100M_STEP_BELOW_M = 5000
VIS_NEAR_CAVOK_FLOOR_M = 9000
MAX_RUNWAY_NUMBER = 36
RVR_UPPER_LIMIT_M = 2000
RVR_LOWER_LIMIT_M = 50
RVR_25M_STEP_BELOW_M = 400
RVR_50M_STEP_UP_TO_M = 800
HUNDREDS_FREE_BELOW = 100
THIRD_LAYER_INDEX = 2
MAX_DAY = 31
MAX_HOUR = 23
MAX_END_HOUR = 24
MAX_MINUTE = 59
SPECI_VISIBILITY_M = 5000
SPECI_CEILING_FT = 1500
SPECI_WIND_KT = 25
TREND_MAX_HOUR = 24
TEMP_MIN_C = -80
TEMP_MAX_C = 60
QNH_MIN_HPA = 850
QNH_MAX_HPA = 1090
ALTIMETER_MIN = 2500
ALTIMETER_MAX = 3200
TAF_TEMPERATURE_GROUPS = 2


class AviationIssue(BaseModel):
    """One coded-message finding. `error` is a code violation; `warning` is practice."""

    severity: Literal["error", "warning"]
    code: str
    group: str | None = None
    message: str
    rule: str


def _rule(code: str) -> str:
    return {
        "metar": "WMO-No. 306 FM 15; ICAO Annex 3 App. 3",
        "taf": "WMO-No. 306 FM 51; ICAO Annex 3 App. 5",
    }[code]


@dataclass
class _Report:
    kind: Kind
    issues: list[AviationIssue] = field(default_factory=list)
    _seen: set[tuple[str, str, str, str | None]] = field(default_factory=set)

    def add(
        self,
        severity: Literal["error", "warning"],
        code: str,
        message: str,
        group: str | None = None,
    ) -> None:
        # The same fault in two groups reads the same; once is enough.
        key = (severity, code, message, group)
        if key in self._seen:
            return
        self._seen.add(key)
        self.issues.append(
            AviationIssue(
                severity=severity,
                code=code,
                group=group,
                message=message,
                rule=_rule("taf" if self.kind == "TAF" else "metar"),
            )
        )

    def error(self, code: str, message: str, group: str | None = None) -> None:
        self.add("error", code, message, group)

    def warn(self, code: str, message: str, group: str | None = None) -> None:
        self.add("warning", code, message, group)


def _speed(code: str) -> int:
    """``P99`` says more than 99, so it counts as 100."""
    return int(code[1:]) + 1 if code.startswith("P") else int(code)


# --- element checks (shared by METAR, SPECI, TAF and trend) -------------------


def _check_wind(
    r: _Report, token: str, match: re.Match[str]
) -> tuple[int | None, bool]:
    """Return (mean speed in the group's unit or None, is_variable)."""
    direction, speed, gust, unit = match.groups()
    kt = unit == "KT"
    vrb_limit, gust_step = (3, 10) if kt else (2, 5)
    if speed == "//" or direction == "///":
        return None, False
    mean = _speed(speed)
    if (
        r.kind == "TAF"
        and kt
        and any(re.fullmatch(r"\d{3}", v or "") for v in (speed, gust))
    ):
        r.error(
            "wind_over_99",
            "A wind or gust of 100 kt or more is written P99, for example "
            "120P99KT or 12080GP99KT.",
            token,
        )
    variable = direction == "VRB"
    if not variable:
        degrees = int(direction)
        if mean == 0 and degrees != 0:
            r.error(
                "wind_calm",
                "Calm wind is 00000 (dddff); direction must be 000 when speed is 00.",
                token,
            )
        elif mean > 0 and degrees == 0:
            r.error(
                "wind_north",
                "North is 360, not 000; 000 is only for calm wind (00000KT).",
                token,
            )
        elif degrees > MAX_DIRECTION_DEG or degrees % DIRECTION_STEP_DEG:
            r.error(
                "wind_direction",
                "Wind direction is rounded to the nearest 10 degrees, 010 to 360.",
                token,
            )
    elif mean >= vrb_limit:
        r.warn(
            "wind_vrb",
            f"VRB is for mean speed below {vrb_limit} {unit} (or direction that "
            "cannot be determined, such as thunderstorm).",
            token,
        )
    # P99 does not say how much more, so there is nothing to compare.
    if gust is not None and not gust.startswith("P") and int(gust) - mean < gust_step:
        r.error(
            "wind_gust",
            f"Gusts are reported only when they exceed the mean speed by "
            f"{gust_step} {unit} or more.",
            token,
        )
    return mean, variable


def _check_variation(
    r: _Report,
    token: str,
    match: re.Match[str],
    mean: int | None,
    variable: bool,
    unit: str,
) -> None:
    low, high = int(match.group(1)), int(match.group(2))
    if variable:
        r.error("variation_with_vrb", "Wind variation is not reported with VRB.", token)
        return
    if any(
        v % DIRECTION_STEP_DEG or not 0 < v <= MAX_DIRECTION_DEG for v in (low, high)
    ):
        r.error(
            "variation_direction",
            "Variation limits are 010 to 360 degrees in steps of 10.",
            token,
        )
        return
    extent = (high - low) % MAX_DIRECTION_DEG
    limit = 3 if unit == "KT" else 2
    if mean is not None and mean < limit:
        r.error(
            "variation_speed",
            f"Wind variation is reported only when mean speed is {limit} {unit} "
            "or more.",
            token,
        )
    if not VARIATION_MIN_EXTENT_DEG <= extent < VARIATION_MAX_EXTENT_DEG:
        r.error(
            "variation_extent",
            "Report the variation dndndnVdxdxdx (clockwise) only when it is 60 "
            "degrees or more and less than 180 degrees; at 180 or more use VRB.",
            token,
        )


def _visibility_step_ok(metres: int) -> bool:
    if metres < VIS_50M_STEP_BELOW_M:
        return metres % 50 == 0
    if metres < VIS_100M_STEP_BELOW_M:
        return metres % 100 == 0
    return metres == CAVOK_VIS_M or metres % 1000 == 0


def _check_visibility(r: _Report, token: str, match: re.Match[str]) -> int:
    if match.group(1) == "////":
        return -1
    metres = int(match.group(1))
    if not _visibility_step_ok(metres):
        r.error(
            "visibility_step",
            "Visibility steps: 50 m below 800 m, 100 m to 5 km, then 1 km; "
            "9999 means 10 km or more.",
            token,
        )
    if VIS_NEAR_CAVOK_FLOOR_M < metres < CAVOK_VIS_M:
        r.error("visibility_step", "Use 9999 for 10 km or more.", token)
    return metres


def _rvr_step(metres: int) -> int:
    if metres < RVR_25M_STEP_BELOW_M:
        return 25
    return 50 if metres <= RVR_50M_STEP_UP_TO_M else 100


def _check_rvr(r: _Report, token: str, match: re.Match[str]) -> int:
    runway, _, mod1, first, mod2, second, _trend = match.groups()
    if not 1 <= int(runway) <= MAX_RUNWAY_NUMBER:
        r.error("rvr_runway", "Runway designator is 01 to 36.", token)
    values = [(mod1, first)] + ([(mod2, second)] if second else [])
    for modifier, digits in values:
        metres = int(digits)
        if modifier == "P" and metres != RVR_UPPER_LIMIT_M:
            r.error("rvr_limit", "P is followed by the upper limit, P2000.", token)
        elif modifier == "M" and metres != RVR_LOWER_LIMIT_M:
            r.error("rvr_limit", "M is followed by the lower limit, M0050.", token)
        elif modifier is None:
            if not RVR_LOWER_LIMIT_M <= metres <= RVR_UPPER_LIMIT_M:
                r.error(
                    "rvr_range",
                    "RVR is reported from 50 m to 2000 m (M0050 / P2000 outside).",
                    token,
                )
            step = _rvr_step(metres)
            if metres % step:
                r.error(
                    "rvr_step",
                    "RVR steps: 25 m below 400 m, 50 m from 400 to 800 m, "
                    "100 m above 800 m.",
                    token,
                )
    return min(int(v) for _, v in values)


def _weather_fault(match: re.Match[str]) -> str | None:
    """Why the parts of a w'w' group do not go together; ``None`` when they do."""
    intensity, desc, ph = match.group("int"), match.group("desc"), match.group("ph")
    precip = re.findall(PRECIP, ph) if ph and re.fullmatch(f"(?:{PRECIP})+", ph) else []
    if desc in ("MI", "BC", "PR") and ph != "FG":
        return f"{desc} is used with FG only."
    if desc in ("DR", "BL") and ph not in ("DU", "SA", "SN", None):
        return f"{desc} is used with DU, SA or SN."
    if desc in ("DR", "BL", "MI", "BC", "PR") and ph is None:
        return f"{desc} needs a phenomenon after it."
    if desc == "SH" and not (
        (ph is None and intensity == "VC")
        or (
            precip
            and all(p in ("RA", "SN", "GR", "GS", "PL", "SG", "UP") for p in precip)
        )
    ):
        return "SH goes with RA, SN, GR, GS, PL or SG (not DZ), or VCSH."
    if (
        desc == "TS"
        and ph is not None
        and not (
            precip
            and all(p in ("RA", "SN", "GR", "GS", "PL", "SG", "UP") for p in precip)
        )
    ):
        return "TS is alone or with RA, SN, GR, GS, PL, SG."
    if desc == "FZ" and ph not in ("DZ", "RA", "FG", "UP"):
        return "FZ goes with DZ, RA or FG."
    if intensity == "VC" and (
        (desc != "BL" and (precip or ph in ("BR", "HZ", "FU", "DU", "SA", "SQ")))
        or (ph is None and desc not in ("TS", "SH"))
    ):
        return "VC goes with TS, SH, FG, FC, PO, VA, DS, SS, BLDU, BLSA or BLSN."
    if intensity == "VC" and desc in ("DR", "MI", "BC", "PR", "FZ"):
        return "VC is not combined with this descriptor."
    if intensity in ("+", "-") and (
        ph in ("BR", "FG", "FU", "VA", "DU", "SA", "HZ", "PO", "SQ")
        or (ph == "FC" and intensity == "-")
        or (ph is None and desc not in ("TS", "SH"))
    ):
        return "Intensity (+ or -) applies to precipitation, TS, SH, FC, DS and SS."
    return None


def is_allowed_weather(token: str) -> bool:
    """A present weather group that the coding rules allow.

    ``is_weather`` also reads MIRA or VCRA, so that the check can say what is wrong
    with it. What such a group means nobody can tell, so no score may use it."""
    match = WEATHER.match(token)
    return match is not None and is_weather(token) and _weather_fault(match) is None


def _check_weather(
    r: _Report, token: str, match: re.Match[str], visibility: int | None
) -> bool:
    """Check one w'w' group; return True if it names a reduction (BR/FG/...)."""
    intensity, desc, ph = match.group("int"), match.group("desc"), match.group("ph")
    if not desc and not ph:
        return False
    bad = _weather_fault(match)
    if bad:
        r.error("weather_combination", bad, token)
    if visibility is not None and not bad:
        fog_like = ph == "FG" and desc not in ("MI", "BC", "PR") and intensity != "VC"
        if fog_like and visibility >= VISIBILITY_FOG_M:
            r.error(
                "fog_visibility",
                "FG is reported only when visibility is below 1000 m "
                "(use BR from 1000 m to 5000 m, or MIFG/BCFG/PRFG).",
                token,
            )
        if ph == "BR" and not VISIBILITY_FOG_M <= visibility <= VISIBILITY_HAZE_M:
            r.error(
                "mist_visibility",
                "BR is reported when visibility is 1000 m to 5000 m.",
                token,
            )
        if (
            # Volcanic ash is reported at any visibility (Annex 3 App. 3, 4.4.2.3).
            ph in ("HZ", "FU", "DU", "SA")
            and not desc
            and intensity != "VC"
            and visibility > VISIBILITY_HAZE_M
        ):
            r.error(
                "reduction_visibility",
                f"{ph} is reported only when visibility is 5000 m or less.",
                token,
            )
    return ph in ("BR", "FG", "FU", "VA", "DU", "SA", "HZ")


def _hundreds_ok(code: str) -> bool:
    return (
        code == "///"
        or int(code) < HUNDREDS_FREE_BELOW
        or int(code) % DIRECTION_STEP_DEG == 0
    )


@dataclass
class _Layer:
    amount: str
    feet: int | None
    kind: str | None


def _check_cloud_layers(r: _Report, layers: list[_Layer], tokens: list[str]) -> None:
    ordinary = [(lay, t) for lay, t in zip(layers, tokens, strict=True) if not lay.kind]
    if len(layers) > MAX_CLOUD_LAYERS:
        r.error(
            "cloud_layers",
            "At most four cloud groups (three layers plus CB/TCU).",
            None,
        )
    elif len(ordinary) > MAX_CLOUD_LAYERS - 1:
        r.error(
            "cloud_layers",
            "At most three cloud layers, plus one CB or TCU layer.",
            None,
        )
    # Layer progression: lowest first (any amount), second > 2 oktas (SCT+),
    # third > 4 oktas (BKN+); CB/TCU may be reported in addition (App. 3 4.5.4).
    previous: int | None = None
    for index, (layer, token) in enumerate(ordinary):
        if index == 1 and layer.amount == "FEW":
            r.error(
                "cloud_progression",
                "A second layer must be SCT, BKN or OVC (more than 2 oktas).",
                token,
            )
        if index == THIRD_LAYER_INDEX and layer.amount in ("FEW", "SCT"):
            r.error(
                "cloud_progression",
                "A third layer must be BKN or OVC (more than 4 oktas).",
                token,
            )
        if layer.feet is not None:
            if previous is not None and layer.feet <= previous:
                r.error(
                    "cloud_order",
                    "Report cloud layers from the lowest base upward.",
                    token,
                )
            previous = layer.feet


def _feet(code: str) -> int | None:
    return None if code == "///" else int(code) * 100


# --- section scanner shared by METAR body, trend and TAF groups ---------------

ORDER = {
    "wind": 0,
    "variation": 1,
    "visibility": 2,
    "minvis": 3,
    "rvr": 4,
    "weather": 5,
    "cloud": 6,
    "temperature": 7,
    "qnh": 8,
    "recent": 9,
    "shear": 10,
}
STAGE_NAMES = {v: k for k, v in ORDER.items()}


@dataclass
class _Section:
    wind: tuple[int | None, bool, str] | None = None
    visibility: int | None = None
    weather: list[str] = field(default_factory=list)
    reduction: bool = False
    layers: list[_Layer] = field(default_factory=list)
    layer_tokens: list[str] = field(default_factory=list)
    cavok: bool = False
    sky_state: str | None = None
    vertical_vis: bool = False
    has_cb: bool = False
    seen_nsw: bool = False
    stage: int = -1
    rvr_min: int | None = None
    visibility_missing: bool = False
    seen: set[str] = field(default_factory=set)
    wind_detail: changes.Wind | None = None
    vv_feet: int | None = None

    @property
    def has_cloud_info(self) -> bool:
        return bool(self.layers or self.sky_state or self.vertical_vis or self.cavok)

    @property
    def has_visibility(self) -> bool:
        return self.visibility is not None or self.cavok or self.visibility_missing


def _enter(r: _Report, section: _Section, name: str, token: str) -> None:
    rank = ORDER[name]
    if rank < section.stage:
        r.error(
            "group_order",
            f"{token} is out of order: {name} groups come before "
            f"{STAGE_NAMES[section.stage]} groups.",
            token,
        )
    section.stage = max(section.stage, rank)


def _scan_element(
    r: _Report, section: _Section, token: str, *, allow_nsw: bool = False
) -> bool:
    """Consume one forecast/observation element token; False if unrecognised."""
    if (m := WIND.match(token)) and token != "NOSIG":
        if section.wind is not None:
            r.error("duplicate_group", "More than one wind group.", token)
        _enter(r, section, "wind", token)
        mean, variable = _check_wind(r, token, m)
        section.wind = (mean, variable, m.group(4))
        section.wind_detail = _wind_detail(m)
        return True
    if token == CAVOK:
        _enter(r, section, "cloud", token)
        if section.cavok or section.visibility is not None or section.layers:
            r.error(
                "cavok_conflict", "CAVOK replaces visibility, weather and cloud.", token
            )
        section.cavok = True
        return True
    if (
        (m := VISIBILITY.match(token))
        and section.visibility is None
        and not section.visibility_missing
        and ORDER["visibility"] >= section.stage
    ):
        _enter(r, section, "visibility", token)
        metres = _check_visibility(r, token, m)
        section.visibility = metres if metres >= 0 else None
        section.visibility_missing = metres < 0
        if section.cavok:
            r.error("cavok_conflict", "Visibility is not reported with CAVOK.", token)
        return True
    if token == "NSW" and allow_nsw:
        _enter(r, section, "weather", token)
        section.seen_nsw = True
        return True
    if token in SKY_STATES:
        _enter(r, section, "cloud", token)
        section.sky_state = token
        if token == "CLR":
            r.warn("sky_clr", "CLR is for automatic stations; use NSC or SKC.", token)
        if section.layers or section.cavok:
            r.error(
                "cloud_conflict",
                f"{token} cannot be combined with other cloud groups.",
                token,
            )
        return True
    if VERTICAL_VIS.match(token):
        _enter(r, section, "cloud", token)
        section.vertical_vis = True
        section.vv_feet = _feet(token[2:])
        if section.layers or section.cavok or section.sky_state:
            r.error("cloud_conflict", "VV is reported instead of cloud layers.", token)
        return True
    if m := CLOUD.match(token):
        _enter(r, section, "cloud", token)
        amount, height, kind = m.groups()
        if not _hundreds_ok(height):
            # The steps above 10 000 ft are a rule for reports; for a TAF no text that
            # we could read gives them.
            r.add(
                "warning" if r.kind == "TAF" else "error",
                "cloud_height_step",
                "Cloud heights are in steps of 100 ft up to 10 000 ft and "
                "1000 ft above.",
                token,
            )
        if section.cavok or section.sky_state or section.vertical_vis:
            r.error("cloud_conflict", "Cloud layers conflict with CAVOK/NSC/VV.", token)
        layer_kind = kind if kind in ("CB", "TCU") else None
        section.has_cb = section.has_cb or layer_kind is not None
        section.layers.append(_Layer(amount, _feet(height), layer_kind))
        section.layer_tokens.append(token)
        return True
    if (m := WEATHER.match(token)) and token:
        if not (m.group("desc") or m.group("ph")):
            return False
        _enter(r, section, "weather", token)
        if token in section.weather:
            r.error("weather_repeat", f"{token} is written twice.", token)
        section.weather.append(token)
        if r.kind == "TAF" and "UP" in (m["ph"] or ""):
            r.error(
                "weather_unknown",
                "UP is for automatic stations that cannot tell the precipitation; a "
                "forecast names it.",
                token,
            )
        if len(section.weather) > MAX_WEATHER_GROUPS:
            r.warn("weather_groups", "At most three present-weather groups.", token)
        section.reduction = (
            _check_weather(r, token, m, section.visibility) or section.reduction
        )
        if section.cavok:
            r.error("cavok_conflict", "Weather is not reported with CAVOK.", token)
        return True
    return False


def _wind_detail(match: re.Match[str]) -> changes.Wind | None:
    direction, speed, gust, unit = match.groups()
    if speed == "//":
        return None
    degrees = int(direction) if direction.isdigit() else None
    return changes.Wind(
        degrees,
        changes.to_knots(_speed(speed), unit),
        None if gust is None else changes.to_knots(_speed(gust), unit),
    )


def _ceiling_ft(section: _Section) -> int | None:
    """Lowest BKN/OVC base, or the vertical visibility when the sky is obscured."""
    heights = [
        layer.feet
        for layer in section.layers
        if layer.amount in ("BKN", "OVC") and layer.feet is not None
    ]
    if section.vv_feet is not None:
        heights.append(section.vv_feet)
    return min(heights, default=None)


def _change_state(
    section: _Section, before: changes.ChangeState
) -> changes.ChangeState:
    """The state a section states, applied on top of `before` (CAVOK clears all)."""
    if section.cavok:
        return changes.merge(
            before,
            wind=section.wind_detail,
            visibility_m=changes.CAVOK_VISIBILITY_M,
            weather=frozenset(),
            cloud=changes.Cloud(None),
        )
    return changes.merge(
        before,
        wind=section.wind_detail,
        visibility_m=section.visibility,
        weather=(
            changes.weather_categories(section.weather)
            if section.weather or section.seen_nsw
            else None
        ),
        cloud=changes.Cloud(_ceiling_ft(section), section.has_cb)
        if section.has_cloud_info
        else None,
    )


# A report or complete forecast with no weather group states no weather.
NO_WEATHER = changes.ChangeState(weather=frozenset())


def report_state(text: str) -> tuple[changes.ChangeState, int | None]:
    """Parse a previous METAR/SPECI into its change state and air temperature."""
    scratch = _Report("METAR")
    section = _Section()
    temperature: int | None = None
    tokens = _split(text.strip().upper())
    if "RMK" in tokens:
        tokens = tokens[: tokens.index("RMK")]
    for token in tokens:
        if token in ("NOSIG", "BECMG", "TEMPO"):
            break
        if m := TEMPERATURE.match(token):
            temperature = _signed(m.group(1))
        elif not (
            WIND_VARIATION.match(token)
            or RVR.match(token)
            or QNH.match(token)
            or RECENT.match(token)
            or token == "WS"
            or WINDSHEAR.match(token)
        ):
            _scan_element(scratch, section, token)
    return _change_state(section, NO_WEATHER), temperature


def _speci_against_previous(
    r: _Report,
    section: _Section,
    tokens: list[str],
    previous_message: str,
) -> None:
    """Annex 3 App. 3 2.3: warn when nothing differs enough from the previous report."""
    before, before_temperature = report_state(previous_message)
    if before.wind is None and before.visibility_m is None and before.cloud is None:
        r.warn(
            "speci_previous_unreadable",
            "The previous METAR/SPECI could not be read, so the SPECI criteria "
            "cannot be compared.",
        )
        return
    temperature = next(
        (_signed(m.group(1)) for t in tokens if (m := TEMPERATURE.match(t))), None
    )
    found = changes.speci_criteria(
        before, _change_state(section, NO_WEATHER), before_temperature, temperature
    )
    if not found:
        r.warn(
            "speci_no_change",
            "No SPECI criterion of Annex 3 App. 3 2.3 (wind, visibility, weather, "
            "cloud base, temperature) is met against the previous report. A SPECI "
            "may still be issued for local criteria agreed with the users.",
        )


def _cavok_expected(section: _Section) -> bool:
    return (
        not section.cavok
        and section.sky_state != "NCD"
        and section.visibility == CAVOK_VIS_M
        and not section.weather
        and not section.vertical_vis
        and not section.has_cb
        and all(
            layer.feet is None or layer.feet >= CAVOK_CEILING_FT
            for layer in section.layers
        )
        and section.has_cloud_info
    )


def _finish_section(r: _Report, section: _Section, *, label: str) -> None:
    if section.layers:
        _check_cloud_layers(r, section.layers, section.layer_tokens)
    if _cavok_expected(section):
        r.warn(
            "cavok_expected",
            f"{label}: visibility 10 km or more, no weather, no CB/TCU and no "
            "cloud below 5000 ft: report CAVOK.",
        )


# --- time helpers --------------------------------------------------------------


def _valid_time(day: str, hour: str, minute: str | None = None) -> bool:
    return (
        1 <= int(day) <= MAX_DAY
        and int(hour) <= MAX_HOUR
        and (minute is None or int(minute) <= MAX_MINUTE)
    )


def _clock(token: str) -> tuple[str, str, str] | None:
    m = TIME_Z.match(token)
    if not m:
        return None
    hh, mm, ss = m.groups()
    return hh, mm, ss


# --- header ---------------------------------------------------------------------


def _split(text: str) -> list[str]:
    cleaned = text.strip()
    if cleaned.endswith("="):
        cleaned = cleaned[:-1]
    return cleaned.split()


def _join_periods(r: _Report, text: str) -> str:
    """Name each period with a space inside once, and read on as if it had none."""
    for match in BROKEN_PERIOD.finditer(text):
        r.error(
            "period_space",
            f"There is a space inside this period: write {match[1]}/{match[2]}. A "
            "computer that reads the TAF drops the change.",
            match[0],
        )
    return BROKEN_PERIOD.sub(r"\1/\2", text)


def _check_terminator(r: _Report, text: str) -> None:
    if not text.strip().endswith("="):
        r.warn(
            "no_terminator",
            "End the message with = (end-of-message symbol) before transmission.",
        )
    if text.count("=") > 1:
        r.error("terminator", "A single message ends with one =.")


def _header(
    r: _Report,
    tokens: list[str],
    kind: Kind,
    station: str,
    observed_at: datetime | None,
) -> tuple[int, tuple[str, str, str] | None]:
    """Consume METAR/SPECI header groups; return (next index, (YY, GG, gg))."""
    i = 0
    if tokens and tokens[0] in ("METAR", "SPECI"):
        if tokens[0] != kind:
            r.error(
                "type_mismatch",
                f"The message says {tokens[0]} but the draft is a {kind}.",
                tokens[0],
            )
        i = 1
    else:
        r.error("missing_type", f"Start the message with {kind}.")
    if i < len(tokens) and tokens[i] in ("COR", "CCA", "CCB"):
        i += 1
    if i >= len(tokens) or not ICAO.match(tokens[i]):
        r.error("missing_location", "The ICAO location indicator (CCCC) follows.")
        return i, None
    if tokens[i] != station:
        r.error(
            "station_mismatch",
            f"Message location {tokens[i]} differs from the draft station {station}.",
            tokens[i],
        )
    i += 1
    clock = _clock(tokens[i]) if i < len(tokens) else None
    if clock is None or not _valid_time(*clock):
        r.error(
            "observation_time",
            "Observation time is YYGGggZ (day 01-31, hour 00-23, minute 00-59).",
            tokens[i] if i < len(tokens) else None,
        )
        return i + 1, None
    if observed_at is not None and (
        observed_at.day,
        observed_at.hour,
        observed_at.minute,
    ) != tuple(int(v) for v in clock):
        r.error(
            "time_mismatch",
            "YYGGggZ differs from the observation time entered for this draft.",
            tokens[i],
        )
    if kind == "METAR" and int(clock[2]) not in (0, 30):
        r.warn(
            "metar_minutes",
            "Routine METAR are made at H+00 and H+30; use SPECI for other times.",
            tokens[i],
        )
    return i + 1, clock


def _speci_plausible(section: _Section) -> bool:
    visibility = section.visibility
    ceiling = min(
        (
            layer.feet
            for layer in section.layers
            if layer.amount in ("BKN", "OVC") and layer.feet is not None
        ),
        default=None,
    )
    wind = section.wind
    return bool(
        (visibility is not None and visibility < SPECI_VISIBILITY_M)
        or (ceiling is not None and ceiling <= SPECI_CEILING_FT)
        or section.vertical_vis
        or section.has_cb
        or any(
            any(p in w for p in SIGNIFICANT_PHENOMENA) or w.startswith("+")
            for w in section.weather
        )
        or (wind is not None and wind[0] is not None and wind[0] >= SPECI_WIND_KT)
    )


def _trend(r: _Report, tokens: list[str], obs: tuple[str, str, str] | None) -> None:
    """Trend forecast: NOSIG, or BECMG/TEMPO [FM TL AT] elements."""
    i = 0
    seen_nosig = seen_change = False
    while i < len(tokens):
        token = tokens[i]
        if token == "NOSIG":
            seen_nosig = True
            i += 1
            continue
        if token not in ("BECMG", "TEMPO"):
            r.error("trend_group", f"{token} is not a trend element.", token)
            i += 1
            continue
        seen_change = True
        i += 1
        times: list[str] = []
        while i < len(tokens) and TREND_TIME.match(tokens[i]):
            times.append(tokens[i])
            i += 1
        if not times:
            r.warn(
                "trend_time",
                f"{token} without FM/TL/AT covers the whole two-hour trend period.",
                token,
            )
        _check_trend_times(r, times, obs)
        section = _Section()
        while i < len(tokens) and tokens[i] not in ("BECMG", "TEMPO", "NOSIG"):
            if not _scan_element(r, section, tokens[i], allow_nsw=True):
                r.error(
                    "trend_group",
                    f"{tokens[i]} is not valid in a trend forecast "
                    "(wind, visibility, weather, cloud, CAVOK only).",
                    tokens[i],
                )
            i += 1
        if not (
            section.wind
            or section.has_visibility
            or section.weather
            or section.seen_nsw
            or section.has_cloud_info
        ):
            r.error("trend_empty", f"{token} states no change element.", token)
        _finish_section(r, section, label=token)
    if seen_nosig and seen_change:
        r.error("trend_nosig", "NOSIG cannot be combined with BECMG or TEMPO.", "NOSIG")


def _check_trend_times(
    r: _Report, times: list[str], obs: tuple[str, str, str] | None
) -> None:
    prefixes = [t[:2] for t in times]
    if len(set(prefixes)) != len(prefixes) or prefixes != sorted(
        prefixes, key=["FM", "TL", "AT"].index
    ):
        r.error(
            "trend_time",
            "Use FM, then TL, or AT, once each (e.g. BECMG FM1030 TL1130).",
            " ".join(times),
        )
    for token in times:
        m = TREND_TIME.match(token)
        if m and (int(m.group(2)) > TREND_MAX_HOUR or int(m.group(3)) > MAX_MINUTE):
            r.error("trend_time", "Trend times are hhmm UTC.", token)
        elif m and obs and obs[2].isdigit():
            start = int(obs[1]) * 60 + int(obs[2])
            at = int(m.group(2)) * 60 + int(m.group(3))
            if (at - start) % 1440 > MAX_TREND_MINUTES:
                r.error(
                    "trend_period",
                    "A trend covers the two hours after the observation time.",
                    token,
                )


def _validate_metar(
    r: _Report,
    text: str,
    station: str,
    observed_at: datetime | None,
    previous_message: str | None = None,
) -> None:
    tokens = _split(text)
    if "RMK" in tokens:
        tokens = tokens[: tokens.index("RMK")]
    index, clock = _header(r, tokens, r.kind, station, observed_at)
    if index < len(tokens) and tokens[index] == "NIL":
        if index + 1 < len(tokens):
            r.error("nil_content", "NIL ends the message: no groups follow.", "NIL")
        return
    if index < len(tokens) and tokens[index] == "AUTO":
        index += 1
    section = _Section()
    trend_start = len(tokens)
    for position in range(index, len(tokens)):
        token = tokens[position]
        if token in ("NOSIG", "BECMG", "TEMPO"):
            trend_start = position
            break
        if m := WIND_VARIATION.match(token):
            _enter(r, section, "variation", token)
            if section.wind is None:
                r.error(
                    "variation_order", "Wind variation follows the wind group.", token
                )
            else:
                _check_variation(
                    r, token, m, section.wind[0], section.wind[1], section.wind[2]
                )
            continue
        if (
            (m := VISIBILITY.match(token))
            and section.visibility is not None
            and ORDER["minvis"] >= section.stage
        ):
            _enter(r, section, "minvis", token)
            _check_min_visibility(r, token, m, section.visibility)
            continue
        if m := RVR.match(token):
            _enter(r, section, "rvr", token)
            low = _check_rvr(r, token, m)
            section.rvr_min = (
                low if section.rvr_min is None else min(section.rvr_min, low)
            )
            continue
        if m := TEMPERATURE.match(token):
            _enter(r, section, "temperature", token)
            _check_temperature(r, token, m)
            section.stage = max(section.stage, ORDER["temperature"])
            section.seen.add("temperature")
            continue
        if m := QNH.match(token):
            _enter(r, section, "qnh", token)
            _check_qnh(r, token, m)
            section.seen.add("qnh")
            continue
        if RECENT.match(token):
            _enter(r, section, "recent", token)
            continue
        if token == "WS" or WINDSHEAR.match(token):
            _enter(r, section, "shear", token)
            continue
        if not _scan_element(r, section, token):
            r.error(
                "unknown_group",
                f"{token} is not a recognised METAR/SPECI group.",
                token,
            )
    _require_groups(r, section)
    _finish_section(r, section, label="Report")
    _cross_checks(r, section)
    if r.kind == "SPECI" and previous_message and previous_message.strip():
        _speci_against_previous(r, section, tokens, previous_message)
    elif r.kind == "SPECI" and not _speci_plausible(section):
        r.warn(
            "speci_criteria",
            "No SPECI criterion is visible in this report (visibility, ceiling, "
            "thunderstorm, freezing/heavy precipitation, wind change). Check "
            "Annex 3 App. 3 2.3 against the previous report.",
        )
    _trend(r, tokens[trend_start:], clock)


def _require_groups(r: _Report, section: _Section) -> None:
    seen = section.seen
    if section.wind is None:
        r.error("missing_wind", "Surface wind group (dddffKT) is missing.")
    if not section.has_visibility:
        r.error("missing_visibility", "Visibility (VVVV) or CAVOK is missing.")
    if not section.has_cloud_info:
        r.error(
            "missing_cloud",
            "Cloud (FEW/SCT/BKN/OVC, VV, NSC/NCD) or CAVOK is missing.",
        )
    if "temperature" not in seen:
        r.error(
            "missing_temperature", "Air/dew-point temperature (T'T'/T'dT'd) is missing."
        )
    if "qnh" not in seen:
        r.error("missing_qnh", "Pressure group (QPHPHPHPH) is missing.")


def _thunder(section: _Section) -> bool:
    return any("TS" in w and not w.startswith("VC") for w in section.weather)


def _cross_checks(r: _Report, section: _Section) -> None:
    if _thunder(section) and not section.has_cb and not section.cavok:
        r.warn(
            "ts_without_cb",
            "Thunderstorm reported without CB/TCU cloud in the cloud groups.",
        )
    if (
        section.visibility is not None
        and section.visibility < RVR_LIMIT_M
        and section.rvr_min is None
    ):
        r.warn(
            "rvr_missing",
            "Visibility below 1500 m: report RVR for runways with a measuring "
            "system (R..RVR groups).",
        )


def _check_min_visibility(
    r: _Report, token: str, match: re.Match[str], prevailing: int
) -> None:
    if not match.group(1).isdigit():
        r.error(
            "minvis_missing",
            "Leave out a minimum visibility that was not measured.",
            token,
        )
        return
    metres = int(match.group(1))
    if match.group(2) in (None, "NDV"):
        r.error(
            "minvis_direction",
            "Minimum visibility is followed by its compass direction (e.g. 1200SW).",
            token,
        )
    if not _visibility_step_ok(metres):
        r.error(
            "visibility_step",
            "Visibility steps: 50 m below 800 m, 100 m to 5 km, then 1 km.",
            token,
        )
    if metres >= prevailing:
        r.error(
            "minvis_value",
            "Minimum visibility is lower than the prevailing visibility.",
            token,
        )
    elif not (
        metres < MIN_VIS_ABSOLUTE_M
        or (metres < prevailing / 2 and metres < MIN_VIS_RELATIVE_LIMIT_M)
    ):
        r.warn(
            "minvis_criteria",
            "Report minimum visibility when it is below 1500 m, or below 50 % of "
            "the prevailing visibility and below 5000 m.",
            token,
        )


def _signed(value: str) -> int:
    return -int(value[1:]) if value.startswith("M") else int(value)


def _check_temperature(r: _Report, token: str, match: re.Match[str]) -> None:
    air, dew = match.groups()
    if dew is None:
        r.warn(
            "dewpoint_missing",
            "Dew point missing: use T'T'/ with nothing after /.",
            token,
        )
        return
    if _signed(dew) > _signed(air):
        r.error(
            "dewpoint_above_air",
            "Dew point cannot be above the air temperature.",
            token,
        )
    for part in (air, dew):
        if not TEMP_MIN_C <= _signed(part) <= TEMP_MAX_C:
            r.warn("temperature_range", "Temperature is outside -80 to 60 C.", token)


def _check_qnh(r: _Report, token: str, match: re.Match[str]) -> None:
    if match.group(1):
        if not QNH_MIN_HPA <= int(match.group(2)) <= QNH_MAX_HPA:
            r.warn("qnh_range", "QNH is outside 850 to 1090 hPa.", token)
    elif not ALTIMETER_MIN <= int(match.group(4)) <= ALTIMETER_MAX:
        r.warn("qnh_range", "Altimeter setting is outside 25.00 to 32.00 inHg.", token)


# --- TAF -------------------------------------------------------------------------


class _Calendar:
    """Hours counted from the validity start; None when month roll-over is ambiguous."""

    def __init__(self, start_day: int, month_days: int | None) -> None:
        self.start_day = start_day
        self.month_days = month_days

    def hours(self, day: int, hour: int) -> int | None:
        delta = day - self.start_day
        if delta < 0:
            if self.month_days is None:
                return None
            delta += self.month_days
        return delta * 24 + hour

    def days_from_start(self, day: int) -> int:
        """Days from the validity start to the nearest day of this number, before or
        after it: a TAF is issued close to its start, often the evening before."""
        month = self.month_days or MAX_DAY
        delta = day - self.start_day
        if delta > month // 2:
            return delta - month
        return delta + month if delta < -(month // 2) else delta


def _month_days(*moments: datetime | None) -> int | None:
    for moment in moments:
        if moment is not None:
            return monthrange(moment.year, moment.month)[1]
    return None


def _taf_header(
    r: _Report,
    tokens: list[str],
    station: str,
    issued_at: datetime | None,
    valid_from: datetime | None,
    valid_to: datetime | None,
) -> tuple[int, _Calendar | None, tuple[int, int] | None]:
    i = 0
    if tokens and tokens[0] == "TAF":
        i = 1
    else:
        r.error("missing_type", "Start the message with TAF.")
    if i < len(tokens) and tokens[i] in TAF_STATUS:
        i += 1
    if i >= len(tokens) or not ICAO.match(tokens[i]):
        r.error("missing_location", "The ICAO location indicator (CCCC) follows.")
        return i, None, None
    if tokens[i] != station:
        r.error(
            "station_mismatch",
            f"Message location {tokens[i]} differs from the draft station {station}.",
            tokens[i],
        )
    i += 1
    if i < len(tokens) and tokens[i] in TAF_STATUS:
        r.error(
            "status_place",
            f"{tokens[i]} goes before the location: TAF {tokens[i]} {station}.",
            tokens[i],
        )
        i += 1
    if i < len(tokens) and re.fullmatch(r"\d{6}", tokens[i]):
        r.error(
            "issue_time", f"The issue time needs the letter Z: {tokens[i]}Z.", tokens[i]
        )
        tokens[i] += "Z"
    clock = _clock(tokens[i]) if i < len(tokens) else None
    if clock is None or not _valid_time(*clock):
        r.error(
            "issue_time",
            "Issue time is YYGGggZ (day 01-31, hour 00-23, minute 00-59).",
            tokens[i] if i < len(tokens) else None,
        )
        return i + 1, None, None
    issue_token = tokens[i]
    if issued_at is not None and (
        issued_at.day,
        issued_at.hour,
        issued_at.minute,
    ) != tuple(int(v) for v in clock):
        r.error(
            "time_mismatch",
            "YYGGggZ differs from the issue time entered for this draft.",
            issue_token,
        )
    i += 1
    if i < len(tokens) and tokens[i] == "NIL":
        return len(tokens), None, None
    period = TAF_PERIOD.match(tokens[i]) if i < len(tokens) else None
    if not period:
        r.error(
            "validity",
            "Validity period is YYG1G1/YYG2G2, for example 1812/1912.",
            tokens[i] if i < len(tokens) else None,
        )
        return i, None, None
    d1, h1, d2, h2 = (int(v) for v in period.groups())
    token = tokens[i]
    if not (
        1 <= d1 <= MAX_DAY
        and 1 <= d2 <= MAX_DAY
        and h1 <= MAX_END_HOUR
        and h2 <= MAX_END_HOUR
    ):
        r.error("validity", "Validity days are 01-31 and hours 00-24.", token)
        return i + 1, None, None
    calendar = _Calendar(d1, _month_days(issued_at, valid_from, valid_to))
    start, end = calendar.hours(d1, h1), calendar.hours(d2, h2)
    if start is not None and end is not None:
        length = end - start
        # An amendment covers what is left of the TAF it replaces.
        least = 1 if "AMD" in tokens[:4] else MIN_TAF_HOURS
        if not least <= length <= MAX_TAF_HOURS:
            r.error(
                "validity_length",
                f"{'An amendment' if least == 1 else 'A TAF'} is valid for {least} to "
                f"{MAX_TAF_HOURS} hours; this one covers {length} h.",
                token,
            )
        if calendar.days_from_start(int(clock[0])) * 24 + int(
            clock[1]
        ) > start + 1 and tokens[0:2] == ["TAF", station]:
            r.warn(
                "issue_after_start",
                "The TAF is issued after its validity begins.",
                token,
            )
    _check_validity_inputs(r, period, valid_from, valid_to, token)
    return (
        i + 1,
        calendar,
        (start or 0, end or 0) if start is not None and end is not None else None,
    )


def _check_validity_inputs(
    r: _Report,
    period: re.Match[str],
    valid_from: datetime | None,
    valid_to: datetime | None,
    token: str,
) -> None:
    d1, h1, d2, h2 = (int(v) for v in period.groups())
    if valid_from and (valid_from.day, valid_from.hour) != (d1, h1):
        r.error(
            "time_mismatch",
            "Validity start differs from the draft's validity start.",
            token,
        )
    # Hour 24 of a day is hour 00 of the next (year 1 has no day before its first).
    last_hour = (
        valid_to - timedelta(hours=1)
        if valid_to and valid_to.year > 1 and h2 == MAX_END_HOUR
        else None
    )
    ends = (last_hour.day, last_hour.hour + 1) if last_hour else None
    if valid_to and (ends or (valid_to.day, valid_to.hour)) != (d2, h2):
        r.error(
            "time_mismatch",
            "Validity end differs from the draft's validity end.",
            token,
        )


def _pair_period(
    r: _Report,
    token: str,
    cal: _Calendar | None,
    window: tuple[int, int] | None,
    group: str,
) -> tuple[int | None, int | None]:
    m = TAF_PERIOD.match(token)
    if not m:
        r.error("change_period", f"{group} is followed by YYG1G1/YYG2G2.", token)
        return None, None
    d1, h1, d2, h2 = (int(v) for v in m.groups())
    if (
        h1 > MAX_HOUR
        or h2 > MAX_END_HOUR
        or not (1 <= d1 <= MAX_DAY and 1 <= d2 <= MAX_DAY)
    ):
        r.error(
            "change_period",
            "Hours are 00-23 for the start and 00-24 for the end.",
            token,
        )
        return None, None
    if cal is None:
        return None, None
    start, end = cal.hours(d1, h1), cal.hours(d2, h2)
    if start is None or end is None:
        return None, None
    if end <= start:
        r.error("change_period", "The change period must end after it starts.", token)
        return start, end
    if window and (start < window[0] or end > window[1]):
        r.error(
            "change_outside", "The change period lies outside the TAF validity.", token
        )
    if group == "BECMG" and end - start > MAX_BECMG_HOURS:
        r.error(
            "change_length",
            f"A BECMG period does not exceed {MAX_BECMG_HOURS} hours.",
            token,
        )
    return start, end


def _taf_elements(
    r: _Report, tokens: list[str], i: int, section: _Section, *, base: bool
) -> int:
    while i < len(tokens):
        token = tokens[i]
        if (
            token in ("BECMG", "TEMPO")
            or PROB.match(token)
            or TAF_FM.match(token)
            or TAF_TEMP.match(token)
        ):
            break
        if (
            RVR.match(token)
            or WIND_VARIATION.match(token)
            or TEMPERATURE.match(token)
            or QNH.match(token)
        ):
            r.error("taf_group", f"{token} is not used in a TAF.", token)
        elif not _scan_element(r, section, token, allow_nsw=not base):
            r.error("unknown_group", f"{token} is not a recognised TAF group.", token)
        i += 1
    return i


def _check_nsw(r: _Report, section: _Section) -> None:
    if section.seen_nsw and (section.weather or section.cavok):
        r.error(
            "nsw_conflict",
            "NSW says that the weather ends: no other weather group and no CAVOK "
            "beside it.",
            "NSW",
        )


def _taf_complete(r: _Report, section: _Section, label: str) -> None:
    if section.wind is None:
        r.error("missing_wind", f"{label}: wind group (dddffKT) is missing.")
    if not section.has_visibility:
        r.error("missing_visibility", f"{label}: visibility or CAVOK is missing.")
    if not section.has_cloud_info:
        r.error("missing_cloud", f"{label}: cloud, NSC, VV or CAVOK is missing.")


def _warn_no_cb(r: _Report, group: str | None) -> None:
    r.warn("ts_without_cb", "Thunderstorm forecast without CB/TCU cloud.", group)


def _stated(section: _Section) -> set[str]:
    """The elements a change group states. CAVOK states all but the wind."""
    stated = {
        "wind": section.wind is not None,
        "visibility": section.has_visibility,
        "weather": bool(section.weather) or section.seen_nsw or section.cavok,
        "cloud": section.has_cloud_info,
    }
    return {element for element, there in stated.items() if there}


@dataclass(frozen=True)
class _Span:
    kind: str
    #: The kind with its period, as the forecaster reads it.
    name: str
    start: int
    end: int
    stated: set[str]


def _check_overlap(r: _Report, spans: list[_Span], new: _Span) -> None:
    """Two groups of one kind that state the same element at the same time leave the
    reader to guess which applies. Each element is named once, with the first group it
    overlaps: a finding for every pair would let one long message fill the answer."""
    left = set(new.stated)
    for other in spans:
        both = sorted(left & other.stated)
        if (
            other.kind == new.kind
            and new.start < other.end
            and other.start < new.end
            and both
        ):
            r.warn(
                "changes_overlap",
                f"It overlaps {other.name} and both state the {' and '.join(both)}: "
                "a reader cannot tell which applies.",
                new.name,
            )
            left.difference_update(both)
            if not left:
                break
    spans.append(new)


def _validate_taf(
    r: _Report,
    text: str,
    station: str,
    issued_at: datetime | None,
    valid_from: datetime | None,
    valid_to: datetime | None,
) -> None:
    tokens = _split(_join_periods(r, text))
    i, calendar, window = _taf_header(
        r, tokens, station, issued_at, valid_from, valid_to
    )
    if i >= len(tokens):
        return
    if tokens[i] == "CNL":
        if i + 1 < len(tokens):
            r.error("cnl_content", "CNL ends the message: no groups follow.", "CNL")
        if "AMD" not in tokens[:2]:
            r.warn("cnl_amd", "A cancellation is issued as TAF AMD ... CNL.", "CNL")
        return
    base = _Section()
    i = _taf_elements(r, tokens, i, base, base=True)
    _taf_complete(r, base, "Base forecast")
    if _thunder(base) and not base.has_cb and not base.cavok:
        _warn_no_cb(r, None)
    _finish_section(r, base, label="Base forecast")
    temps: list[tuple[str, int]] = []
    while i < len(tokens) and (m := TAF_TEMP.match(tokens[i])):
        if m.group(1) in [kind for kind, _ in temps]:
            r.error(
                "temperature_repeat",
                f"Only one {m.group(1)} group is allowed.",
                tokens[i],
            )
        temps.append((m.group(1), _signed(m.group(2))))
        if not _valid_time(m.group(3), m.group(4)):
            r.error("temperature_time", "TX/TN time is YYGGZ (day, hour).", tokens[i])
        i += 1
    if len(temps) == TAF_TEMPERATURE_GROUPS and temps[0][0] == "TN":
        r.warn("temperature_order", "Report TX before TN.", "TN")
    values = dict(temps)
    if "TX" in values and "TN" in values and values["TX"] < values["TN"]:
        r.error(
            "temperature_extremes", "Maximum temperature is below the minimum.", "TX"
        )
    last_fm: int | None = None
    groups = 0
    spans: list[_Span] = []
    prevailing = _change_state(base, NO_WEATHER)
    #: The groups since the last FM, and that FM: name, start and end in minutes. Not one
    #: outside the validity: a day before it reads as a day of the next month.
    since_fm: list[tuple[str, int, int]] = []
    newest_fm: tuple[str, int] | None = None

    def inside(start: int) -> bool:
        return window is not None and start < window[1] * 60

    def check_group(name: str, start: int, end: int) -> None:
        """TEMPO, BECMG and PROB groups alone say the same in any order."""
        if newest_fm and start < newest_fm[1]:
            fm, begins = newest_fm
            same_hour = start // 60 == begins // 60
            r.warn(
                "group_order",
                f"This group begins before {fm}, which is written before it. "
                + (
                    f"Let it begin at {(start // 60 + 1) % 24:02d}, the first whole hour "
                    "after the FM."
                    if same_hour
                    else "An FM group ends every group written before it: enter the "
                    "groups in order of time."
                ),
                name,
            )
        if inside(start):
            since_fm.append((name, start, end))

    def check_fm(name: str, begins: int) -> None:
        nonlocal newest_fm
        if any(start > begins for _, start, _ in since_fm):
            r.warn(
                "group_order",
                "This group begins before one that is written before it. An FM group "
                "ends every group written before it: enter the groups in order of time.",
                name,
            )
        else:
            for ended, _, end in since_fm:
                # A group gives whole hours, so it may end in the hour the FM begins in.
                if end >= begins + 60:
                    r.warn(
                        "fm_ends_group",
                        f"{name} ends this group before its time. If it goes on after "
                        "that, write it again after the FM.",
                        ended,
                    )
        if inside(begins):
            newest_fm = name, begins
            since_fm.clear()

    def check_change(group: str, section: _Section, *, replaces: bool) -> None:
        nonlocal prevailing
        state = _change_state(section, NO_WEATHER if replaces else prevailing)
        if _thunder(section) and not (state.cloud and state.cloud.convective):
            _warn_no_cb(r, group)
        if not changes.taf_criteria(prevailing, state):
            r.warn(
                "taf_change_criteria",
                "This group can be left out: nothing in it changes the prevailing "
                "forecast by the limits of Annex 3 App. 5 1.3 (wind, visibility, "
                "weather, cloud base).",
                group,
            )
        if group.startswith(("BECMG", "FM")):
            prevailing = state

    while i < len(tokens):
        token = tokens[i]
        i += 1
        section = _Section()
        if m := TAF_FM.match(token):
            day, hour, minute = (int(v) for v in m.groups())
            if not (1 <= day <= MAX_DAY and hour <= MAX_HOUR and minute <= MAX_MINUTE):
                r.error(
                    "fm_time", "FM time is FMYYGGgg (hour 00-23, minute 00-59).", token
                )
            elif (
                calendar is not None
                and (start := calendar.hours(day, hour)) is not None
            ):
                if window and not window[0] <= start < window[1]:
                    r.error(
                        "change_outside",
                        "FM time lies outside the TAF validity.",
                        token,
                    )
                begins = start * 60 + minute
                before, last_fm = last_fm, begins
                if before is not None and begins <= before:
                    r.error("fm_order", "FM groups follow in time order.", token)
                else:
                    check_fm(token, begins)
            i = _taf_elements(r, tokens, i, section, base=False)
            _taf_complete(r, section, token)
            name = token
            check_change(name, section, replaces=True)
        elif token in ("BECMG", "TEMPO") or PROB.match(token):
            group = token
            if PROB.match(token):
                if i < len(tokens) and tokens[i] == "TEMPO":
                    group = f"{token} TEMPO"
                    i += 1
                elif i < len(tokens) and tokens[i] in ("BECMG",):
                    r.error(
                        "prob_becmg", "PROB30/40 is not combined with BECMG.", token
                    )
                    i += 1
            if i >= len(tokens):
                r.error(
                    "change_period", f"{group} is followed by YYG1G1/YYG2G2.", token
                )
                break
            start_hour, end_hour = _pair_period(r, tokens[i], calendar, window, group)
            name = f"{group} {tokens[i]}" if TAF_PERIOD.match(tokens[i]) else group
            i += 1
            i = _taf_elements(r, tokens, i, section, base=False)
            if start_hour is not None and end_hour is not None:
                check_group(name, start_hour * 60, end_hour * 60)
                _check_overlap(
                    r,
                    spans,
                    _Span(group, name, start_hour, end_hour, _stated(section)),
                )
            if _stated(section):
                check_change(name, section, replaces=False)
            else:
                r.error("change_empty", f"{name} states no change element.", name)
        else:
            r.error("unknown_group", f"{token} is not a recognised TAF group.", token)
            continue
        groups += 1
        _check_nsw(r, section)
        _finish_section(r, section, label=name)
    if groups > MAX_CHANGE_GROUPS:
        r.warn(
            "many_changes",
            f"{groups} change groups: more than {MAX_CHANGE_GROUPS} are advised against.",
        )


# --- entry point ---------------------------------------------------------------------


def validate_aviation(
    kind: Kind,
    station: str,
    message: str,
    *,
    observed_at: datetime | None = None,
    issued_at: datetime | None = None,
    valid_from: datetime | None = None,
    valid_to: datetime | None = None,
    previous_message: str | None = None,
) -> list[AviationIssue]:
    """Check METAR/SPECI/TAF text; findings are advisory for working drafts.

    ``previous_message`` is the preceding METAR/SPECI, used only to compare a
    SPECI against the Annex 3 App. 3 2.3 criteria.
    """
    r = _Report(kind)
    text = message.strip()
    if not text:
        r.error("empty", "Enter the coded message.")
        return r.issues
    if re.search(r"[a-z]", text):
        r.error("lowercase", "Coded messages use capital letters only.")
        text = text.upper()
    _check_terminator(r, text)
    if kind == "TAF":
        _validate_taf(r, text, station, issued_at, valid_from, valid_to)
    else:
        _validate_metar(r, text, station, observed_at, previous_message)
    return r.issues
