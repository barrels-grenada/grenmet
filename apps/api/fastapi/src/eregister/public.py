"""Latest MBIA SYNOP decoded for the public site.

An hour goes public once it is accepted (owner, 22 Dec 2026). One exception keeps
the pages from going empty: an hour the hourly-sheet importer made (its notes begin
with ``IMPORT_NOTE_PREFIX``) is public while still a draft, labelled provisional
until accepted. Archive (``historical``) hours are official as recorded. A
correction that is not approved yet changes nothing: the version it replaces stays
public until the correction is accepted. ``PUBLIC_ROW`` holds the rule once;
every public query reads it. Rejected readings never appear. Only the decoded fields
in ``PublicObservation`` leave this module.
"""

import calendar
import json
import math
import re
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Any, Literal

from sqlalchemy import TextClause, text
from sqlalchemy.ext.asyncio import AsyncSession

from . import derive, value_limits
from .cl1_import import IMPORT_NOTE_PREFIX
from .code_tables import FOUR_DIGIT_GROUP, RAIN_PERIOD_HOURS, THREE_DIGIT_GROUP
from .rules import HUMIDITY_SIGN, MAX_PERCENT
from .schemas import PressureTrend, PublicMonthSummary, PublicObservation

MBIA_STATION = "78958"
COMPASS = [
    "N",
    "NNE",
    "NE",
    "ENE",
    "E",
    "ESE",
    "SE",
    "SSE",
    "S",
    "SSW",
    "SW",
    "WSW",
    "W",
    "WNW",
    "NW",
    "NNW",
]
# WMO code table 1600 (h): lowest cloud base band in metres; None is open-ended.
CLOUD_BASE_M: dict[int, tuple[int, int | None]] = {
    0: (0, 50),
    1: (50, 100),
    2: (100, 200),
    3: (200, 300),
    4: (300, 600),
    5: (600, 1000),
    6: (1000, 1500),
    7: (1500, 2000),
    8: (2000, 2500),
    9: (2500, None),
}
CLOUD_WORDS = {
    0: "Clear",
    1: "Mostly clear",
    2: "Mostly clear",
    3: "Partly cloudy",
    4: "Partly cloudy",
    5: "Partly cloudy",
    6: "Mostly cloudy",
    7: "Mostly cloudy",
    8: "Overcast",
    9: "Sky obscured",
}
# WMO code table 4677 (ww), grouped into plain words for the public.
_WEATHER_RANGES: tuple[tuple[range, str], ...] = (
    (range(4, 6), "Haze"),
    (range(6, 10), "Dust haze"),
    (range(10, 11), "Mist"),
    (range(13, 14), "Lightning"),
    (range(17, 18), "Thunder"),
    (range(18, 19), "Squalls"),
    (range(20, 30), "Recent showers"),
    (range(40, 50), "Fog"),
    (range(50, 60), "Drizzle"),
    (range(60, 62), "Light rain"),
    (range(62, 66), "Rain"),
    (range(66, 80), "Rain"),
    (range(80, 81), "Light shower"),
    (range(81, 83), "Heavy showers"),
    (range(83, 91), "Showers"),
    (range(91, 95), "Thunderstorm nearby"),
    (range(95, 100), "Thunderstorm"),
)


# The longest group these decoders read is five digits; a longer run is no reading.
MAX_GROUP_DIGITS = 5

_PLAIN_NUMBER = re.compile(r"[+-]?(?:[0-9]+(?:[.][0-9]*)?|[.][0-9]+)")


def stored_workbook(body: Any) -> dict[str, Any]:
    """The workbook of a stored body; empty when the body is not an object.

    gaa-admin saves the workbook flat; earlier clients nested it.
    """
    if not isinstance(body, dict):
        return {}
    nested = body.get("workbook")
    return nested if isinstance(nested, dict) else body


def _value(workbook: dict[str, Any], key: str) -> str:
    """A stored field as keyed; a value of any other type than text is left out."""
    value = workbook.get(key)
    return value.strip() if isinstance(value, str) else ""


def _other_type(workbook: dict[str, Any], key: str) -> bool:
    """The field holds something that is not text, so what it says is not known."""
    value = workbook.get(key)
    return value is not None and not isinstance(value, str)


def _number(text_value: str) -> float | None:
    if not _PLAIN_NUMBER.fullmatch(text_value):
        return None
    result = float(text_value)
    return result if math.isfinite(result) else None


def _digits(text_value: str) -> bool:
    """ASCII 0-9 only: ``isdigit`` also passes signs like "²" that ``int`` refuses."""
    return (
        text_value.isascii()
        and text_value.isdecimal()
        and len(text_value) <= MAX_GROUP_DIGITS
    )


