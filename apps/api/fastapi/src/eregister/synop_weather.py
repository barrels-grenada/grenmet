"""Weather, pressure and cross-field checks of the SYNOP rules.

Split out of ``rules``, which applies them (docs/api/eregister-reference.md).
Pure: no I/O.
"""

import re

from . import derive, value_limits
from .code_tables import FOUR_DIGIT_GROUP, THREE_DIGIT_GROUP
from .synop_checker import (
    CHANGING_TENDENCY,
    CUMULONIMBUS,
    CUMULONIMBUS_CL,
    FOG_AT_STATION,
    FOG_VISIBILITY_M,
    HUMIDITY_SIGN,
    LAYERS,
    MAIN_HOURS,
    MAX_PERCENT,
    MIST_WW,
    PRECIPITATION_PAST_WEATHER,
    PRECIPITATION_PERIOD_HOURS,
    PRECIPITATION_WW,
    RECENT_PRECIPITATION_WW,
    STEADY_TENDENCY,
    THREE_HOURLY_REPORTS,
    THUNDERSTORM_WW,
    _Checker,
    _to_int,
    _visibility_metres,
)

# The group 909Rtdc (timing and duration of rain) among other groups.
_GROUP_909 = re.compile(r"(?<!\S)909[0-9]{2}(?!\S)")


def _check_pressure_and_weather(
    c: _Checker,
) -> tuple[float | None, float | None]:
    # Station pressure may be well below sea level pressure at elevated sites.
    station = c.pressure("station_pressure", "Station pressure", 500, 1085.7)
    sea_level = c.pressure("msl_pressure", "MSL pressure")
    if sea_level is not None and station is None:
        c.add(
            "station_pressure",
            "missing_station_pressure",
            "The station pressure is missing. A report that gives the sea-level "
            "pressure also gives the station pressure (B/C1.3.1.1); key the "
            "barometer reading and it is worked out.",
            "warning",
        )
    tendency = c.integer("pressure_tendency", "Pressure tendency a", 0, 8, width=1)
    change = c.raw("pressure_change")
    amount: int | None = None
    if c.present("pressure_change"):
        if (
            not (change.isascii() and change.isdecimal())
            or len(change) != THREE_DIGIT_GROUP
        ):
            c.add(
                "pressure_change",
                "invalid_format",
                "Pressure change ppp must be three digits in tenths of hPa.",
            )
        else:
            amount = int(change)
    _check_tendency(c, tendency, amount)
    ww = c.integer("present_wx", "Present weather ww", 0, 99, width=2)
    w1 = c.integer("past_wx_1", "Past weather W1", 0, 9, width=1)
    w2 = c.integer("past_wx_2", "Past weather W2", 0, 9, width=1)
    if w1 is not None and w2 is not None and w1 < w2:
        c.add(
            "past_wx_1",
            "past_weather_order",
            "W1 carries the higher code figure (more significant weather); "
            "W2 the lower (B/C1.4.6).",
            "warning",
        )
    _check_weather_indicator(c, ww, w1, w2)
    return station, sea_level


def _check_tendency(c: _Checker, tendency: int | None, amount: int | None) -> None:
    """Code table 0200: a states the characteristic, ppp the 3 h change (tenths hPa)."""
    if tendency is None or amount is None:
        if (tendency is None) != (amount is None) and (
            c.present("pressure_tendency") or c.present("pressure_change")
        ):
            c.add(
                "pressure_change" if tendency is not None else "pressure_tendency",
                "missing_group",
                "Group 5appp needs both the tendency a and the change ppp.",
                "warning",
            )
        return
    if tendency == STEADY_TENDENCY and amount != 0:
        c.add(
            "pressure_change",
            "tendency_mismatch",
            "Tendency 4 (steady) means the 3 h change ppp is 000.",
        )
    elif tendency in CHANGING_TENDENCY and amount == 0:
        c.add(
            "pressure_change",
            "tendency_mismatch",
            f"Tendency {tendency} means pressure is now "
            + ("higher" if tendency < STEADY_TENDENCY else "lower")
            + " than 3 h ago; ppp cannot be 000.",
        )


def _check_weather_indicator(
    c: _Checker, ww: int | None, w1: int | None, w2: int | None
) -> None:
    """Code table 1860 ix: groups 7wwW1W2 included (1, 4, 7) or omitted (2, 3, 5, 6)."""
    ix = c.raw("station_wx_indicator")
    reported = any(v is not None for v in (ww, w1, w2))
    if ix in ("2", "3", "5", "6") and reported:
        c.add(
            "present_wx",
            "indicator_conflict",
            f"ix={ix} means group 7wwW1W2 is omitted; clear it or set ix to 1, 4 or 7 "
            "(Code table 1860).",
        )
    elif ix in ("1", "4", "7") and not reported:
        c.add(
            "present_wx",
            "missing_group",
            f"ix={ix} means group 7wwW1W2 is included.",
            "warning",
        )


