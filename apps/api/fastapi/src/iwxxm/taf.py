"""IWXXM 2025-2 TAF from TAC text (issue #1492), built on the shared document helpers.

Same document builders, namespaces, ids, aerodrome table, nil handling, XSD check and
stored record as ``document.py`` (``document.stored_record`` is used unchanged); only the TAF
grammar and the TAF elements are new here. The input is the TAF text, because the
airport forecast record of the aviation met module (ADR-0079) does not exist yet: when
it does, build ``Taf`` from the record and keep ``encode_taf`` as it is.

Covered: validity period, base forecast (wind, visibility or CAVOK, weather, NSW,
cloud, vertical visibility, NSC), TX/TN temperatures, BECMG, TEMPO, FM, PROB30/40 with
and without TEMPO, a cancelled TAF (``TAF AMD ... CNL``), a NIL TAF, and AMD/COR status.
Not covered (each is returned as a gap, never dropped silently): wind in m/s,
visibility with a direction, weather outside the METAR table, and any group that is not
recognised. Schematron is not run (see ``document.py``).

Month and year are not in a TAF, so they are resolved against ``issued_at`` (the nearest
month to it).
"""

import calendar
import re
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from . import aerodromes, aviation_rules, document
from .document import (
    CLOUD_AMOUNT_CODES,
    CUMULONIMBUS_CODE,
    FEET,
    GML_NAMESPACE,
    IWXXM_NAMESPACE,
    KNOTS,
    NIL_NOTHING,
    PRESENT_WEATHER_CODES,
    SCHEMA_LOCATION,
    XSI_NAMESPACE,
    Encoded,
)

TafStatus = Literal["NORMAL", "AMENDMENT", "CORRECTION"]
CHANGE_INDICATOR: dict[str, str] = {
    "BECMG": "BECOMING",
    "TEMPO": "TEMPORARY_FLUCTUATIONS",
    "FM": "FROM",
    "PROB30": "PROBABILITY_30",
    "PROB40": "PROBABILITY_40",
    "PROB30 TEMPO": "PROBABILITY_30_TEMPORARY_FLUCTUATIONS",
    "PROB40 TEMPO": "PROBABILITY_40_TEMPORARY_FLUCTUATIONS",
}
WEATHER_TOKENS = frozenset(document.PRESENT_WEATHER.values())
MAX_CLOUD_LAYERS = 4  # IWXXM AerodromeCloudForecast allows four layers
MAX_WEATHER_GROUPS = 3
CAVOK_VISIBILITY_M = 10_000

MAX_TEXT_CHARS = 4096
MAX_DAY = 31
MAX_HOUR = 24
MAX_SHOWN_CHARS = 24
_TIME_Z = re.compile(r"^(\d{2})(\d{2})(\d{2})Z$")
_PERIOD = re.compile(r"^(\d{2})(\d{2})/(\d{2})(\d{2})$")
_FM = re.compile(r"^FM(\d{2})(\d{2})(\d{2})$")
_PROB = re.compile(r"^PROB(30|40)$")
_TEMP = re.compile(r"^(TX|TN)(M?\d{2})/(\d{2})(\d{2})Z$")
#: ``P99``: 100 kt or more.
_WIND = re.compile(r"^(VRB|\d{3})(P99|\d{2,3})(?:G(P99|\d{2,3}))?KT$")
_OVER_99 = "P99"
_OVER_99_KT = 100
_VISIBILITY = re.compile(r"^\d{4}$")
_CLOUD = re.compile(r"^(FEW|SCT|BKN|OVC)(\d{3})(CB|TCU)?$")
_VERTICAL = re.compile(r"^VV(\d{3})$")
_CLEAR = ("NSC", "SKC")
_CHANGE_STARTS = ("BECMG", "TEMPO")


@dataclass
class Forecast:
    """One set of conditions: the base forecast or one change group."""

    start: datetime
    end: datetime
    indicator: str | None = None  # a CHANGE_INDICATOR value; None for the base forecast
    cavok: bool = False
    wind_direction: int | None = None
    wind_variable: bool = False
    wind_knots: int | None = None
    gust_knots: int | None = None
    #: Written P99: more than 99 kt. The speed is then the least it can be.
    wind_over_99: bool = False
    gust_over_99: bool = False
    visibility_m: int | None = None
    weather: list[str] = field(default_factory=list)
    no_significant_weather: bool = False
    layers: list[tuple[str, int, str | None]] = field(default_factory=list)
    vertical_visibility_ft: int | None = None
    no_significant_cloud: bool = False