def _code(text_value: str) -> int | None:
    return int(text_value) if _digits(text_value) else None


def temperature(text_value: str) -> float | None:
    """Degrees C from the coded group (``254``, ``1034``) or a plain value (``25.4``).

    The register keys TTT or snTTT in tenths (sn 0 positive, 1 negative); earlier
    clients saved plain degrees. A decimal point marks the plain form.
    """
    if _digits(text_value) and len(text_value) in (
        THREE_DIGIT_GROUP,
        FOUR_DIGIT_GROUP,
    ):
        if len(text_value) == FOUR_DIGIT_GROUP and text_value[0] not in "01":
            return None
        sign = -1 if len(text_value) == FOUR_DIGIT_GROUP and text_value[0] == "1" else 1
        value: float | None = sign * int(text_value[-3:]) / 10
    else:
        value = _number(text_value)
    if value is None or not value_limits.possible_temperature(value):
        return None
    return value


def humidity(temp: float | None, dew: float | None) -> int | None:
    if temp is None or dew is None or dew > temp + 0.5:
        return None

    # Magnus approximation (WMO No. 8, Annex 4.B).
    def vapour(t: float) -> float:
        return math.exp(17.62 * t / (243.12 + t))

    return min(100, round(100 * vapour(dew) / vapour(temp)))


def dew_point_and_humidity(
    text_value: str, air: float | None
) -> tuple[float | None, int | None]:
    """Group 2 as the register keys it: snTTT dew point, or 9UUU relative humidity.

    Sign digit 9 (Code table 3845) carries the humidity; the dew point is then worked
    out from it and the air temperature, as ``rules._decode_dew_point`` does. Humidity
    over 100 per cent is left out.
    """
    if not (
        _digits(text_value)
        and len(text_value) == FOUR_DIGIT_GROUP
        and text_value[0] == HUMIDITY_SIGN
    ):
        dew = temperature(text_value)
        return dew, humidity(air, dew)
    percent = int(text_value[1:])
    if percent > MAX_PERCENT:
        return None, None
    if air is None or percent == 0:
        return None, percent
    dew = derive.dew_point_from_humidity(air, percent)
    return dew if value_limits.possible_temperature(dew) else None, percent


def wind(workbook: dict[str, Any]) -> tuple[bool, int | None, int | None]:
    """(calm, direction in degrees, speed in knots)."""
    raw_dir, raw_speed = _value(workbook, "wind_dir"), _value(workbook, "wind_speed")
    direction = _code(raw_dir)
    speed = _knots(workbook, "wind_speed")
    # A speed that was keyed but left out is not a calm.
    no_speed_keyed = not raw_speed and not _other_type(workbook, "wind_speed")
    if direction == 0 and (speed == 0 or no_speed_keyed):
        return True, None, 0
    if direction is not None:
        # dd (tens of degrees) as two digits; three digits are whole degrees.
        if len(raw_dir) < 3:
            direction *= 10
        if not 1 <= direction <= 360:
            direction = None
    return False, direction, speed


def _knots(workbook: dict[str, Any], key: str) -> int | None:
    """A wind group value in knots; the register keys it in m/s or knots (iw).

    None for a value stronger than any wind can be, or in a unit that is not text.
    """
    value = _code(_value(workbook, key))
    if not value:
        return value
    if _other_type(workbook, "wind_indicator"):
        return None
    knots = value_limits.wind_knots(value, _value(workbook, "wind_indicator"))
    return knots if knots <= value_limits.WIND_MAX_KT else None


def gust(workbook: dict[str, Any]) -> tuple[int | None, int | None]:
    """(knots, mph) for the gust cell; none when it is empty or not a number."""
    kt = _knots(workbook, "wind_gust")
    return kt, None if kt is None else round(kt * 1.150779)


def visibility(workbook: dict[str, Any]) -> float | None:
    """Kilometres: the typed value (item 8), else the coded VV read back."""
    km = derive.parse_visibility_km(_value(workbook, "visibility_km"))
    if km is None:
        km = derive.visibility_km_from_code(_value(workbook, "visibility"))
    return None if km is None else float(km)


def cloud_base(code: str, oktas: int | None) -> tuple[int | None, int | None]:
    """The (lower, upper) metres of the lowest cloud base band; none for a clear sky."""
    value = _code(code)
    if value is None or oktas == 0 or value not in CLOUD_BASE_M:
        return None, None
    return CLOUD_BASE_M[value]


def compass(degrees: int | None) -> str | None:
    return None if degrees is None else COMPASS[round(degrees / 22.5) % 16]


