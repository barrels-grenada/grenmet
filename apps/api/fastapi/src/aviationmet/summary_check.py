"""Pure checks on a model-written summary (no I/O, no network).

The summary is for the public, not for flight planning, so it may only restate the
report. Two light guards sit between the model and the public:

- **Numbers:** every number in the summary must come from the coded reports (a wind
  direction or speed, a visibility in metres or its kilometres, a cloud height, a
  temperature, a pressure, a day, hour or probability). One that does not is an
  invented or converted value and the whole summary is rejected.
- **Advice:** the summary states what the report says and never what to do.

This is not a decoder: a value the model spells out in words is not seen, which is why
the instructions require digits. A wrong rejection costs only the summary.
"""

import hashlib
import re
from decimal import Decimal

from .schemas_summary import HEADLINE_MAX, SummaryText

_WIND = re.compile(r"^(?:\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?(?:KT|MPS)$")
_DIRECTION = re.compile(r"^(\d{3})\d{2,3}(?:G\d{2,3})?(?:KT|MPS)$")
_VIS_M = re.compile(r"^\d{4}$")
_CLOUD = re.compile(r"^(?:FEW|SCT|BKN|OVC|VV)(\d{3})(?:CB|TCU)?$")
_TEMP = re.compile(r"^(?:TX|TN)?(M?\d{2})/(M?\d{2})(?:Z)?$")
_TEMP_FCST = re.compile(r"^(?:TX|TN)(M?\d{2})/(\d{2})(\d{2})Z$")
_PRESSURE = re.compile(r"^[QA](\d{4})$")
_NUMBER = re.compile(r"\d+(?:\.\d+)?")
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


def _structured(token: str) -> set[Decimal] | None:
    """The values a token with a known layout may be quoted as, or ``None`` for another token.

    Only these values, not the raw digit run: ``FEW018`` is 1800 feet, so a summary that
    says 18 for it is wrong (and 018 must not allow an invented speed of 18 knots).
    """
    if match := _WIND.match(token):
        values = {_num(int(g)) for g in match.groups() if g}
        if direction := _DIRECTION.match(token):
            values.add(_num(int(direction.group(1))))
        return values
    if _VIS_M.match(token):
        metres = int(token)
        km = Decimal(metres) / 1000
        # 9999 is "10 km or more", so 10 is the figure a reader will see.
        return {_num(metres), _num(km), _num(10 if metres == 9999 else km)}
    if match := _CLOUD.match(token):
        return {_num(int(match.group(1)) * 100)}
    if match := _TEMP.match(token) or _TEMP_FCST.match(token):
        # TX31/1218Z also gives the day and hour of the extreme.
        return {_num(int(g.replace("M", ""))) for g in match.groups()}
    if match := _PRESSURE.match(token):
        return {_num(int(match.group(1)))}
    if token.endswith("SM") and token[:-2].isdigit():
        return {_num(int(token[:-2]))}
    return None


def allowed_numbers(*reports: str) -> set[Decimal]:
    """Every number a faithful summary may use for these reports."""
    allowed: set[Decimal] = {_num(0)}
    for report in reports:
        for token in normalise(report).split():
            values = _structured(token)
            if values is not None:
                allowed |= values
                continue
            # Time and validity groups (191600Z, 1912/2012, FM201800, PROB30, TX31/..):
            # the whole run, and the day, hour and minute pairs inside it.
            for run in re.findall(r"\d+", token):
                allowed.add(_num(int(run)))
                if len(run) in (4, 6):
                    for i in range(0, len(run), 2):
                        allowed.add(_num(int(run[i : i + 2])))
    return allowed


def _numbers_in(text: str) -> set[Decimal]:
    return {_num(n) for n in _NUMBER.findall(_THOUSANDS.sub("", text))}


def _fields(summary: SummaryText) -> list[str]:
    return [summary.headline, summary.now, *summary.next_hours, *summary.hazards]


def rejection_reason(summary: SummaryText, *, taf: str, metar: str) -> str | None:
    """Why this summary must not be shown, or ``None`` when it passes."""
    if len(summary.headline) > HEADLINE_MAX:
        return "headline too long"
    allowed = allowed_numbers(taf, metar)
    for text in _fields(summary):
        if not text.strip():
            return "empty field"
        if _ADVICE.search(text):
            return "advice"
        invented = _numbers_in(text) - allowed
        if invented:
            return "number not in report"
    return None
