"""Constants, code figures and the field parser of the SYNOP rules.

Split out of ``rules``, which applies them (docs/api/eregister-reference.md).
Pure: no I/O.
"""

from collections.abc import Collection
from typing import Literal

from . import value_limits
from .code_tables import FOUR_DIGIT_GROUP, THREE_DIGIT_GROUP, TWO_DIGIT_GROUP
from .schemas import SynopValidationIssue, SynopWorkbook

Severity = Literal["error", "warning"]

KNOT_MS = 0.514444
KELVIN = 273.15
IDENTIFICATION = ("report_type", "day", "time_utc", "station_id", "wind_indicator")
# Time marks on the instrument charts are bookkeeping, not observed values.
TIME_MARKS = (
    "time_mark_anemograph",
    "time_mark_barograph",
    "time_mark_rain_recorder",
    "time_mark_thermohygrograph",
)
NOT_DATA = (
    *IDENTIFICATION,
    "s3_remarks",
    "metar_text",
    "notes",
    "observer_initials",
    *TIME_MARKS,
)
# Cb layers (form 9) are reported in addition to the three non-Cb layers (B/C1.4.5.1.1).
CUMULONIMBUS = 9
MAX_NON_CB_LAYERS = 3
MAX_LAYERS = 4
LAYERS = (1, 2, 3, 4)
UNUSED_HEIGHT_CODES = range(51, 56)
PRECIP_TRACE = 990
RAIN_24H_TRACE = 9999
OBSCURED = 9
# Code table 4377 for VV 90..99, metres (lower bound of each class).
# B/C1.4.2.2.2: >70 km converted from TAC is carried as 81 900 m in BUFR.
VISIBILITY_OVER_70KM_M = 81900
UNUSED_VISIBILITY_CODES = range(51, 56)
VISIBILITY_90_99 = (0, 50, 200, 500, 1000, 2000, 4000, 10000, 20000, 50000)
WIND_VARIABLE = 99
WIND_FFF_MIN = 99
DAYS_IN_MONTH_MAX = 31
BAROMETER_REFERENCE_CODE = 5000
STEADY_TENDENCY = 4
# Code table 0200: a = 1 to 3 pressure now higher, 6 to 8 now lower than 3 h ago, so
# ppp cannot be 000; 4 is steady; 0 and 5 allow "the same".
CHANGING_TENDENCY = (1, 2, 3, 6, 7, 8)
# ww 42 to 49 is fog at the station (visibility under 1000 m, 12.2.6.4.13); 40 and 41
# are fog at a distance or in patches, where the visibility at the station can be higher.
FOG_AT_STATION = range(42, 50)
FOG_VISIBILITY_M = 1000
# Code table 3845 sign digit 9: group 2 carries relative humidity (2 9UUU).
HUMIDITY_SIGN = "9"
# Code table 4677 ww used by the cross-checks (WMO-No. 306 Vol I.1, 12.2.6.4).
MIST_WW = 10
PRECIPITATION_WW = (*range(50, 70), *range(80, 100))
THUNDERSTORM_WW = (17, *range(95, 100))
# ww 20 to 27 and 29: precipitation or thunder during the past hour; 50 to 99 now.
RECENT_PRECIPITATION_WW = (*range(20, 28), 29, *range(50, 100))
# CL 3 and 9 are cumulonimbus (Code table 0513).
CUMULONIMBUS_CL = (3, 9)
# Code table 4561: W1 and W2 5 drizzle, 6 rain, 7 snow, 8 showers, 9 thunderstorm.
PRECIPITATION_PAST_WEATHER = range(5, 10)
# Code table 4019: hours covered by the precipitation reference period tR.
PRECIPITATION_PERIOD_HOURS = {1: 6, 2: 12, 3: 18, 4: 24, 5: 1, 6: 2, 7: 3, 8: 9, 9: 15}
THREE_HOURLY_REPORTS = (3, 9, 15, 21)
# 12.4.10.1: the first reported layer any amount (index 0), the second (index 1) three
# oktas or more, the third (index 2) five or more.
LAYER_MINIMUM_OKTAS = {1: 3, 2: 5}
MAX_PERCENT = 100
STATION_ID_DIGITS = 5
SYNOP_NOON_HOUR = 12
# Code table 4377 (VV) class boundaries: 00..50 are 100 m steps, 51..55 unused,
# 56..80 are 1 km steps from 6 km (code - 50), 81..88 are 5 km steps from 35 km,
# 89 is over 70 km.
VISIBILITY_100M_MAX = 50
VISIBILITY_1KM_MAX = 80
VISIBILITY_5KM_MAX = 88
VISIBILITY_OVER_70KM_CODE = 89
# Reporting hours at station 78958 (owner decisions, 2026-10-23). All 24 hours are
# observed and keyed by hand. Maximum and minimum temperature (1snTxTxTx,
# 2snTnTnTn) are reported every 6 hours, 24 h rainfall at 12 UTC and the rainfall
# group 6RRRtR at every main hour. Missing groups advise only.
MAIN_HOURS = (0, 6, 12, 18)
TXTN_REPORT_HOURS = MAIN_HOURS
# The stations that report the 24 h pressure change (groups 58 and 59), and when. At
# 78958 it is every 3 hours (owner decision, 2026-12-22, in place of the one of
# 2026-10-23 for 5appp): the station does not report the 3-hour tendency group 5appp,
# so that group is checked when keyed and never asked for. A rule for each station,
# not for all of them: another station gets no note until it is named here.
PRESSURE_CHANGE_24H_HOURS = {"78958": (0, 3, 6, 9, 12, 15, 18, 21)}
RAINFALL_REPORT_HOURS = MAIN_HOURS
RAINFALL_24H_REPORT_HOURS = (SYNOP_NOON_HOUR,)
# The station does not report the daily sunshine group 55SSS (decoded if keyed).
SUNSHINE_MAX_TENTHS = 240
SUNSHINE_DIGITS = 3
# Groups 58P24P24P24 (rise or zero) and 59P24P24P24 (fall), tenths of hPa. The
# keyed field is j1 (8 rise or zero, 9 fall) then P24P24P24: the printed 5 and
# the keyed j1 read 58 or 59 (WMO-No. 306 FM 12; paper register columns 43-44).
PRESSURE_24H_RISE_SIGN = "8"
PRESSURE_24H_FALL_SIGN = "9"
# Rows keyed briefly with 0 (rise) or 1 (fall) are still read, with a warning.
PRESSURE_24H_LEGACY_SIGNS = {"0": PRESSURE_24H_RISE_SIGN, "1": PRESSURE_24H_FALL_SIGN}
# A 24 h pressure change beyond 40 hPa is unheard of away from a tropical
# cyclone core: probably a keying slip.
PRESSURE_24H_PLAUSIBLE_TENTHS = 400
# Group 3Ejjj: E is the state of the ground without snow or ice (Code table
# 0901, 0-9). Frozen ground (4) and glaze (5) are implausible in a warm air mass.
GROUND_FROZEN_MAX_AIR_STATES = (4, 5)
GROUND_FROZEN_MAX_AIR_C = 5.0
GROUND_JJJ_DIGITS = 3
# Group 9SpSpspsp supplementary groups: 910ff / 911ff gust, 960ww weather.
SUPPLEMENTARY_DIGITS = 5
SUPPLEMENTARY_GUST_CODES = {"10": "910ff", "11": "911ff"}
SUPPLEMENTARY_WEATHER_CODE = "60"
# Code table 3778, deciles 00 to 19 (WMO-No. 306 Vol I.1). Time groups point at the
# weather group they describe: 900, 901 and 905 at ww in 7wwW1W2, 902, 904, 906 and 907
# at the 9-group that follows, 903 at the 9-group that precedes.
TIME_GROUPS_FOR_WW = ("00", "01", "05")
TIME_GROUPS_FOR_NEXT = ("02", "04", "06", "07")
TIME_GROUP_FOR_PREVIOUS = "03"
SUPPLEMENTARY_NOT_USED = "08"
SUPPLEMENTARY_PRECIPITATION = "09"
# 910 to 914 give a wind speed ff; at 99 or more a 00fff group follows (note 1).
WIND_SPEED_GROUPS = ("10", "11", "12", "13", "14")
SUPPLEMENTARY_MAX_MEAN = "12"
SUPPLEMENTARY_MIN_MEAN = "14"
SUPPLEMENTARY_DIRECTION = "15"
# Repeating these makes no sense; 913 and 915 are repeated to report a wind change
# (note 3) and time groups repeat before each phenomenon.
NON_REPEATING_SUPPLEMENTARY = ("09", "10", "11", "12", "14")
# Code table 3552 Rt 1 to 9 and Code table 0833 dc 0 to 7 or 9 (8 is not used).
PRECIPITATION_TIME_CODES = "123456789"
PRECIPITATION_DURATION_CODES = "01234567" + "9"
WIDE_SPEED_PREFIX = "00"
WIND_DIRECTION_MAX_TENS = 36
# Paper column 17, barometer as read (hPa): the whole range a barometer can show.
BAROMETER_READING_MIN_HPA = 500.0
BAROMETER_READING_MAX_HPA = 1100.0