def pressure(text_value: str) -> float | None:
    """MSL pressure in hPa; accepts ``1014.9`` or the coded PPPP ``0149``."""
    value: float | None
    if _digits(text_value) and len(text_value) == FOUR_DIGIT_GROUP:
        tenths = int(text_value) / 10
        value = tenths + 1000 if tenths < 100 else tenths
    else:
        value = _number(text_value)
    return value if value is not None and 870 <= value <= 1085 else None


def tendency(code: str) -> PressureTrend | None:
    # WMO code table 0200 (a): 0-3 higher, 4 same, 5-8 lower than 3 h ago.
    value = _code(code)
    if value is None or value > 8:
        return None
    return "rising" if value < 4 else "steady" if value == 4 else "falling"


def _millimetres(text_value: str) -> float | None:
    """A total saved as plain millimetres; none outside the possible range."""
    value = _number(text_value)
    if value is None or not 0 <= value <= value_limits.RAIN_MAX_MM:
        return None
    return value


def rain(text_value: str) -> tuple[float | None, bool]:
    """WMO code table 3590 (RRR): 990 trace, 991-999 tenths of a millimetre."""
    value = _code(text_value)
    if value is None:
        return _millimetres(text_value), False
    if value > 999:
        return None, False
    if value == 990:
        return 0.0, True
    if value > 990:
        return (value - 990) / 10, False
    return float(value), False


def rain_24h_mm(text_value: str) -> float | None:
    """Group 7R24R24R24R24: four digits in tenths of a millimetre, 9999 trace.

    Three digits are an older entry keyed as RRR, as in the month summary SQL; anything
    else is plain millimetres, of which that SQL reads the usual forms (``12`` and ``12.4``).
    """
    if _digits(text_value) and len(text_value) == FOUR_DIGIT_GROUP:
        return 0.0 if text_value == "9999" else int(text_value) / 10
    if _digits(text_value) and len(text_value) == THREE_DIGIT_GROUP:
        return rain(text_value)[0]
    return _millimetres(text_value)


def weather(code: str) -> str | None:
    value = _code(code)
    if value is None:
        return None
    return next((words for codes, words in _WEATHER_RANGES if value in codes), None)


def public_status(state: str) -> Literal["provisional", "accepted", "historical"]:
    """Historical (imported archive) records are official as recorded; the rest of
    the live states that are not accepted are provisional."""
    if state == "accepted":
        return "accepted"
    if state == "historical":
        return "historical"
    return "provisional"


def decode(row: dict[str, Any]) -> PublicObservation:
    workbook = stored_workbook(row["body"])
    status = public_status(row["state"])
    highest = temperature(_value(workbook, "s3_max_temp"))
    lowest = temperature(_value(workbook, "s3_min_temp"))
    temp = temperature(_value(workbook, "air_temp"))
    dew, relative_humidity = dew_point_and_humidity(_value(workbook, "dew_point"), temp)
    stored_humidity = _value(workbook, "relative_humidity")
    percent = _code(stored_humidity)
    if (
        percent is not None
        and len(stored_humidity) <= THREE_DIGIT_GROUP
        and percent <= MAX_PERCENT
    ):
        relative_humidity = percent
    calm, direction, speed_kt = wind(workbook)
    change = _code(_value(workbook, "pressure_change"))
    if change is not None and change > value_limits.PRESSURE_CHANGE_MAX_TENTHS:
        change = None
    amount, trace = rain(_value(workbook, "precip_amount"))
    rain_24h = rain_24h_mm(_value(workbook, "s3_rainfall_24h"))
    oktas = _code(_value(workbook, "total_cloud"))
    gust_kt, gust_mph = gust(workbook)
    base_min, base_max = cloud_base(_value(workbook, "cloud_base"), oktas)
    if _other_type(workbook, "total_cloud"):
        # The sky may have been clear, which has no base.
        base_min = base_max = None
    return PublicObservation(
        station_id=row["station_id"],
        station_name=row["station_name"],
        observed_at=row["observed_at"],
        status=status,
        temperature_c=temp,
        dew_point_c=dew,
        relative_humidity=relative_humidity,
        wind_calm=calm,
        wind_direction_deg=direction,
        wind_direction=compass(direction),
        wind_speed_kt=speed_kt,
        wind_speed_mph=None if speed_kt is None else round(speed_kt * 1.150779),
        msl_pressure_hpa=pressure(_value(workbook, "msl_pressure")),
        pressure_trend=tendency(_value(workbook, "pressure_tendency")),
        pressure_change_hpa=None if change is None else change / 10,
        rain_mm=amount,
        rain_trace=trace,
        rain_period_hours=RAIN_PERIOD_HOURS.get(_value(workbook, "precip_period")),
        rain_24h_mm=rain_24h,
        weather=weather(_value(workbook, "present_wx")),
        cloud_oktas=oktas if oktas is not None and oktas <= 9 else None,
        cloud=CLOUD_WORDS.get(oktas) if oktas is not None else None,
        visibility_km=visibility(workbook),
        wind_gust_kt=gust_kt,
        wind_gust_mph=gust_mph,
        max_temperature_c=highest,
        min_temperature_c=lowest,
        max_temperature_provisional=highest is not None and status == "provisional",
        min_temperature_provisional=lowest is not None and status == "provisional",
        cloud_base_min_m=base_min,
        cloud_base_max_m=base_max,
    )


