"""GMS warning levels on CAP: product (Outlook/Watch/Warning) and colour.

The GMS impact-based forecasting guidelines (September 2026 draft) keep three
things separate: the hazard (the CAP ``event``), the operational product, and
the impact colour. CAP has no field for either of the last two, so they travel
as ``<parameter>`` entries:

- ``awareness_level`` — the MeteoAlarm CAP profile convention, e.g.
  ``"3; orange; Severe"``. Code, colour and CAP severity in one value, read by
  MeteoAlarm-aware consumers and aggregators.
- ``GMS:product`` — ``Outlook``, ``Watch`` or ``Warning``. ``Advisory`` was
  retired on 22 Dec 2026 (ADR-0051): older records and imported warnings still
  carry it, staff can no longer create or edit a warning with it, and an
  advisory is now a green GMS alert.

An Outlook is an early heads-up: its colour is "not yet assigned", so it never
carries ``awareness_level``. Every other product must, and the CAP
``severity`` must agree with the colour so consumers that only read severity
(Google Public Alerts, the WMO Alert Hub) see the same level.
"""

from enum import Enum

from src.hazard_library.cap_codes import CapSeverity


class GmsProduct(str, Enum):
    OUTLOOK = "Outlook"
    WATCH = "Watch"
    WARNING = "Warning"
    # Retired: still read, never offered or accepted from staff.
    ADVISORY = "Advisory"


# CAP certainty and severity on the axes of the impact-based matrix. The colour a source
# declares is authoritative; the mapping only positions the mark.
LIKELIHOOD_FROM_CERTAINTY = {
    "Observed": "High",
    "Likely": "Medium",
    "Possible": "Low",
    "Unlikely": "Very low",
}
IMPACT_FROM_SEVERITY = {
    "Minor": "Minor",
    "Moderate": "Significant",
    "Severe": "Severe",
    "Extreme": "Severe",
}


OFFERED_PRODUCTS = (GmsProduct.OUTLOOK, GmsProduct.WATCH, GmsProduct.WARNING)


class GmsColour(str, Enum):
    GREEN = "green"
    YELLOW = "yellow"
    ORANGE = "orange"
    RED = "red"


# MeteoAlarm awareness code and the CAP severity each colour asserts.
_AWARENESS: dict[GmsColour, tuple[int, CapSeverity]] = {
    GmsColour.GREEN: (1, CapSeverity.MINOR),
    GmsColour.YELLOW: (2, CapSeverity.MODERATE),
    GmsColour.ORANGE: (3, CapSeverity.SEVERE),
    GmsColour.RED: (4, CapSeverity.EXTREME),
}


def severity_for(colour: GmsColour) -> CapSeverity:
    return _AWARENESS[colour][1]


def awareness_code(colour: GmsColour) -> int:
    return _AWARENESS[colour][0]


def awareness_value(colour: GmsColour) -> str:
    code, severity = _AWARENESS[colour]
    return f"{code}; {colour.value}; {severity.value}"


def _case_insensitive(text: str) -> str:
    """``text`` with each letter as a ``[oO]`` class (POSIX regex has no inline ``(?i:)``)."""
    return "".join(
        f"[{char.lower()}{char.upper()}]" if char.isalpha() else char for char in text
    )


# Every character ``str.isspace()`` is true for: what ``str.strip()`` removes in
# ``parse_awareness``. Listed explicitly so the SQL class does not depend on the
# database locale (``\s`` may leave out U+00A0 and others). ``test_levels``
# checks this set against Python's own ``isspace``.
_SPACE_CODE_POINTS = (
    # tab, line feed, vertical tab, form feed, carriage return
    *range(0x09, 0x0E),
    # file, group, record and unit separators
    *range(0x1C, 0x20),
    0x20,  # space
    0x85,  # next line
    0xA0,  # no-break space
    0x1680,  # ogham space mark
    # en quad through hair space
    *range(0x2000, 0x200B),
    0x2028,  # line separator
    0x2029,  # paragraph separator
    0x202F,  # narrow no-break space
    0x205F,  # medium mathematical space
    0x3000,  # ideographic space
)
AWARENESS_SPACE = "".join(map(chr, _SPACE_CODE_POINTS))


def awareness_pattern(colour: GmsColour) -> str:
    """A POSIX regular expression (SQL ``~``) matching what ``parse_awareness`` reads as ``colour``.

    Whitespace around each part is any character ``str.strip()`` removes (the same
    set in both places), and the colour word is case-insensitive; the code and the
    severity are exact, as in ``parse_awareness``. The statistics tests compare the
    SQL result with ``parse_awareness``; change both together.
    """
    code, severity = _AWARENESS[colour]
    space = f"[{AWARENESS_SPACE}]*"
    return (
        rf"^{space}{code}{space};{space}{_case_insensitive(colour.value)}{space};"
        rf"{space}{severity.value}{space}$"
    )


def parse_awareness(value: str) -> GmsColour | None:
    """``"3; orange; Severe"`` → ORANGE; anything malformed → None."""
    parts = [part.strip() for part in value.split(";")]
    if len(parts) != 3:
        return None
    try:
        colour = GmsColour(parts[1].lower())
    except ValueError:
        return None
    code, severity = _AWARENESS[colour]
    if parts[0] != str(code) or parts[2] != severity.value:
        return None
    return colour