@dataclass
class Taf:
    """A parsed TAF."""

    icao: str
    status: TafStatus
    issued_at: datetime
    #: ``TAF AMD``, also when it was corrected (``TAF AMD CCA``).
    amended: bool = False
    nil: bool = False
    cancelled: bool = False
    valid_from: datetime | None = None
    valid_to: datetime | None = None
    base: Forecast | None = None
    changes: list[Forecast] = field(default_factory=list)
    maximum: tuple[int, datetime] | None = None
    minimum: tuple[int, datetime] | None = None


class TafParseError(ValueError):
    """The text is not a TAF this encoder can read; the message says where."""


def _show(token: str) -> str:
    return token if len(token) <= MAX_SHOWN_CHARS else token[:MAX_SHOWN_CHARS] + "..."


class _Resolver:
    """Turns day and hour into a UTC moment in the month nearest the issue time."""

    def __init__(self, issued_at: datetime) -> None:
        self.issued_at = issued_at

    def at(self, day: int, hour: int, minute: int = 0) -> datetime:
        if not (1 <= day <= MAX_DAY and 0 <= hour <= MAX_HOUR and 0 <= minute <= 59):
            raise TafParseError(
                f"day {day}, hour {hour}, minute {minute} is not a valid time"
            )
        if hour == MAX_HOUR and minute != 0:
            raise TafParseError("hour 24 is only valid with minute 00")
        extra_day = 0
        if hour == MAX_HOUR:
            hour, extra_day = 0, 1
        best: datetime | None = None
        for shift in (-1, 0, 1):
            month_index = self.issued_at.year * 12 + self.issued_at.month - 1 + shift
            year, month = divmod(month_index, 12)
            month += 1
            if day > calendar.monthrange(year, month)[1]:
                continue
            candidate = datetime(year, month, day, hour, minute, tzinfo=UTC)
            if best is None or abs(candidate - self.issued_at) < abs(
                best - self.issued_at
            ):
                best = candidate
        if best is None:
            raise TafParseError(f"day {day} does not exist near the issue time")
        return best + timedelta(days=extra_day)


def _signed(value: str) -> int:
    return -int(value[1:]) if value.startswith("M") else int(value)


def _header(tokens: list[str], issued_at: datetime) -> tuple[Taf, int, _Resolver]:
    if not tokens or tokens[0] != "TAF":
        raise TafParseError("the text does not start with TAF")
    i = 1
    status: TafStatus = "NORMAL"
    amended = tokens[i : i + 1] == ["AMD"]
    if i < len(tokens) and tokens[i] in ("AMD", "COR"):
        status = "AMENDMENT" if tokens[i] == "AMD" else "CORRECTION"
        i += 1
    if i < len(tokens) and re.fullmatch(r"CC[A-Z]", tokens[i]):
        status = "CORRECTION"
        i += 1
    if i + 1 >= len(tokens) or not re.fullmatch(r"[A-Z]{4}", tokens[i]):
        raise TafParseError("the station indicator is missing")
    icao = tokens[i]
    stamp = _TIME_Z.match(tokens[i + 1])
    if stamp is None and re.fullmatch(r"AMD|COR|CC[A-Z]", tokens[i + 1]):
        raise TafParseError(
            f"{tokens[i + 1]} comes before the station: write TAF {tokens[i + 1]} {icao}"
        )
    if stamp is None and re.fullmatch(r"[0-9]{6}", tokens[i + 1]):
        raise TafParseError(
            f"the issue time needs the letter Z after {tokens[i + 1]} (write {tokens[i + 1]}Z)"
        )
    if stamp is None:
        raise TafParseError("the issue time (YYGGggZ) is missing")
    i += 2
    resolver = _Resolver(issued_at)
    taf = Taf(
        icao=icao,
        status=status,
        amended=amended,
        issued_at=resolver.at(*(int(v) for v in stamp.groups())),
    )
    return taf, i, resolver