# The one place that decides which stored rows may be shown, written as a test
# on one row so that a query keeps walking the station-time index and stops at
# the first hit. A row is public when its own state is accepted or historical, or
# it is an imported draft or qc_pending row (its notes start with the import mark).
# "Its own state" is ``superseded_from`` for a row a correction replaced, so an
# approved version stays public until its correction is accepted; a keyed draft,
# a reopened hour (no longer accepted) and a legacy superseded row that remembers
# no earlier state are not shown. And no later version of the same hour (by
# ``created_at``, then ``id``) is public itself or has been decided and reopened
# (``_HIDES``), so a correction takes the hour over once it is accepted and the old
# value does not come back when that correction is reopened. A query names the row ``o``, binds ``:station`` and
# ``:import_mark`` (``IMPORT_NOTE_PREFIX``), and writes ``%PUBLIC_ROW%`` for the test
# and ``%PUBLIC_STATE%`` for the state to show (see ``public_query``).
_OWN_STATE = """CASE WHEN {a}.state = 'superseded'
                 THEN CAST({a}.superseded_from AS text)
                 ELSE CAST({a}.state AS text) END"""
_OWN_NOTES = """COALESCE(
               CASE WHEN jsonb_typeof({a}.body -> 'workbook') = 'object'
                    THEN {a}.body -> 'workbook' -> 'notes'
                    ELSE {a}.body -> 'notes' END #>> '{}', '')"""
# The import mark counts only on a row nobody has corrected into existence: a
# correction (``supersedes_id``) is a person's work, whatever its notes say.
_SHOWN = """(({own} IN ('accepted', 'historical'))
          OR ({own} IN ('draft', 'qc_pending')
              AND {a}.supersedes_id IS NULL
              AND starts_with({notes}, :import_mark)))"""
# A later version also hides the older ones when it was decided once and is open
# again: ``qc_at`` is written by accept, reject and reopen only, never by a save,
# so a draft or qc_pending row that has it was approved or refused before. A value
# that was officially replaced does not come back while its replacement is reopened.
_HIDES = """({shown}
          OR ({own} IN ('draft', 'qc_pending') AND {a}.qc_at IS NOT NULL))"""


def _shown(alias: str) -> str:
    return (_SHOWN.replace("{own}", _OWN_STATE).replace("{notes}", _OWN_NOTES)).replace(
        "{a}", alias
    )


def _hides(alias: str) -> str:
    return (
        _HIDES.replace("{shown}", _shown(alias)).replace("{own}", _OWN_STATE)
    ).replace("{a}", alias)


PUBLIC_STATE = _OWN_STATE.replace("{a}", "o")
OWN_NOTES = _OWN_NOTES.replace("{a}", "o")
_NO_LATER_VERSION = """(%SHOWN_O%
      AND NOT EXISTS (
        SELECT 1 FROM register_observations n
        WHERE n.station_id = o.station_id AND n.kind = o.kind
          AND n.observed_at = o.observed_at
          AND (n.created_at, n.id) > (o.created_at, o.id)
          AND %HIDES_N%))"""
PUBLIC_ROW = _NO_LATER_VERSION.replace("%SHOWN_O%", _shown("o")).replace(
    "%HIDES_N%", _hides("n")
)


def public_query(sql: str) -> TextClause:
    """``sql`` as a query, with these filled in for the row ``o``.

    ``%PUBLIC_ROW%``, ``%PUBLIC_STATE%`` and ``%OWN_NOTES%`` (also inside an older
    entry's nested workbook).
    """
    return text(
        sql.replace("%PUBLIC_ROW%", PUBLIC_ROW)
        .replace("%PUBLIC_STATE%", PUBLIC_STATE)
        .replace("%OWN_NOTES%", OWN_NOTES)
    )


