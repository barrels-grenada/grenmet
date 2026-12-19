"""IWXXM 2025-2 shared document pieces: XML helpers, XSD and Schematron check, stored record.

Platform module (ADR-0077): imports no eregister or aviationmet code. Product encoders
(the eRegister METAR/SPECI, the TAF in ``taf.py``) build an element tree with these
helpers and hand it to ``stored_record``. The document follows the WMO IWXXM schema
2025-2, which implements ICAO Annex 3 Amendment 82, and is checked against the
XSD bundle that ``scripts/fetch_iwxxm_schemas.py`` installs into ``iwxxm_xsd/2025-2``
(gitignored; each file checked against ``iwxxm_schema_manifest.json``). The bundle's
Schematron rules (``schematron_check.py``, SaxonC-HE) run after the XSD check.

Storage contract (the register's ``iwxxm`` column): ``{"version", "xml", "valid",
"errors", "note", "schematron"}``. ``valid`` means no gap was found and the XML passes
the XSD and the Schematron rules; it is null when the schemas are not installed.
``schematron`` is ``passed``, ``failed`` or ``not_run`` (no schemas, an XSD failure or an
engine error, which is logged and added to ``errors``; a missing rules file is ``failed``). Nothing here sends
anything.

Gaps are never dropped silently: an element that cannot be encoded is written as a
nil with a reason, and the gap is listed in ``errors``.
"""

import logging
import threading
import uuid
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from datetime import datetime
from typing import Any

import xmlschema
from defusedxml import ElementTree as safe_et

from . import IWXXM_XSD_ROOT, aerodromes, schematron_check

logger = logging.getLogger(__name__)

IWXXM_VERSION = "2025-2"
IWXXM_NAMESPACE = f"http://icao.int/iwxxm/{IWXXM_VERSION}"
SCHEMA_DIR = IWXXM_XSD_ROOT / IWXXM_VERSION
SCHEMA_ENTRY = SCHEMA_DIR / "IWXXM" / "iwxxm.xsd"
SCHEMA_LOCATION = (
    f"{IWXXM_NAMESPACE} http://schemas.wmo.int/iwxxm/{IWXXM_VERSION}/iwxxm.xsd"
)
SCHEMATRON_NOT_RUN = "not_run"
SCHEMAS_MISSING_NOTE = (
    "IWXXM XSD schemas not installed; run `python -m scripts.fetch_iwxxm_schemas` "
    "in apps/api/fastapi. Validity is unknown until they are."
)
XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8"?>\n'

GML_NAMESPACE = "http://www.opengis.net/gml/3.2"
AIXM_NAMESPACE = "http://www.aixm.aero/schema/5.1.1"
XLINK_NAMESPACE = "http://www.w3.org/1999/xlink"
XSI_NAMESPACE = "http://www.w3.org/2001/XMLSchema-instance"
for _prefix, _uri in (
    ("iwxxm", IWXXM_NAMESPACE),
    ("gml", GML_NAMESPACE),
    ("aixm", AIXM_NAMESPACE),
    ("xlink", XLINK_NAMESPACE),
    ("xsi", XSI_NAMESPACE),
):
    ET.register_namespace(_prefix, _uri)

NIL_MISSING = "http://codes.wmo.int/common/nil/missing"
NIL_NOTHING = "http://codes.wmo.int/common/nil/nothingOfOperationalSignificance"
NIL_UNKNOWN = "http://codes.wmo.int/common/nil/unknown"
PRESENT_WEATHER_CODES = "http://codes.wmo.int/306/4678/"
CLOUD_AMOUNT_CODES = "http://codes.wmo.int/49-2/CloudAmountReportedAtAerodrome/"
CUMULONIMBUS_CODE = "http://codes.wmo.int/49-2/SigConvectiveCloudType/CB"
KNOTS = "[kn_i]"
FEET = "[ft_i]"
CAVOK_VISIBILITY_M = (
    9999  # eregister metar.py scale value for 10 km and over (CAVOK needs 10 km)
)

# WMO code table 4677 (ww, present weather at the station) to the METAR present weather
# token (code table 4678 as IWXXM uses it). Meanings are from the code table snapshot in
# apps/web/gaa-admin (CCT 2026-06-01). Intensity: slight -, moderate none, heavy +;
# intermittent and continuous share one token because METAR does not carry that
# difference. Codes not listed (ww 06 dust, 20-29 past weather, 91-94 recent
# thunderstorm) are reported as gaps, never guessed. GMS to confirm this table.
PRESENT_WEATHER: dict[int, str] = {
    4: "FU",
    5: "HZ",
    10: "BR",
    17: "TS",
    45: "FG",
    50: "-DZ",
    51: "-DZ",
    52: "DZ",
    53: "DZ",
    54: "+DZ",
    55: "+DZ",
    56: "-FZDZ",
    57: "FZDZ",
    60: "-RA",
    61: "-RA",
    62: "RA",
    63: "RA",
    64: "+RA",
    65: "+RA",
    66: "-FZRA",
    67: "FZRA",
    70: "-SN",
    71: "-SN",
    72: "SN",
    73: "SN",
    74: "+SN",
    75: "+SN",
    80: "-SHRA",
    81: "SHRA",
    82: "+SHRA",
    85: "-SHSN",
    86: "SHSN",
    89: "-SHGR",
    90: "SHGR",
    95: "TSRA",
    96: "TSGR",
    97: "+TSRA",
    99: "+TSGR",
}

