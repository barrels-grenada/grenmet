"""The text form of a warning, written from its structured record (Annex 3 App. 6).

``TGPY AD WRNG 2 VALID 101200/101600 TS OBS WIND 090/25KT GUST 40KT INTSF``

The record is the source: nothing parses this text back. A cancellation renders
``TGPY AD WRNG 3 VALID 101200/101600 CNL AD WRNG 2 101200/101600``.
"""

from datetime import datetime

from .models import AviationWarning, Phenomenon, Trend, WarningKind

PHENOMENON_CODE: dict[str, str] = {
    Phenomenon.THUNDERSTORM.value: "TS",
    Phenomenon.HAIL.value: "GR",
    Phenomenon.HEAVY_RAIN.value: "HVY RA",
    Phenomenon.TROPICAL_CYCLONE.value: "TC",
    Phenomenon.STRONG_SURFACE_WIND.value: "SFC WIND",
    Phenomenon.GUSTS.value: "SFC GUST",
    Phenomenon.SQUALL.value: "SQ",
    Phenomenon.SANDSTORM.value: "SS",
    Phenomenon.DUSTSTORM.value: "DS",
    Phenomenon.FREEZING_PRECIPITATION.value: "FZRA",
    Phenomenon.SNOW.value: "SN",
    Phenomenon.FROST.value: "FROST",
    Phenomenon.WIND_SHEAR.value: "WS",
}
TREND_CODE: dict[str, str] = {
    Trend.INTENSIFYING.value: "INTSF",
    Trend.WEAKENING.value: "WKN",
    Trend.NO_CHANGE.value: "NC",
}


def _group(moment: datetime) -> str:
    return moment.strftime("%d%H%M")


def _label(warning: AviationWarning) -> str:
    return "WS" if warning.kind == WarningKind.WIND_SHEAR.value else "AD"


def _validity(warning: AviationWarning) -> str:
    return f"{_group(warning.valid_from)}/{_group(warning.valid_to)}"


def _heading(warning: AviationWarning, sequence: int | None) -> str:
    number = f" {sequence}" if sequence is not None else ""
    return (
        f"{warning.aerodrome} {_label(warning)} WRNG{number} VALID {_validity(warning)}"
    )


def render_warning(warning: AviationWarning) -> str:
    """The warning as it is (or would be) issued; ``sequence`` is empty on a draft."""
    parts = [_heading(warning, warning.sequence)]
    if warning.kind == WarningKind.WIND_SHEAR.value:
        parts.append("OBS" if warning.observed else "FCST")
        parts.append("WS")
        if warning.runway:
            parts.append(f"RWY {warning.runway}")
    else:
        parts.append(PHENOMENON_CODE[warning.phenomenon])
        parts.append("OBS" if warning.observed else "FCST")
    if warning.wind_speed_kt is not None:
        direction = (
            f"{warning.wind_direction_deg:03d}/"
            if warning.wind_direction_deg is not None
            else ""
        )
        parts.append(f"WIND {direction}{warning.wind_speed_kt:02d}KT")
    if warning.gust_kt is not None:
        parts.append(f"GUST {warning.gust_kt:02d}KT")
    parts.append(trend_and_remarks(warning))
    return " ".join(parts)


def trend_and_remarks(warning: AviationWarning) -> str:
    parts = [TREND_CODE[warning.trend]]
    if warning.remarks:
        parts.append(f"RMK {warning.remarks.upper()}")
    return " ".join(parts)


def render_cancellation(warning: AviationWarning) -> str:
    """The cancellation message, numbered on its own and naming the warning it ends."""
    return (
        f"{_heading(warning, warning.cancel_sequence)} CNL {_label(warning)} WRNG "
        f"{warning.sequence} {_validity(warning)}"
    )