def _period(token: str, resolver: _Resolver) -> tuple[datetime, datetime] | None:
    match = _PERIOD.match(token)
    if match is None:
        return None
    d1, h1, d2, h2 = (int(v) for v in match.groups())
    start, end = resolver.at(d1, h1), resolver.at(d2, h2)
    if end <= start:
        raise TafParseError(f"{_show(token)}: the period must end after it starts")
    return start, end


def _scan_conditions(
    tokens: list[str], i: int, forecast: Forecast, *, any_weather: bool
) -> int:
    """Read element groups into ``forecast`` until the next change or temperature group."""
    while i < len(tokens):
        token = tokens[i]
        if (
            token in _CHANGE_STARTS
            or _PROB.match(token)
            or _FM.match(token)
            or _TEMP.match(token)
        ):
            break
        i += 1
        if token == "CAVOK":
            _once(forecast.cavok, token)
            forecast.cavok = True
        elif token == "NSW":
            _once(forecast.no_significant_weather, token)
            forecast.no_significant_weather = True
        elif token in _CLEAR:
            if token == "SKC":
                raise TafParseError("SKC is not used in a TAF; use NSC")
            _once(forecast.no_significant_cloud, token)
            forecast.no_significant_cloud = True
        elif wind := _WIND.match(token):
            _once(forecast.wind_knots is not None, "wind")
            direction, speed, gust = wind.groups()
            forecast.wind_variable = direction == "VRB"
            forecast.wind_direction = None if forecast.wind_variable else int(direction)
            forecast.wind_knots = _knots(speed)
            forecast.gust_knots = _knots(gust) if gust else None
            forecast.wind_over_99 = speed == _OVER_99
            forecast.gust_over_99 = gust == _OVER_99
        elif _VISIBILITY.match(token):
            _once(forecast.visibility_m is not None, "visibility")
            forecast.visibility_m = int(token)
        elif cloud := _CLOUD.match(token):
            amount, hundreds, kind = cloud.groups()
            forecast.layers.append((amount, int(hundreds) * 100, kind))
        elif vertical := _VERTICAL.match(token):
            _once(forecast.vertical_visibility_ft is not None, "vertical visibility")
            forecast.vertical_visibility_ft = int(vertical.group(1)) * 100
        elif _is_weather(token) or (any_weather and aviation_rules.is_weather(token)):
            forecast.weather.append(token)
        else:
            raise TafParseError(f"{_show(token)} is not a group this encoder can read")
    _consistent(forecast)
    return i


def _knots(speed: str) -> int:
    return _OVER_99_KT if speed == _OVER_99 else int(speed)


def _once(already: bool, name: str) -> None:
    if already:
        raise TafParseError(f"{name} appears twice in one forecast")


def _consistent(forecast: Forecast) -> None:
    """Groups that contradict each other are refused, never dropped."""
    if forecast.cavok and (
        forecast.visibility_m is not None
        or forecast.layers
        or forecast.vertical_visibility_ft is not None
        or forecast.weather
        or forecast.no_significant_weather
        or forecast.no_significant_cloud
    ):
        raise TafParseError(
            "CAVOK cannot be combined with visibility, weather or cloud"
        )
    if forecast.no_significant_weather and forecast.weather:
        raise TafParseError("NSW cannot be combined with weather groups")
    if forecast.no_significant_cloud and (
        forecast.layers or forecast.vertical_visibility_ft is not None
    ):
        raise TafParseError("NSC cannot be combined with cloud layers or VV")


def _is_weather(token: str) -> bool:
    return token in WEATHER_TOKENS or token in _EXTRA_WEATHER


# Forecast weather the METAR table does not hold but IWXXM allows (code table 4678 as
# aviation uses it); each is a plain token, so no new mapping is guessed.
_EXTRA_WEATHER = frozenset(
    {
        "BCFG",
        "MIFG",
        "PRFG",
        "VCFG",
        "VCSH",
        "VCTS",
        "SQ",
        "FC",
        "+FC",
        "DS",
        "SS",
        "-TSRA",
    }
)