# Explicit entry point per vendored namespace. Several namespaces span many files and the
# entry file imports the rest. Mapping every namespace locally keeps xmlschema from
# fetching anything over the network (the schema is loaded with ``allow="local"``).
_ISO = "externalSchema/schemas.opengis.net/iso/19139/20070417"
_SCHEMA_ENTRY_POINTS: dict[str, str] = {
    IWXXM_NAMESPACE: "IWXXM/iwxxm.xsd",
    GML_NAMESPACE: "externalSchema/schemas.opengis.net/gml/3.2.1/gml.xsd",
    AIXM_NAMESPACE: "externalSchema/aero/aixm/5.1.1/AIXM_Features.xsd",
    "http://def.wmo.int/metce/2013": "externalSchema/schemas.wmo.int/metce/1.2/metce.xsd",
    "http://def.wmo.int/opm/2013": "externalSchema/schemas.wmo.int/opm/1.2/opm.xsd",
    "http://www.opengis.net/om/2.0": "externalSchema/schemas.opengis.net/om/2.0/observation.xsd",
    XLINK_NAMESPACE: "externalSchema/org/w3c/1999/xlink.xsd",
    "http://www.w3.org/XML/1998/namespace": "externalSchema/org/w3c/2001/xml.xsd",
    "http://www.isotc211.org/2005/gco": f"{_ISO}/gco/gco.xsd",
    "http://www.isotc211.org/2005/gmd": f"{_ISO}/gmd/gmd.xsd",
    "http://www.isotc211.org/2005/gsr": f"{_ISO}/gsr/gsr.xsd",
    "http://www.isotc211.org/2005/gss": f"{_ISO}/gss/gss.xsd",
    "http://www.isotc211.org/2005/gts": f"{_ISO}/gts/gts.xsd",
}

_schema_lock = threading.Lock()
_schema: xmlschema.XMLSchema10 | None = None


def _load_schema() -> xmlschema.XMLSchema10:
    """The IWXXM schema, loaded once per process (about 8 s), then reused."""
    global _schema
    with _schema_lock:
        if _schema is None:
            locations = [
                (namespace, str(SCHEMA_DIR / relative))
                for namespace, relative in _SCHEMA_ENTRY_POINTS.items()
            ]
            _schema = xmlschema.XMLSchema10(
                str(SCHEMA_ENTRY), locations=locations, allow="local"
            )
        return _schema


def preload_schema_in_background() -> threading.Thread | None:
    """Load the schema on a daemon thread at start-up, so no accept waits for it.

    Start-up is not blocked. Returns None when the schemas are not installed.
    """
    if not schemas_installed():
        return None
    thread = threading.Thread(
        target=_load_schema, name="iwxxm-schema-preload", daemon=True
    )
    thread.start()
    if schematron_check.rules_installed():
        schematron_check.warm_in_background()
    return thread


def schema_errors(xml_text: str) -> list[str]:
    """XSD errors for an IWXXM document (empty when it validates)."""
    try:
        document = safe_et.fromstring(xml_text)
    except ET.ParseError as exc:
        return [f"XML is not well formed: {exc}"]
    found: list[str] = []
    for error in _load_schema().iter_errors(document):
        reason = str(error.reason or error).splitlines()[0]
        found.append(f"XSD: {reason[:300]}")
    return found


@dataclass(frozen=True)
class Encoded:
    """A built document before schema validation. ``xml`` is None when none can be built."""

    xml: str | None
    gaps: tuple[str, ...]


def qname(namespace: str, name: str) -> str:
    return f"{{{namespace}}}{name}"


def gml_uuid(*parts: str) -> str:
    """A deterministic gml:id, so the same observation always gives the same document."""
    seed = "|".join(("barrels-eregister-iwxxm", IWXXM_VERSION, *parts))
    return f"uuid.{uuid.uuid5(uuid.NAMESPACE_URL, seed)}"


def child(
    parent: ET.Element,
    namespace: str,
    name: str,
    text: str | None = None,
    *,
    gml_id: str | None = None,
    **attributes: str,
) -> ET.Element:
    attrib = dict(attributes)
    if gml_id is not None:
        attrib[qname(GML_NAMESPACE, "id")] = gml_id
    element = ET.SubElement(parent, qname(namespace, name), attrib)
    if text is not None:
        element.text = text
    return element