# An hour older than this is no current condition. The bound also keeps the query
# from walking the archive; the page has its notice for "no reading".
LATEST_LOOKBACK = timedelta(days=7)


# /public/current never shows archive data: historical rows are left out of
# the newest reading and of the day's extremes (the month summary keeps them).
async def latest(session: AsyncSession, now: datetime) -> PublicObservation | None:
    result = await session.execute(
        public_query(
            """
            SELECT o.station_id, o.station_name, o.observed_at,
                   %PUBLIC_STATE% AS state, o.body
            FROM register_observations o
            WHERE o.kind = 'SYNOP' AND o.station_id = :station
              AND o.observed_at <= :latest AND o.observed_at >= :oldest
              AND %PUBLIC_ROW%
              AND %PUBLIC_STATE% <> 'historical'
            ORDER BY o.observed_at DESC, o.created_at DESC
            LIMIT 1
            """
        ),
        # A reading timed in the future is a typo; never show it as current.
        {
            "station": MBIA_STATION,
            "import_mark": IMPORT_NOTE_PREFIX,
            "latest": now.astimezone(UTC) + timedelta(minutes=15),
            "oldest": now.astimezone(UTC) - LATEST_LOOKBACK,
        },
    )
    row = result.mappings().first()
    if not row:
        return None
    observation = decode(dict(row))
    day = grenada_day_start(row["observed_at"])
    # An hour of today can be an imported one that nobody has accepted yet, so each
    # value brings its own mark: ``status`` is about the newest hour only.
    (
        (observation.max_temperature_c, observation.max_temperature_provisional),
        (observation.min_temperature_c, observation.min_temperature_provisional),
    ) = await _day_extremes(
        session, day, (row["observed_at"], row["body"], row["state"])
    )
    if not is_todays(row["observed_at"], day, HIGHEST_FROM):
        observation.max_temperature_due_at = day + HIGHEST_FROM
    if not is_todays(row["observed_at"], day, LOWEST_FROM):
        observation.min_temperature_due_at = day + LOWEST_FROM
    return observation


# Grenada keeps Atlantic Standard Time (UTC-4) all year.
GRENADA_OFFSET = timedelta(hours=-4)


def grenada_day_start(at: datetime) -> datetime:
    """UTC instant of local midnight on the Grenada day that contains ``at``."""
    local = at.astimezone(UTC) + GRENADA_OFFSET
    midnight = datetime(local.year, local.month, local.day, tzinfo=UTC)
    return midnight - GRENADA_OFFSET


# The local hour from which a report's highest or lowest is today's. The groups of the
# main hours before it repeat the value of the day before, as the public reports of
# 78958 show, so they must never stand under "today".
HIGHEST_FROM = timedelta(hours=14)
LOWEST_FROM = timedelta(hours=8)
# The report of a main hour can be stored with a time a few minutes before it.
EARLY = timedelta(minutes=15)


def is_todays(at: datetime, day: datetime, first: timedelta) -> bool:
    """Whether the highest or lowest in a report of ``at`` is of the day that starts at
    ``day``; ``first`` is ``HIGHEST_FROM`` or ``LOWEST_FROM``."""
    return at >= day + first - EARLY


async def _day_extremes(
    session: AsyncSession, day: datetime, newest: tuple[datetime, object, str]
) -> tuple[tuple[float | None, bool], tuple[float | None, bool]]:
    """Highest and lowest so far on the Grenada day that starts at ``day``, each with
    whether its hour is provisional.

    ``newest`` is the time, body and state of the reading as the page shows it. It is
    not read again: a correction approved in between would stand beside the old
    temperature.

    Observers key Tx and Tn only at the main hours, so an intermediate reading
    (18:00 local, for example) has none; the day's extremes stay on the page (owner,
    10 Nov 2026). Those of before ``HIGHEST_FROM`` or ``LOWEST_FROM`` are yesterday's
    and are left out. After that the day's air temperatures count too, so the highest
    never falls during the day and is never below the temperature beside it. They do
    not stand in for a Tx or Tn that nobody has read.
    """
    result = await session.execute(
        public_query(
            """
            SELECT o.observed_at, o.body, %PUBLIC_STATE% AS state
            FROM register_observations o
            WHERE o.kind = 'SYNOP' AND o.station_id = :station
              AND o.observed_at >= :start AND o.observed_at < :before
              AND %PUBLIC_ROW%
              AND %PUBLIC_STATE% <> 'historical'
            """
        ),
        {
            "station": MBIA_STATION,
            "import_mark": IMPORT_NOTE_PREFIX,
            "start": day,
            "before": newest[0],
        },
    )
    highest: list[tuple[float, bool]] = []
    lowest: list[tuple[float, bool]] = []
    air: list[tuple[float, bool]] = []
    for at, body, state in [*result.all(), newest]:
        workbook = stored_workbook(body)
        provisional = public_status(state) == "provisional"
        for found, field, first in (
            (highest, "s3_max_temp", HIGHEST_FROM),
            (lowest, "s3_min_temp", LOWEST_FROM),
            (air, "air_temp", timedelta(0)),
        ):
            value = temperature(_value(workbook, field))
            if value is not None and is_todays(at, day, first):
                found.append((value, provisional))
    # Of two equal values the accepted one counts.
    return (
        max(highest + air, key=lambda e: (e[0], not e[1]))
        if highest
        else (None, False),
        min(lowest + air) if lowest else (None, False),
    )