def parse(text: str, issued_at: datetime, *, any_weather: bool = False) -> Taf:
    """Parse TAF text. Raises ``TafParseError`` for anything it cannot read exactly.

    ``any_weather`` accepts every weather group of the coding rules, for a reader that
    only looks at what is forecast. The encoder names each one by its WMO code."""
    if len(text) > MAX_TEXT_CHARS:
        raise TafParseError(f"the text is longer than {MAX_TEXT_CHARS} characters")
    cleaned = text.strip().upper().rstrip("=")
    tokens = cleaned.split()
    taf, i, resolver = _header(tokens, issued_at.astimezone(UTC))
    if i < len(tokens) and tokens[i] == "NIL":
        if i + 1 != len(tokens):
            raise TafParseError("NIL ends the message")
        taf.nil = True
        return taf
    period = _period(tokens[i], resolver) if i < len(tokens) else None
    if period is None:
        raise TafParseError("the validity period (YYG1G1/YYG2G2) is missing")
    taf.valid_from, taf.valid_to = period
    i += 1
    if i < len(tokens) and tokens[i] == "CNL":
        if i + 1 != len(tokens):
            raise TafParseError("CNL ends the message")
        taf.cancelled = True
        taf.status = "AMENDMENT"
        return taf
    base = Forecast(start=taf.valid_from, end=taf.valid_to)
    i = _scan_conditions(tokens, i, base, any_weather=any_weather)
    taf.base = base
    while i < len(tokens) and (temp := _TEMP.match(tokens[i])):
        kind, value, day, hour = temp.groups()
        moment = (_signed(value), resolver.at(int(day), int(hour)))
        if (taf.maximum if kind == "TX" else taf.minimum) is not None:
            raise TafParseError(f"{kind} appears twice")
        if kind == "TX":
            taf.maximum = moment
        else:
            taf.minimum = moment
        i += 1
    while i < len(tokens):
        i = _change_group(tokens, i, taf, resolver, any_weather=any_weather)
    return taf


def _change_group(
    tokens: list[str], i: int, taf: Taf, resolver: _Resolver, *, any_weather: bool
) -> int:
    if taf.valid_from is None or taf.valid_to is None:
        raise TafParseError("a change group needs a validity period")
    token = tokens[i]
    i += 1
    if fm := _FM.match(token):
        day, hour, minute = (int(v) for v in fm.groups())
        start = resolver.at(day, hour, minute)
        if not taf.valid_from <= start < taf.valid_to:
            raise TafParseError(f"{_show(token)} lies outside the validity period")
        earlier = [c.start for c in taf.changes if c.indicator == "FROM"]
        if earlier and start <= max(earlier):
            raise TafParseError(f"{_show(token)} is not after the previous FM group")
        change = Forecast(
            start=start, end=taf.valid_to, indicator=CHANGE_INDICATOR["FM"]
        )
    else:
        name = token
        if _PROB.match(token):
            if i < len(tokens) and tokens[i] == "TEMPO":
                name = f"{token} TEMPO"
                i += 1
        elif token not in _CHANGE_STARTS:
            raise TafParseError(f"{_show(token)} is not a group this encoder can read")
        window = _period(tokens[i], resolver) if i < len(tokens) else None
        if window is None:
            raise TafParseError(f"{_show(name)} is followed by YYG1G1/YYG2G2")
        i += 1
        if window[0] < taf.valid_from or window[1] > taf.valid_to:
            raise TafParseError(
                f"{_show(name)} period lies outside the validity period"
            )
        change = Forecast(
            start=window[0], end=window[1], indicator=CHANGE_INDICATOR[name]
        )
    taf.changes.append(change)
    return _scan_conditions(tokens, i, change, any_weather=any_weather)


# --- encoder ---------------------------------------------------------------------


def _period_element(
    parent: ET.Element, name: str, start: datetime, end: datetime, *parts: str
) -> None:
    holder = document.child(parent, IWXXM_NAMESPACE, name)
    period = document.child(
        holder, GML_NAMESPACE, "TimePeriod", gml_id=document.gml_uuid(*parts)
    )
    document.child(period, GML_NAMESPACE, "beginPosition", _stamp(start))
    document.child(period, GML_NAMESPACE, "endPosition", _stamp(end))


def _stamp(moment: datetime) -> str:
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