def set_href(element: ET.Element, href: str) -> None:
    element.set(qname(XLINK_NAMESPACE, "href"), href)


def add_nil(parent: ET.Element, namespace: str, name: str, reason: str) -> ET.Element:
    """A nillable element that is absent: xsi:nil with the nil reason, as IWXXM requires."""
    element = child(parent, namespace, name)
    element.set(qname(XSI_NAMESPACE, "nil"), "true")
    element.set("nilReason", reason)
    return element


def time_instant(parent: ET.Element, name: str, when: datetime, *parts: str) -> None:
    holder = child(parent, IWXXM_NAMESPACE, name)
    instant = child(holder, GML_NAMESPACE, "TimeInstant", gml_id=gml_uuid(*parts))
    child(instant, GML_NAMESPACE, "timePosition", when.strftime("%Y-%m-%dT%H:%M:%SZ"))


def aerodrome_element(
    parent: ET.Element, aerodrome: aerodromes.Aerodrome, *parts: str
) -> None:
    holder = child(parent, IWXXM_NAMESPACE, "aerodrome")
    airport = child(
        holder, AIXM_NAMESPACE, "AirportHeliport", gml_id=gml_uuid(*parts, "airport")
    )
    timeslice = child(airport, AIXM_NAMESPACE, "timeSlice")
    slice_ = child(
        timeslice,
        AIXM_NAMESPACE,
        "AirportHeliportTimeSlice",
        gml_id=gml_uuid(*parts, "slice"),
    )
    child(slice_, GML_NAMESPACE, "validTime")
    child(slice_, AIXM_NAMESPACE, "interpretation", "SNAPSHOT")
    child(slice_, AIXM_NAMESPACE, "designator", aerodrome.icao)
    child(slice_, AIXM_NAMESPACE, "name", aerodrome.name)
    child(slice_, AIXM_NAMESPACE, "locationIndicatorICAO", aerodrome.icao)
    arp = child(slice_, AIXM_NAMESPACE, "ARP")
    point = child(
        arp,
        AIXM_NAMESPACE,
        "ElevatedPoint",
        gml_id=gml_uuid(*parts, "arp"),
        srsDimension="2",
        axisLabels="Lat Long",
        srsName="http://www.opengis.net/def/crs/EPSG/0/4326",
    )
    child(point, GML_NAMESPACE, "pos", f"{aerodrome.latitude} {aerodrome.longitude}")
    child(point, AIXM_NAMESPACE, "elevation", f"{aerodrome.elevation_m}", uom="M")
    child(point, AIXM_NAMESPACE, "verticalDatum", aerodrome.vertical_datum)


def schemas_installed() -> bool:
    """Whether the pinned XSD files are present (see scripts/fetch_iwxxm_schemas.py)."""
    return SCHEMA_ENTRY.is_file()


def run_schematron(xml_text: str) -> tuple[str, list[str]]:
    """Run the WMO Schematron rules; the status and the failures found.

    A missing rules file or an engine failure is never a pass: it is reported as an
    error, so the record is not valid.
    """
    if not schematron_check.rules_installed():
        return "failed", [
            "Schematron rules (IWXXM/rule/iwxxm.sch) are missing from the installed "
            "schema bundle; run `python -m scripts.fetch_iwxxm_schemas`"
        ]
    try:
        failures = schematron_check.schematron_errors(xml_text)
    except Exception:
        logger.exception("IWXXM Schematron run failed")
        return SCHEMATRON_NOT_RUN, ["Schematron could not be run (see the API log)"]
    return ("failed" if failures else "passed"), failures


def stored_record(encoded: Encoded) -> dict[str, Any]:
    """The register's ``iwxxm`` value: the document, its verdict and every error found.

    Without the installed schemas the document is still built and kept. ``valid`` is
    then null (unknown), or false when a gap is already known, and ``note`` says why.
    """
    errors = list(encoded.gaps)
    schematron = SCHEMATRON_NOT_RUN
    xml_text: str | None = None
    note: str | None = None
    if encoded.xml is not None:
        xml_text = XML_DECLARATION + encoded.xml
        if schemas_installed():
            xsd_found = schema_errors(xml_text)
            errors.extend(xsd_found)
            if not xsd_found:
                schematron, schematron_found = run_schematron(xml_text)
                errors.extend(schematron_found)
        else:
            note = SCHEMAS_MISSING_NOTE
    valid: bool | None
    valid = None if note is not None and not errors else not errors
    return {
        "version": IWXXM_VERSION,
        "xml": xml_text,
        "valid": valid,
        "errors": errors,
        "note": note,
        "schematron": schematron,
    }


def failed_record(message: str) -> dict[str, Any]:
    """The record for an encoder that failed unexpectedly (logged by the caller)."""
    return {
        "version": IWXXM_VERSION,
        "xml": None,
        "valid": False,
        "errors": [message],
        "note": None,
        "schematron": SCHEMATRON_NOT_RUN,
    }