# WMO Guide to Climatological Practices (WMO-No. 100): a rain day has at least
# 0.2 mm in the climatological day. Daily totals come from the 24 h rainfall
# group (RRR, code table 3590) of the section 3 report, one per UTC date.
RAIN_DAY_MM = Decimal("0.2")

# Climpact (ETCCDI) thresholds the GMS index list uses (owner, 1 Nov 2026):
# R10mm heavy rain days and CDD dry days (under 1 mm).
HEAVY_RAIN_MM = Decimal(10)
DRY_DAY_MM = Decimal(1)

_MONTH_SQL = public_query(
    """
    WITH usable AS (
      SELECT o.station_name, o.observed_at, %PUBLIC_STATE% AS state,
             CASE WHEN jsonb_typeof(o.body -> 'workbook') = 'object'
                  THEN o.body -> 'workbook' ELSE o.body END AS wb
      FROM register_observations o
      WHERE o.kind = 'SYNOP' AND o.station_id = :station
        AND o.observed_at >= :start AND o.observed_at < :stop
        AND %PUBLIC_ROW%
    ),
    raw AS (
      SELECT station_name, observed_at, state,
             CASE WHEN jsonb_typeof(wb -> 's3_rainfall_24h') = 'string'
                  THEN btrim(wb ->> 's3_rainfall_24h') END AS rr,
             CASE WHEN jsonb_typeof(wb -> 's3_max_temp') = 'string'
                  THEN btrim(wb ->> 's3_max_temp') END AS tx,
             CASE WHEN jsonb_typeof(wb -> 's3_min_temp') = 'string'
                  THEN btrim(wb ->> 's3_min_temp') END AS tn,
             CASE WHEN jsonb_typeof(wb -> 'air_temp') = 'string'
                  THEN btrim(wb ->> 'air_temp') END AS ta
      FROM usable
    ),
    parsed AS (
      SELECT station_name, observed_at, state,
        CASE WHEN rr ~ '^[0-9]{4}$' THEN
               CASE WHEN rr = '9999' THEN 0 ELSE CAST(rr AS int) / 10.0 END
             WHEN rr ~ '^[0-9]{3}$' THEN
               CASE WHEN CAST(rr AS int) = 990 THEN 0
                    WHEN CAST(rr AS int) > 990 THEN (CAST(rr AS int) - 990) / 10.0
                    ELSE CAST(rr AS int) END
             WHEN rr ~ '^[0-9]{1,2}([.][0-9]{1,6})?$' THEN CAST(rr AS numeric)
        END AS rain,
        CASE WHEN tx ~ '^[01]?[0-9]{3}$' THEN
               CASE WHEN length(tx) = 4 AND left(tx, 1) = '1' THEN -1 ELSE 1 END
               * CAST(right(tx, 3) AS int) / 10.0 END AS tmax,
        CASE WHEN tn ~ '^[01]?[0-9]{3}$' THEN
               CASE WHEN length(tn) = 4 AND left(tn, 1) = '1' THEN -1 ELSE 1 END
               * CAST(right(tn, 3) AS int) / 10.0 END AS tmin,
        CASE WHEN ta ~ '^[01]?[0-9]{3}$' THEN
               CASE WHEN length(ta) = 4 AND left(ta, 1) = '1' THEN -1 ELSE 1 END
               * CAST(right(ta, 3) AS int) / 10.0
             WHEN ta ~ '^-?[0-9]{1,2}[.][0-9]{1,6}$' THEN CAST(ta AS numeric)
        END AS tair
      FROM raw
    ),
    daily AS (
      SELECT CAST(observed_at AT TIME ZONE 'UTC' AS date) AS day, max(rain) AS rain
      FROM parsed
      WHERE rain IS NOT NULL
      GROUP BY CAST(observed_at AT TIME ZONE 'UTC' AS date)
    ),
    extremes AS (
      SELECT observed_at,
             greatest(CASE WHEN observed_at >= :highest_from
                            AND tmax BETWEEN low AND high THEN tmax END,
                      CASE WHEN tair BETWEEN low AND high THEN tair END) AS hi,
             least(CASE WHEN observed_at >= :lowest_from
                         AND tmin BETWEEN low AND high THEN tmin END,
                   CASE WHEN tair BETWEEN low AND high THEN tair END) AS lo
      FROM parsed
      CROSS JOIN (
        SELECT CAST(:coldest AS numeric) AS low, CAST(:hottest AS numeric) AS high
      ) AS possible
    )

    SELECT
      (SELECT count(*) FROM parsed) AS observation_count,
      (SELECT max(observed_at) FROM parsed) AS last_observation_at,
      (SELECT max(station_name) FROM parsed) AS station_name,
      (SELECT bool_or(state NOT IN ('accepted', 'historical')) FROM parsed) AS provisional,
      (SELECT count(*) FROM daily) AS rain_report_days,
      (SELECT sum(rain) FROM daily) AS rainfall_mm,
      (SELECT count(*) FROM daily WHERE rain >= :rain_day) AS rain_days,
      (SELECT count(*) FROM daily WHERE rain >= :heavy_rain) AS heavy_rain_days,
      (SELECT json_agg(json_build_array(day, rain) ORDER BY day) FROM daily)
        AS daily_rain,
      (SELECT max(hi) FROM extremes) AS tmax,
      (SELECT min(observed_at) FROM extremes
         WHERE hi = (SELECT max(hi) FROM extremes)) AS tmax_at,
      (SELECT min(lo) FROM extremes) AS tmin,
      (SELECT min(observed_at) FROM extremes
         WHERE lo = (SELECT min(lo) FROM extremes)) AS tmin_at
    """
)