def _forecast_element(
    parent: ET.Element, tag: str, forecast: Forecast, gaps: list[str], *parts: str
) -> None:
    holder = document.child(parent, IWXXM_NAMESPACE, tag)
    attributes: dict[str, str] = {
        "cloudAndVisibilityOK": "true" if forecast.cavok else "false"
    }
    if forecast.indicator is not None:
        attributes["changeIndicator"] = forecast.indicator
    element = document.child(
        holder,
        IWXXM_NAMESPACE,
        "MeteorologicalAerodromeForecast",
        gml_id=document.gml_uuid(*parts, "forecast"),
        **attributes,
    )
    _period_element(
        element, "phenomenonTime", forecast.start, forecast.end, *parts, "time"
    )
    if forecast.cavok:
        if forecast.visibility_m is not None or forecast.layers:
            gaps.append("CAVOK is combined with visibility or cloud groups")
    elif forecast.visibility_m is not None:
        above = forecast.visibility_m >= document.CAVOK_VISIBILITY_M
        document.child(
            element,
            IWXXM_NAMESPACE,
            "prevailingVisibility",
            str(CAVOK_VISIBILITY_M if above else forecast.visibility_m),
            uom="m",
        )
        if above:
            document.child(
                element, IWXXM_NAMESPACE, "prevailingVisibilityOperator", "ABOVE"
            )
    _wind(element, forecast)
    if not forecast.cavok:
        _weather(element, forecast, gaps)
        _cloud(element, forecast, gaps, *parts)


def _wind(parent: ET.Element, forecast: Forecast) -> None:
    if forecast.wind_knots is None:
        return
    holder = document.child(parent, IWXXM_NAMESPACE, "surfaceWind")
    wind = document.child(
        holder,
        IWXXM_NAMESPACE,
        "AerodromeSurfaceWindForecast",
        variableWindDirection="true" if forecast.wind_variable else "false",
    )
    if forecast.wind_direction is not None:
        document.child(
            wind,
            IWXXM_NAMESPACE,
            "meanWindDirection",
            str(forecast.wind_direction),
            uom="deg",
        )
    _wind_speed(wind, "meanWindSpeed", forecast.wind_knots, forecast.wind_over_99)
    if forecast.gust_knots is not None:
        _wind_speed(wind, "windGustSpeed", forecast.gust_knots, forecast.gust_over_99)


def _wind_speed(wind: ET.Element, name: str, knots: int, over_99: bool) -> None:
    speed = str(_OVER_99_KT - 1 if over_99 else knots)
    document.child(wind, IWXXM_NAMESPACE, name, speed, uom=KNOTS)
    if over_99:
        document.child(wind, IWXXM_NAMESPACE, f"{name}Operator", "ABOVE")


def _missing(parent: ET.Element, name: str) -> None:
    """A TAF association with nothing of operational significance (NSW, NSC).

    The TAF schema's weather and cloud elements are not xsi:nil capable; the empty
    property carries only the GML ``nilReason``.
    """
    document.child(parent, IWXXM_NAMESPACE, name, nilReason=NIL_NOTHING)


def _weather(parent: ET.Element, forecast: Forecast, gaps: list[str]) -> None:
    if forecast.no_significant_weather:
        _missing(parent, "weather")
    for token in forecast.weather[:MAX_WEATHER_GROUPS]:
        document.set_href(
            document.child(parent, IWXXM_NAMESPACE, "weather"),
            f"{PRESENT_WEATHER_CODES}{token}",
        )
    if len(forecast.weather) > MAX_WEATHER_GROUPS:
        gaps.append("more than three weather groups; the extra ones are not encoded")


def _cloud(
    parent: ET.Element, forecast: Forecast, gaps: list[str], *parts: str
) -> None:
    if forecast.no_significant_cloud:
        _missing(parent, "cloud")
        return
    if not forecast.layers and forecast.vertical_visibility_ft is None:
        return
    holder = document.child(parent, IWXXM_NAMESPACE, "cloud")
    cloud = document.child(
        holder,
        IWXXM_NAMESPACE,
        "AerodromeCloudForecast",
        gml_id=document.gml_uuid(*parts, "cloud"),
    )
    if forecast.vertical_visibility_ft is not None:
        document.child(
            cloud,
            IWXXM_NAMESPACE,
            "verticalVisibility",
            str(forecast.vertical_visibility_ft),
            uom=FEET,
        )
    if len(forecast.layers) > MAX_CLOUD_LAYERS:
        gaps.append("more than four cloud layers; the extra ones are not encoded")
    for amount, base_ft, kind in forecast.layers[:MAX_CLOUD_LAYERS]:
        wrapper = document.child(cloud, IWXXM_NAMESPACE, "layer")
        layer = document.child(wrapper, IWXXM_NAMESPACE, "CloudLayer")
        document.set_href(
            document.child(layer, IWXXM_NAMESPACE, "amount"),
            f"{CLOUD_AMOUNT_CODES}{amount}",
        )
        document.child(layer, IWXXM_NAMESPACE, "base", str(base_ft), uom=FEET)
        if kind is not None:
            code = (
                CUMULONIMBUS_CODE
                if kind == "CB"
                else CUMULONIMBUS_CODE.rsplit("/", 1)[0] + "/TCU"
            )
            document.set_href(document.child(layer, IWXXM_NAMESPACE, "cloudType"), code)


