"""Pure checks on a model-written summary (no I/O, no network).

The summary is for the public, not for flight planning, so it may only restate the
report. Two light guards sit between the model and the public:

- **Numbers:** every number in the summary must come from the coded reports, by what it
  measures when it names a unit (knots from the wind speeds, feet from cloud heights,
  degrees from directions, Celsius from temperatures with their sign, km or metres from
  the visibility, hPa from the pressure); other numbers (a day, hour or probability) may
  be any time number in the reports. One that does not is an invented or converted value
  and the whole summary is rejected.
- **Advice:** the summary states what the report says and never what to do.
- **Phenomena** (``summary_phenomena.py``): no hazard word the reports do not state, and
  no significant phenomenon they state left out (thunderstorm, cumulonimbus, squall,
  hail, funnel cloud, volcanic ash, wind shear, heavy ``+`` groups, low visibility or
  ceiling).

This is not a decoder: a value the model spells out in words is not seen, which is why
the instructions require digits. A wrong rejection costs only the summary.
"""

import hashlib
import re
from decimal import Decimal

from . import summary_phenomena
from .schemas_summary import HEADLINE_MAX, SummaryText

_WIND = re.compile(r"^(?:\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?(?:KT|MPS)$")
_DIRECTION = re.compile(r"^(\d{3})\d{2,3}(?:G\d{2,3})?(?:KT|MPS)$")
_VIS_M = re.compile(r"^\d{4}$")
_CLOUD = re.compile(r"^(?:FEW|SCT|BKN|OVC|VV)(\d{3})(?:CB|TCU)?$")
_TEMP = re.compile(r"^(M?\d{2})/(M?\d{2})$")
_TEMP_FCST = re.compile(r"^(?:TX|TN)(M?\d{2})/(\d{2})(\d{2})Z$")
_PRESSURE = re.compile(r"^[QA](\d{4})$")
_THOUSANDS = re.compile(r"(?<=\d),(?=\d{3}(?!\d))")
_ADVICE = re.compile(
    r"\b(recommend\w*|should|must|safe to|safe for|unsafe|avoid\w*|suggest\w*"
    r"|advis(?:e|ed|es)|cleared?|permitted|do not|don't|take care|be careful)\b",
    re.IGNORECASE,
)


def normalise(text: str) -> str:
    """Upper-case, one space between groups, no end ``=``: the same report always gives one string."""
    return " ".join(text.upper().replace("=", " ").split())


def fingerprint(taf: str, metar: str) -> str:
    """sha256 of the two normalised report texts; the cache and single-flight key."""
    joined = f"TAF\n{normalise(taf)}\nMETAR\n{normalise(metar)}"
    return hashlib.sha256(joined.encode("utf-8")).hexdigest()


def _num(value: int | str | Decimal) -> Decimal:
    return Decimal(str(value)).normalize()


Kinds = dict[str, set[Decimal]]


def _add(kinds: Kinds, kind: str, *values: int | Decimal) -> None:
    kinds.setdefault(kind, set()).update(_num(v) for v in values)


def _structured(token: str, kinds: Kinds) -> bool:
    """Record what a token with a known layout may be quoted as; ``False`` for another token.

    Only these values, by kind, not the raw digit run: ``FEW018`` is 1800 feet, so a
    summary that says 18 for it, or "18 knots", is wrong; a wind direction of 180 does
    not allow "180 knots".
    """
    if match := _WIND.match(token):
        speed, gust = match.groups()
        _add(kinds, "speed", int(speed), *([int(gust)] if gust else []))
        if direction := _DIRECTION.match(token):
            _add(kinds, "direction", int(direction.group(1)))
        return True
    if _VIS_M.match(token):
        metres = int(token)
        _add(kinds, "metres", metres)
        # 9999 is "10 km or more", so 10 is the figure a reader will see.
        _add(kinds, "km", 10 if metres == 9999 else Decimal(metres) / 1000)
        return True
    if token == "CAVOK":
        _add(kinds, "km", 10)  # CAVOK: visibility 10 km or more
        return True
    if match := _CLOUD.match(token):
        _add(kinds, "feet", int(match.group(1)) * 100)
        return True
    if match := _TEMP.match(token):
        # M02 is minus 2: the sign is kept.
        for group in match.groups():
            _add(
                kinds, "temp", -int(group[1:]) if group.startswith("M") else int(group)
            )
        return True
    if match := _TEMP_FCST.match(token):
        group = match.group(1)
        _add(kinds, "temp", -int(group[1:]) if group.startswith("M") else int(group))
        # The day and hour of the extreme are ordinary time numbers.
        _add(kinds, "time", int(match.group(2)), int(match.group(3)))
        return True
    if match := _PRESSURE.match(token):
        _add(kinds, "pressure", int(match.group(1)))
        return True
    if token.endswith("SM") and token[:-2].isdigit():
        _add(kinds, "feet", 0)  # statute miles: quoted as the same number
        _add(kinds, "sm", int(token[:-2]))
        return True
    return False


