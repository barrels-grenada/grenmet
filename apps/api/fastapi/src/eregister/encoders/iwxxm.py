"""IWXXM 2025-2 METAR and SPECI for a register observation (the eRegister encoder).

The XML is built from the decoded values of the coded SYNOP (``rules.validate_synop``
and ``metar.expected``), not by re-parsing a TAC. The shared helpers, the XSD and
Schematron check and the stored record are in the platform module ``src/iwxxm``
(``document``); this file only adds what needs the SYNOP workbook, so ``src/iwxxm``
imports nothing from eregister.

Storage contract (the register's ``iwxxm`` column): see ``src.iwxxm.document.stored_record``.
Gaps are never dropped silently: an element that cannot be encoded is written as a
nil with a reason, and the gap is listed in ``errors``. Nothing here sends anything.
"""

import logging
import xml.etree.ElementTree as ET
from datetime import UTC, datetime
from typing import Any, Literal

from src.iwxxm import aerodromes
from src.iwxxm.document import (
    CAVOK_VISIBILITY_M,
    CLOUD_AMOUNT_CODES,
    CUMULONIMBUS_CODE,
    FEET,
    GML_NAMESPACE,
    IWXXM_NAMESPACE,
    IWXXM_VERSION,
    KNOTS,
    NIL_MISSING,
    NIL_NOTHING,
    NIL_UNKNOWN,
    PRESENT_WEATHER,
    PRESENT_WEATHER_CODES,
    SCHEMA_LOCATION,
    XSI_NAMESPACE,
    Encoded,
    add_nil,
    aerodrome_element,
    child,
    gml_uuid,
    qname,
    set_href,
    stored_record,
    time_instant,
)

from .. import metar
from ..schemas import SynopDecoded, SynopWorkbook

logger = logging.getLogger(__name__)

ReportKind = Literal["METAR", "SPECI"]
NO_SIGNIFICANT_WEATHER = range(0, 4)  # ww 00 to 03: nothing to report


def _celsius(kelvin: float | None) -> str | None:
    return None if kelvin is None else f"{round(kelvin - 273.15, 1):.1f}"


def _ww(workbook: SynopWorkbook) -> int | None:
    text = (workbook.present_wx or "").strip()
    return int(text) if text.isdigit() else None


def _visibility_metres(want: metar.Expected) -> int | None:
    return want.visibility[0] if want.visibility else None


def _surface_wind(parent: ET.Element, want: metar.Expected, gaps: list[str]) -> None:
    if want.wind is None or want.wind_knots is None:
        add_nil(parent, IWXXM_NAMESPACE, "surfaceWind", NIL_MISSING)
        gaps.append("wind not reported (direction or speed missing)")
        return
    holder = child(parent, IWXXM_NAMESPACE, "surfaceWind")
    wind = child(
        holder,
        IWXXM_NAMESPACE,
        "AerodromeSurfaceWind",
        variableWindDirection="true" if want.wind_variable else "false",
    )
    if not want.wind_variable and want.wind_direction is not None:
        child(
            wind,
            IWXXM_NAMESPACE,
            "meanWindDirection",
            str(want.wind_direction),
            uom="deg",
        )
    child(wind, IWXXM_NAMESPACE, "meanWindSpeed", str(want.wind_knots), uom=KNOTS)
    if want.gust is not None:
        child(wind, IWXXM_NAMESPACE, "windGustSpeed", str(want.gust), uom=KNOTS)


def _visibility(parent: ET.Element, metres: int | None, gaps: list[str]) -> None:
    if metres is None:
        add_nil(parent, IWXXM_NAMESPACE, "visibility", NIL_MISSING)
        gaps.append("visibility not reported")
        return
    holder = child(parent, IWXXM_NAMESPACE, "visibility")
    horizontal = child(holder, IWXXM_NAMESPACE, "AerodromeHorizontalVisibility")
    above = metres >= CAVOK_VISIBILITY_M
    child(
        horizontal,
        IWXXM_NAMESPACE,
        "prevailingVisibility",
        "10000" if above else str(metres),
        uom="m",
    )
    if above:
        child(horizontal, IWXXM_NAMESPACE, "prevailingVisibilityOperator", "ABOVE")