# The workbook of every usable reading, for wind (decoded in Python with the
# same ``wind`` and ``gust`` the latest-observation card uses).
_WIND_SQL = public_query(
    """
    SELECT o.observed_at,
           CASE WHEN jsonb_typeof(o.body -> 'workbook') = 'object'
                THEN o.body -> 'workbook' ELSE o.body END AS wb
    FROM register_observations o
    WHERE o.kind = 'SYNOP' AND o.station_id = :station
      AND o.observed_at >= :start AND o.observed_at < :stop
      AND %PUBLIC_ROW%
    ORDER BY o.observed_at
    """
)


def dry_spells(
    days: list[tuple[date, Decimal]],
    through: date | None = None,
) -> tuple[int | None, date | None, date | None, int | None]:
    """(longest run, its first and last day, the run up to the latest day).

    A dry day has under 1 mm (Climpact CDD). A day with no 24 h total breaks
    a run: the register cannot say it was dry. None without any daily total.
    ``through`` is the last day of the period: when the latest total is more
    than a day older, the current spell is unknown (None), not still running.
    """
    if not days:
        return None, None, None, None
    best: tuple[int, date | None, date | None] = (0, None, None)
    run = 0
    start: date | None = None
    previous: date | None = None
    for day, rain in days:
        consecutive = previous is not None and day == previous + timedelta(days=1)
        if rain < DRY_DAY_MM:
            if not (run and consecutive):
                run, start = 0, day
            run += 1
            if run > best[0]:
                best = (run, start, day)
        else:
            run = 0
        previous = day
    if (
        through is not None
        and previous is not None
        and previous < through - timedelta(days=1)
    ):
        return best[0], best[1], best[2], None
    return best[0], best[1], best[2], run


def _workbook(value: Any) -> dict[str, Any]:
    """The workbook JSON as a dict, whichever way the driver returns jsonb."""
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except ValueError:
            return {}
    return value if isinstance(value, dict) else {}


COMPASS_8 = ("N", "NE", "E", "SE", "S", "SW", "W", "NW")


def wind_month(
    rows: list[tuple[datetime, dict[str, Any]]],
) -> tuple[float | None, str | None, int | None, datetime | None]:
    """(mean wind in knots, prevailing 8-point direction, top gust, its time).

    Calm readings count as 0 kn in the mean and have no direction.
    """
    speeds: list[int] = []
    directions: dict[str, int] = {}
    top_gust: tuple[int, datetime] | None = None
    for observed_at, workbook in rows:
        calm, direction, speed = wind(workbook)
        if speed is not None:
            speeds.append(speed)
        if not calm and direction is not None:
            point = COMPASS_8[round(direction / 45) % 8]
            directions[point] = directions.get(point, 0) + 1
        gust_kt, _ = gust(workbook)
        if gust_kt is not None and (top_gust is None or gust_kt > top_gust[0]):
            top_gust = (gust_kt, observed_at)
    mean = round(sum(speeds) / len(speeds), 1) if speeds else None
    prevailing = (
        max(directions, key=lambda point: directions[point]) if directions else None
    )
    return (
        mean,
        prevailing,
        top_gust[0] if top_gust else None,
        top_gust[1] if top_gust else None,
    )