#: A validity or change period that ends at midnight (1800/1824), and its last day.
_ENDS_AT_24 = re.compile(r"^\d{4}/(\d{2})24$")
MAX_DAY = 31
MIN_LAST_DAY = 28


def allowed_by_kind(*reports: str) -> Kinds:
    """Every number a faithful summary may use for these reports, by what it measures."""
    kinds: Kinds = {"time": {_num(0)}}
    for report in reports:
        for token in normalise(report).split():
            if _structured(token, kinds):
                continue
            if match := _ENDS_AT_24.match(token):
                # Hour 24 is hour 00 of the next day, the 1st after a month's last.
                day = int(match.group(1))
                if day < MAX_DAY:
                    _add(kinds, "time", day + 1)
                if day >= MIN_LAST_DAY:
                    _add(kinds, "time", 1)
            # Time and validity groups (191600Z, 1912/2012, FM201800, PROB30):
            # the whole run, and the day, hour and minute pairs inside it.
            for run in re.findall(r"\d+", token):
                _add(kinds, "time", int(run))
                if len(run) in (4, 6):
                    for i in range(0, len(run), 2):
                        _add(kinds, "time", int(run[i : i + 2]))
    return kinds


def allowed_numbers(*reports: str) -> set[Decimal]:
    """Every absolute number the reports allow, whatever it measures."""
    return {abs(v) for values in allowed_by_kind(*reports).values() for v in values}


#: Unit words after a number, mapped to the kind of number they promise.
_UNITS: tuple[tuple[str, str], ...] = (
    (r"knots?|kts?|kt", "speed"),
    (r"feet|foot|ft", "feet"),
    (r"kilomet(?:re|er)s?|km", "km"),
    (r"metres?|meters?|m", "metres"),
    (r"hpa|millibars?|mb", "pressure"),
    (r"\u00b0\s*c|degrees?\s+celsius|celsius", "temp"),
    (r"degrees?|\u00b0", "direction"),
    (r"miles?|sm", "sm"),
)
_UNIT_PATTERN = "|".join(f"(?P<u{i}>{words})" for i, (words, _) in enumerate(_UNITS))
_QUANTITY = re.compile(
    rf"(?P<sign>(?<!\w)[-\u2212])?(?P<n>\d+(?:\.\d+)?)(?:[ ]?(?:{_UNIT_PATTERN})\b)?",
    re.IGNORECASE,
)


def _unit_kind(match: re.Match[str]) -> str | None:
    for i, (_, kind) in enumerate(_UNITS):
        if match.group(f"u{i}"):
            return kind
    return None


def _invented(text: str, kinds: Kinds) -> bool:
    """Whether the text holds a number its reports do not allow, for the unit it names."""
    cleaned = re.sub(r"\bminus\s+(?=\d)", "-", _THOUSANDS.sub("", text))
    everything = allowed_numbers_from(kinds)
    for match in _QUANTITY.finditer(cleaned):
        value = _num(match.group("n"))
        kind = _unit_kind(match)
        if kind is None:
            if value not in everything:
                return True
        elif kind == "temp":
            signed = -value if match.group("sign") else value
            if signed not in kinds.get("temp", set()):
                return True
        elif value not in kinds.get(kind, set()):
            return True
    return False


def allowed_numbers_from(kinds: Kinds) -> set[Decimal]:
    return {abs(v) for values in kinds.values() for v in values}


def _fields(summary: SummaryText) -> list[str]:
    return [summary.headline, summary.now, *summary.next_hours, *summary.hazards]


def rejection_reason(summary: SummaryText, *, taf: str, metar: str) -> str | None:
    """Why this summary must not be shown, or ``None`` when it passes."""
    if len(summary.headline) > HEADLINE_MAX:
        return "headline too long"
    kinds = allowed_by_kind(taf, metar)
    for text in _fields(summary):
        if not text.strip():
            return "empty field"
        if _ADVICE.search(text):
            return "advice"
        if _invented(text, kinds):
            return "number not in report"
    texts = _fields(summary)
    present, required = summary_phenomena.stated(taf, metar)
    if summary_phenomena.invented(texts, present):
        return "phenomenon not in report"
    if summary_phenomena.omitted(texts, required):
        return "phenomenon omitted"
    return None