def _weather_token(ww: int | None, gaps: list[str]) -> str | None:
    if ww is None or ww in NO_SIGNIFICANT_WEATHER:
        return None
    token = PRESENT_WEATHER.get(ww)
    if token is None:
        gaps.append(f"present weather ww {ww:02d} has no METAR mapping yet")
    return token


def _cloud(parent: ET.Element, want: metar.Expected, gaps: list[str]) -> None:
    if want.obscured is not None:
        holder = child(parent, IWXXM_NAMESPACE, "cloud")
        aerodrome_cloud = child(holder, IWXXM_NAMESPACE, "AerodromeCloud")
        if want.obscured:
            child(
                aerodrome_cloud,
                IWXXM_NAMESPACE,
                "verticalVisibility",
                str(want.obscured[-1] * 100),
                uom=FEET,
            )
        else:
            add_nil(aerodrome_cloud, IWXXM_NAMESPACE, "verticalVisibility", NIL_UNKNOWN)
            gaps.append("vertical visibility (VV ///) cannot be decoded")
        return
    if want.clear_sky:
        add_nil(parent, IWXXM_NAMESPACE, "cloud", NIL_NOTHING)
        return
    if want.cloud_placeholder is not None:
        add_nil(parent, IWXXM_NAMESPACE, "cloud", NIL_UNKNOWN)
        gaps.append("cloud layers not keyed (total cloud only)")
        return
    layers = [layer for layer in want.layers if not layer.optional]
    if not layers:
        # Only cloud of no operational significance (above 1500 m, not cumulonimbus).
        add_nil(parent, IWXXM_NAMESPACE, "cloud", NIL_NOTHING)
        return
    holder = child(parent, IWXXM_NAMESPACE, "cloud")
    aerodrome_cloud = child(holder, IWXXM_NAMESPACE, "AerodromeCloud")
    for layer in layers:
        wrapper = child(aerodrome_cloud, IWXXM_NAMESPACE, "layer")
        cloud_layer = child(wrapper, IWXXM_NAMESPACE, "CloudLayer")
        amount = child(cloud_layer, IWXXM_NAMESPACE, "amount")
        set_href(amount, f"{CLOUD_AMOUNT_CODES}{layer.word}")
        if layer.shown is None:
            add_nil(cloud_layer, IWXXM_NAMESPACE, "base", NIL_UNKNOWN)
            gaps.append(f"{layer.word} base cannot be decoded")
        else:
            child(
                cloud_layer, IWXXM_NAMESPACE, "base", str(layer.shown * 100), uom=FEET
            )
        if layer.cumulonimbus:
            set_href(
                child(cloud_layer, IWXXM_NAMESPACE, "cloudType"), CUMULONIMBUS_CODE
            )


def _is_cavok(want: metar.Expected, metres: int | None, weather: str | None) -> bool:
    """Annex 3 CAVOK: 10 km and over, no cloud of operational significance, no weather."""
    if metres is None or metres < CAVOK_VISIBILITY_M or weather is not None:
        return False
    if want.obscured is not None or want.cloud_placeholder is not None:
        return False
    return all(layer.optional for layer in want.layers)