def month_bounds(month: str | None, now: datetime) -> tuple[str, datetime, datetime]:
    """(YYYY-MM, UTC start, exclusive end) for ``month`` or the current UTC month."""
    now = now.astimezone(UTC)
    year, number = (
        (now.year, now.month) if month is None else map(int, month.split("-"))
    )
    start = datetime(year, number, 1, tzinfo=UTC)
    stop = start + timedelta(days=calendar.monthrange(year, number)[1])
    return f"{year:04d}-{number:02d}", start, stop


def _tenths(value: Any) -> float | None:
    return None if value is None else round(float(value), 1)


async def month_summary(
    session: AsyncSession, month: str | None, now: datetime
) -> PublicMonthSummary | None:
    label, start, stop = month_bounds(month, now)
    now = now.astimezone(UTC)
    if start > now:
        return None
    # A reading timed in the future is a typo (same guard as ``latest``).
    cutoff = min(stop, now + timedelta(minutes=15))
    window = {
        "station": MBIA_STATION,
        "import_mark": IMPORT_NOTE_PREFIX,
        "start": start,
        "stop": cutoff,
    }
    # The first main hours of a month repeat the extremes of the day before it.
    first_day = grenada_day_start(start + timedelta(hours=12))
    result = await session.execute(
        _MONTH_SQL,
        {
            **window,
            "highest_from": first_day + HIGHEST_FROM - EARLY,
            "lowest_from": first_day + LOWEST_FROM - EARLY,
            "rain_day": RAIN_DAY_MM,
            "heavy_rain": HEAVY_RAIN_MM,
            "coldest": value_limits.TEMPERATURE_MIN_C,
            "hottest": value_limits.TEMPERATURE_MAX_C,
        },
    )
    row = result.mappings().one()
    if not row["observation_count"]:
        return None
    raw_daily = row["daily_rain"]
    if isinstance(raw_daily, str):
        raw_daily = json.loads(raw_daily)
    daily = [
        (date.fromisoformat(str(day)), Decimal(str(rain)))
        for day, rain in raw_daily or []
    ]
    period_end = min(stop, now)
    longest, dry_from, dry_to, current = dry_spells(
        daily, (period_end - timedelta(microseconds=1)).date()
    )
    wind_rows = [
        (r["observed_at"], _workbook(r["wb"]))
        for r in (await session.execute(_WIND_SQL, window)).mappings()
    ]
    mean_wind, prevailing, top_gust, top_gust_at = wind_month(wind_rows)
    rain_known = row["rain_report_days"] > 0
    return PublicMonthSummary(
        station_id=MBIA_STATION,
        station_name=row["station_name"],
        month=label,
        period_start=start,
        period_end=period_end,
        last_observation_at=row["last_observation_at"],
        observation_count=row["observation_count"],
        # The day under way counts; a finished month has no day after its last.
        days_elapsed=min((period_end - start).days + 1, (stop - start).days),
        rain_report_days=row["rain_report_days"],
        rainfall_mm=_tenths(row["rainfall_mm"]) if rain_known else None,
        rain_days=row["rain_days"] if rain_known else None,
        rain_day_threshold_mm=float(RAIN_DAY_MM),
        heavy_rain_days=row["heavy_rain_days"] if rain_known else None,
        heavy_rain_threshold_mm=float(HEAVY_RAIN_MM),
        longest_dry_spell_days=longest,
        longest_dry_spell_start=dry_from,
        longest_dry_spell_end=dry_to,
        current_dry_spell_days=current,
        dry_day_threshold_mm=float(DRY_DAY_MM),
        mean_wind_kt=mean_wind,
        prevailing_wind_direction=prevailing,
        max_gust_kt=top_gust,
        max_gust_at=top_gust_at,
        max_temperature_c=_tenths(row["tmax"]),
        max_temperature_at=row["tmax_at"] if row["tmax"] is not None else None,
        min_temperature_c=_tenths(row["tmin"]),
        min_temperature_at=row["tmin_at"] if row["tmin"] is not None else None,
        provisional=bool(row["provisional"]),
    )