def _temperatures(parent: ET.Element, taf: Taf, gaps: list[str], *parts: str) -> None:
    if taf.maximum is None and taf.minimum is None:
        return
    if taf.maximum is None or taf.minimum is None:
        gaps.append("IWXXM needs both TX and TN; the one given is not encoded")
        return
    holder = document.child(parent, IWXXM_NAMESPACE, "temperature")
    temperature = document.child(
        holder, IWXXM_NAMESPACE, "AerodromeAirTemperatureForecast"
    )
    for label, (value, moment) in (("maximum", taf.maximum), ("minimum", taf.minimum)):
        document.child(
            temperature,
            IWXXM_NAMESPACE,
            f"{label}AirTemperature",
            str(value),
            uom="Cel",
        )
        document.time_instant(
            temperature, f"{label}AirTemperatureTime", moment, *parts, label
        )


def encode_taf(taf: Taf) -> Encoded:
    """Build the IWXXM TAF document without the schema check. Pure: no I/O."""
    aerodrome = aerodromes.get(taf.icao)
    if aerodrome is None:
        return Encoded(
            None, (f"aerodrome {taf.icao} is not in the aerodrome reference table",)
        )
    parts = (aerodrome.icao, _stamp(taf.issued_at), "TAF")
    gaps: list[str] = []
    attributes = {
        document.qname(GML_NAMESPACE, "id"): document.gml_uuid("report", *parts),
        "reportStatus": taf.status,
        "permissibleUsage": "OPERATIONAL",
        document.qname(XSI_NAMESPACE, "schemaLocation"): SCHEMA_LOCATION,
    }
    if taf.cancelled:
        attributes["isCancelReport"] = "true"
    root = ET.Element(document.qname(IWXXM_NAMESPACE, "TAF"), attributes)
    document.time_instant(root, "issueTime", taf.issued_at, "issue", *parts)
    document.aerodrome_element(root, aerodrome, *parts)
    if taf.nil or taf.valid_from is None or taf.valid_to is None:
        return Encoded(ET.tostring(root, encoding="unicode"), tuple(gaps))
    if taf.cancelled:
        _period_element(
            root,
            "cancelledReportValidPeriod",
            taf.valid_from,
            taf.valid_to,
            *parts,
            "cancelled",
        )
        return Encoded(ET.tostring(root, encoding="unicode"), tuple(gaps))
    _period_element(root, "validPeriod", taf.valid_from, taf.valid_to, *parts, "valid")
    if taf.base is not None:
        _forecast_element(root, "baseForecast", taf.base, gaps, *parts, "base")
        base = root.find(
            f"{{{IWXXM_NAMESPACE}}}baseForecast/{{{IWXXM_NAMESPACE}}}MeteorologicalAerodromeForecast"
        )
        if base is not None:
            _temperatures(base, taf, gaps, *parts)
    for number, change in enumerate(taf.changes, start=1):
        _forecast_element(
            root, "changeForecast", change, gaps, *parts, "change", str(number)
        )
    return Encoded(ET.tostring(root, encoding="unicode"), tuple(gaps))


def record_for_taf(*, text: str, issued_at: datetime) -> dict[str, Any]:
    """The stored ``iwxxm`` record for TAF text (CPU-bound; run it off the loop)."""
    try:
        taf = parse(text, issued_at)
    except (TafParseError, ValueError) as exc:
        return document.failed_record(f"TAF not encoded: {exc}")
    return document.stored_record(encode_taf(taf))