def _observation(
    parent: ET.Element,
    workbook: SynopWorkbook,
    decoded: SynopDecoded,
    gaps: list[str],
    *parts: str,
) -> None:
    if decoded.is_nil_report:
        add_nil(parent, IWXXM_NAMESPACE, "observation", NIL_MISSING)
        return
    holder = child(parent, IWXXM_NAMESPACE, "observation")
    want = metar.expected(workbook, decoded)
    metres = _visibility_metres(want)
    weather = _weather_token(_ww(workbook), gaps)
    cavok = _is_cavok(want, metres, weather)
    report = child(
        holder,
        IWXXM_NAMESPACE,
        "MeteorologicalAerodromeObservation",
        gml_id=gml_uuid(*parts, "observation"),
        cloudAndVisibilityOK="true" if cavok else "false",
    )

    air = _celsius(decoded.air_temperature_k)
    dew = _celsius(decoded.dew_point_k)
    if air is None:
        add_nil(report, IWXXM_NAMESPACE, "airTemperature", NIL_MISSING)
        gaps.append("air temperature not reported")
    else:
        child(report, IWXXM_NAMESPACE, "airTemperature", air, uom="Cel")
    if dew is None:
        add_nil(report, IWXXM_NAMESPACE, "dewpointTemperature", NIL_MISSING)
        gaps.append("dew point not reported")
    else:
        child(report, IWXXM_NAMESPACE, "dewpointTemperature", dew, uom="Cel")
    if want.qnh is None:
        add_nil(report, IWXXM_NAMESPACE, "qnh", NIL_MISSING)
        gaps.append("QNH not reported (sea level pressure missing)")
    else:
        child(report, IWXXM_NAMESPACE, "qnh", str(want.qnh), uom="hPa")
    _surface_wind(report, want, gaps)
    if not cavok:  # WMO rule METAR_SPECI.MeteorologicalAerodromeObservation-1
        _visibility(report, metres, gaps)
    if weather is not None:
        set_href(
            child(report, IWXXM_NAMESPACE, "presentWeather"),
            f"{PRESENT_WEATHER_CODES}{weather}",
        )
    if not cavok:
        _cloud(report, want, gaps)


def encode_report(
    *,
    workbook: SynopWorkbook,
    decoded: SynopDecoded,
    aerodrome_icao: str,
    observed_at: datetime,
    correction: bool,
    kind: ReportKind = "METAR",
) -> Encoded:
    """Build the IWXXM document without the schema check. Pure: no I/O."""
    aerodrome = aerodromes.get(aerodrome_icao)
    if aerodrome is None:
        return Encoded(
            None,
            (f"aerodrome {aerodrome_icao} is not in the aerodrome reference table",),
        )
    when = observed_at.astimezone(UTC).replace(microsecond=0)
    key = (aerodrome.icao, when.isoformat(), kind)
    gaps: list[str] = []
    root = ET.Element(
        qname(IWXXM_NAMESPACE, kind),
        {
            qname(GML_NAMESPACE, "id"): gml_uuid("report", *key),
            "reportStatus": "CORRECTION" if correction else "NORMAL",
            "permissibleUsage": "OPERATIONAL",
            "automatedStation": "false",
            qname(XSI_NAMESPACE, "schemaLocation"): SCHEMA_LOCATION,
        },
    )
    time_instant(root, "issueTime", when, "issue", *key)
    aerodrome_element(root, aerodrome, *key)
    time_instant(root, "observationTime", when, "observation-time", *key)
    _observation(root, workbook, decoded, gaps, *key)
    return Encoded(ET.tostring(root, encoding="unicode"), tuple(gaps))


def record_for_row(
    *,
    workbook: SynopWorkbook,
    decoded: SynopDecoded,
    observed_at: datetime,
    aerodrome_icao: str,
    correction: bool,
    kind: ReportKind = "METAR",
) -> dict[str, Any]:
    """The stored ``iwxxm`` record for a saved SYNOP body (CPU-bound; run it off the loop)."""
    encoded = encode_report(
        workbook=workbook,
        decoded=decoded,
        aerodrome_icao=aerodrome_icao,
        observed_at=observed_at,
        correction=correction,
        kind=kind,
    )
    record = stored_record(encoded)
    if record["valid"] is False:
        logger.warning(
            "eRegister IWXXM not valid: %s",
            "; ".join(record["errors"])[:500],
            extra={"iwxxm_version": IWXXM_VERSION, "aerodrome": aerodrome_icao},
        )
    return record