class _Checker:
    def __init__(self, workbook: SynopWorkbook, station_id: str | None = None) -> None:
        self.workbook = workbook
        self.issues: list[SynopValidationIssue] = []
        #: The station the observation is saved for, else the one in the workbook.
        self.station_id = (station_id or workbook.station_id or "").strip()

    def raw(self, field: str) -> str:
        return (getattr(self.workbook, field) or "").strip()

    def add(
        self, field: str, code: str, message: str, severity: Severity = "error"
    ) -> None:
        self.issues.append(
            SynopValidationIssue(
                field=field, code=code, message=message, severity=severity
            )
        )

    def present(self, field: str) -> bool:
        value = self.raw(field)
        return value != "" and set(value) != {"/"}

    def integer(
        self,
        field: str,
        label: str,
        low: int,
        high: int,
        *,
        width: int,
        extra: Collection[int] = (),
    ) -> int | None:
        """Parse a fixed-width digit group; blank and slashes decode to missing."""
        value = self.raw(field)
        if not self.present(field):
            return None
        if not (value.isascii() and value.isdecimal()):
            self.add(field, "not_integer", f"{label} must be numeric.")
            return None
        if len(value) != width:
            self.add(
                field,
                "wrong_length",
                f"{label} must be {width} digit{'s' if width > 1 else ''}.",
            )
            return None
        number = int(value)
        if not (low <= number <= high or number in extra):
            self.add(
                field, "out_of_range", f"{label} must be between {low} and {high}."
            )
            return None
        return number

    def wind_speed(self, field: str, label: str) -> int | None:
        """Parse ff (two digits) or fff (three digits, 99 or more; group 00fff)."""
        value = self.raw(field)
        if not self.present(field):
            return None
        if not (value.isascii() and value.isdecimal()) or len(value) not in (
            TWO_DIGIT_GROUP,
            THREE_DIGIT_GROUP,
        ):
            self.add(
                field,
                "wrong_length"
                if (value.isascii() and value.isdecimal())
                else "not_integer",
                f"{label} must be two digits, or three digits from 099 (group 00fff).",
            )
            return None
        number = int(value)
        if len(value) == THREE_DIGIT_GROUP and number < WIND_FFF_MIN:
            self.add(
                field,
                "wrong_length",
                f"{label} below 99 is two digits; three digits (00fff) start at 099.",
            )
            return None
        if number == WIND_FFF_MIN and len(value) == TWO_DIGIT_GROUP:
            self.add(
                field,
                "speed_needs_fff",
                f"{label} 99 means 99 or more: key the full speed as three digits "
                "(group 00fff) when known.",
                "warning",
            )
        problem = value_limits.wind_problem(label, number, self.raw("wind_indicator"))
        if problem:
            self.add(field, "out_of_range", problem)
            return None
        return number

    def percent(self, field: str, label: str) -> int | None:
        """Parse a one to three digit whole percentage (UUU), 0 to 100."""
        value = self.raw(field)
        if not self.present(field):
            return None
        if (
            not (value.isascii() and value.isdecimal())
            or len(value) > THREE_DIGIT_GROUP
        ):
            self.add(field, "invalid_format", f"{label} must be 0 to 100 per cent.")
            return None
        number = int(value)
        if number > MAX_PERCENT:
            self.add(field, "out_of_range", f"{label} must be between 0 and 100.")
            return None
        return number

    def signed_tenths(self, field: str, label: str) -> float | None:
        """Decode TTT (positive) or snTTT (sn 0 positive, 1 negative) to degrees C."""
        value = self.raw(field)
        if not self.present(field):
            return None
        if not (value.isascii() and value.isdecimal()) or len(value) not in (
            THREE_DIGIT_GROUP,
            FOUR_DIGIT_GROUP,
        ):
            self.add(
                field,
                "invalid_format",
                f"{label} must be TTT or snTTT in tenths of a degree (e.g. 254 or 1034).",
            )
            return None
        sign = 1
        if len(value) == FOUR_DIGIT_GROUP:
            if value[0] not in "01":
                self.add(field, "invalid_sign", f"{label} sign digit must be 0 or 1.")
                return None
            sign = -1 if value[0] == "1" else 1
        degrees = sign * int(value[-3:]) / 10
        if sign == -1 and int(value[-3:]) == 0:
            self.add(
                field,
                "negative_zero",
                f"{label}: 0.0 is coded with sign 0 (e.g. 0000), never 1000.",
                "warning",
            )
        problem = value_limits.temperature_problem(label, degrees)
        if problem:
            self.add(field, "out_of_range", problem)
            return None
        return degrees

    def pressure(
        self, field: str, label: str, low: float = 870, high: float = 1085.7
    ) -> float | None:
        """Decode a four-digit tenths-of-hPa group with the thousands omitted."""
        value = self.raw(field)
        if not self.present(field):
            return None
        if (
            not (value.isascii() and value.isdecimal())
            or len(value) != FOUR_DIGIT_GROUP
        ):
            self.add(
                field,
                "invalid_format",
                f"{label} must be four digits in tenths of hPa.",
            )
            return None
        group = int(value)
        hpa = group / 10 + (0 if group >= BAROMETER_REFERENCE_CODE else 1000)
        if not low <= hpa <= high:
            self.add(
                field,
                "out_of_range",
                f"{label} must be between {low:g} and {high:g} hPa.",
            )
            return None
        return hpa


def _visibility_metres(code: int) -> float:
    if code <= VISIBILITY_100M_MAX:
        return code * 100
    if code <= VISIBILITY_1KM_MAX:
        return (code - 50) * 1000
    if code <= VISIBILITY_5KM_MAX:
        return (30 + (code - 80) * 5) * 1000
    if code == VISIBILITY_OVER_70KM_CODE:
        return VISIBILITY_OVER_70KM_M
    return VISIBILITY_90_99[code - 90]


def _to_int(value: str) -> int | None:
    return int(value) if (value.isascii() and value.isdecimal()) else None


def _utc(hour: int | None) -> str:
    """'12 UTC' for an hour, for messages (every caller has checked the hour)."""
    return "this" if hour is None else f"{hour:02d} UTC"