def _decode_dew_point(
    c: _Checker, air: float | None, *, calculated: bool
) -> tuple[float | None, int | None]:
    """Group 2: dew point snTTT, or sign 9 for relative humidity (2 9UUU).

    A station that reports humidity instead of a dew point keys 9UUU (Code table 3845
    sign 9). The humidity is returned as it is, and the dew point is calculated from it
    and the air temperature, so the report still validates and decodes.
    ``calculated``: the group comes from the dry and wet bulb, so a refusal names them.
    """
    value = c.raw("dew_point")
    if not (
        c.present("dew_point")
        and (value.isascii() and value.isdecimal())
        and len(value) == FOUR_DIGIT_GROUP
        and value[0] == HUMIDITY_SIGN
    ):
        source = " (from the dry and wet bulb)" if calculated else ""
        return c.signed_tenths("dew_point", f"Dew point{source}"), None
    percent = int(value[1:])
    if percent > MAX_PERCENT:
        c.add(
            "dew_point",
            "out_of_range",
            "Relative humidity in group 2 (sign 9) must be 0 to 100 per cent.",
        )
        return None, None
    if air is None or percent == 0:
        return None, percent
    dew = derive.dew_point_from_humidity(air, percent)
    problem = value_limits.temperature_problem("Dew point", dew)
    if problem:
        c.add(
            "dew_point",
            "out_of_range",
            f"Relative humidity {percent} per cent is too low for this air "
            f"temperature. {problem}",
        )
        return None, percent
    return dew, percent


def _check_fog_visibility(c: _Checker, visibility_code: int | None) -> None:
    """Present weather against the visibility (WMO-No. 306 Vol I.1, 12.2.6.4)."""
    ww = _to_int(c.raw("present_wx"))
    if visibility_code is None or ww is None:
        return
    metres = _visibility_metres(visibility_code)
    if ww in FOG_AT_STATION and metres >= FOG_VISIBILITY_M:
        c.add(
            "present_wx",
            "fog_visibility",
            f"ww={ww:02d} is fog at the station; visibility must be below 1000 m "
            "(VV 00 to 09 or 90 to 93), 12.2.6.4.13.",
            "warning",
        )
    elif ww == MIST_WW and metres < FOG_VISIBILITY_M:
        c.add(
            "present_wx",
            "mist_visibility",
            "ww=10 (mist) needs a visibility of 1000 m or more; below that, "
            "report fog (12.2.6.4.6).",
            "warning",
        )


def _precipitation_hours(c: _Checker) -> int | None:
    return PRECIPITATION_PERIOD_HOURS.get(_to_int(c.raw("precip_period")) or 0)


def past_weather_hours(hour: int | None) -> int | None:
    """Hours covered by W1 and W2 (12.2.6.6.1): 6 at main hours, 3 at 03, 09, 15, 21."""
    if hour is None:
        return None
    if hour in MAIN_HOURS:
        return 6
    return 3 if hour in THREE_HOURLY_REPORTS else 1


def _check_rain_groups(c: _Checker) -> None:
    """FM 12 sections 12.2.5 and 12.4.8, tables 1819, 3590 and 4019."""
    indicator = c.raw("precip_indicator")
    if indicator == "0" and c.present("precip_amount"):
        c.add(
            "precip_indicator",
            "dual_rainfall_unverified",
            "iR=0 requires 6RRRtR in both sections 1 and 3. This register "
            "encodes only one amount and period. Verify both groups before issue.",
            "warning",
        )
    if c.present("precip_period") and not c.present("precip_amount"):
        c.add(
            "precip_period",
            "period_without_amount",
            "The period tR has no RRR amount and will be omitted. Check columns 23 and 24.",
            "warning",
        )
    # 909 has its own cell, and older entries hold it among the special phenomena.
    timing = "s3_group_909"
    if not c.present(timing) and _GROUP_909.search(c.raw("s3_special_phenomena")):
        timing = "s3_special_phenomena"
    if c.raw("precip_amount") == "000" and c.present(timing):
        c.add(
            timing,
            "timing_with_zero_rain",
            "909 gives precipitation timing but RRR is zero. Check the period "
            "and whether trace (990) was observed.",
            "warning",
        )


def _check_weather_links(
    c: _Checker, total: int | None, hour: int | None, precipitation: float | None
) -> None:
    """Links between ww, W1W2, cloud and rain that keying slips break (12.2.6.4, 12.2.6.6)."""
    _check_rain_groups(c)
    ww = _to_int(c.raw("present_wx"))
    w1 = _to_int(c.raw("past_wx_1"))
    w2 = _to_int(c.raw("past_wx_2"))
    if ww is not None and ww in PRECIPITATION_WW and total == 0:
        c.add(
            "present_wx",
            "precipitation_without_cloud",
            f"ww={ww:02d} is precipitation or thunderstorm but total cloud N is 0 "
            "(clear sky).",
            "warning",
        )
    layer_forms = {_to_int(c.raw(f"s3_layer{n}_form")) for n in LAYERS}
    cloud_low = _to_int(c.raw("low_cloud_type"))
    if (
        ww in THUNDERSTORM_WW
        and cloud_low is not None
        and cloud_low not in CUMULONIMBUS_CL
        and CUMULONIMBUS not in layer_forms
    ):
        c.add(
            "present_wx",
            "thunderstorm_without_cb",
            f"ww={ww:02d} is a thunderstorm but no cumulonimbus is reported "
            "(CL 3 or 9, or a layer of type 9).",
            "warning",
        )
    shown = (ww in RECENT_PRECIPITATION_WW) or any(
        w in PRECIPITATION_PAST_WEATHER for w in (w1, w2) if w is not None
    )
    covered = past_weather_hours(hour)
    period = _precipitation_hours(c)
    if (
        precipitation is not None
        and precipitation > 0
        and not shown
        and covered is not None
        and period is not None
        and period <= covered
    ):
        c.add(
            "present_wx",
            "rain_without_weather",
            "Rain is recorded in the last "
            f"{period} h (6RRRtR) but ww and W1W2 show no precipitation; check them.",
            "warning",
        )
    if w1 is not None and w2 is None and c.present("past_wx_1"):
        c.add(
            "past_wx_2",
            "past_weather_second_missing",
            "W2 is empty: when only one past-weather type occurred, the same figure is "
            "reported in both W1 and W2 (12.2.6.6.5).",
            "warning",
        )
