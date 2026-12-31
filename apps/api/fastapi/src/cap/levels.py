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

from collections.abc import Iterable, Sequence

from src.cap.models import CapCertainty, CapUrgency
from src.cap.schemas import CapNameValue
from src.hazard_library.cap_codes import CapSeverity
from src.hazard_library.levels import (
    IMPACT_FROM_SEVERITY,
    LIKELIHOOD_FROM_CERTAINTY,
    GmsColour,
    GmsProduct,
    awareness_value,
    parse_awareness,
    severity_for,
)
from src.sectors import SECTORS_PARAMETER, unknown_sectors
from src.utils.risk_matrix import IMPACTS, LIKELIHOODS, colour_for

AWARENESS_PARAMETER = "awareness_level"
PRODUCT_PARAMETER = "GMS:product"
OVERRIDE_REASON = "GMS:override-reason"

RETIRED_PRODUCT_MESSAGE = (
    "Advisory is no longer a warning product. Choose Outlook, Watch or Warning. "
    "For a green advisory, issue a green GMS alert with the Bulletin purpose "
    "Advisory in the GMS portal."
)

# Kept on the alert for staff and audit; never written into the published XML,
# the public JSON feeds or a duplicated alert.
INTERNAL_PARAMETERS = frozenset({OVERRIDE_REASON})


def level_parameters(
    product: GmsProduct, colour: GmsColour | None
) -> list[CapNameValue]:
    parameters = [CapNameValue(value_name=PRODUCT_PARAMETER, value=product.value)]
    if colour is not None:
        parameters.append(
            CapNameValue(value_name=AWARENESS_PARAMETER, value=awareness_value(colour))
        )
    return parameters


def with_level_parameters(
    existing: Iterable[CapNameValue], product: GmsProduct, colour: GmsColour | None
) -> list[CapNameValue]:
    """Replace any level parameters in ``existing``; keep everything else."""
    kept = [
        parameter
        for parameter in existing
        if parameter.value_name not in {AWARENESS_PARAMETER, PRODUCT_PARAMETER}
    ]
    return [*kept, *level_parameters(product, colour)]


def read_level(
    parameters: Sequence[CapNameValue],
) -> tuple[GmsProduct | None, GmsColour | None]:
    """The product and colour an info block declares; invalid values → None."""
    product: GmsProduct | None = None
    colour: GmsColour | None = None
    for parameter in parameters:
        if parameter.value_name == PRODUCT_PARAMETER:
            try:
                product = GmsProduct(parameter.value)
            except ValueError:
                product = None
        elif parameter.value_name == AWARENESS_PARAMETER:
            colour = parse_awareness(parameter.value)
    if product is GmsProduct.OUTLOOK:
        colour = None
    return product, colour


def matrix_place(
    parameters: Sequence[CapNameValue], certainty: str, severity: str
) -> tuple[str, str]:
    """Likelihood and impact for the matrix on the PDF, or two empty texts.

    What was rated on the source alert counts first. Read from the certainty and the
    severity, the square is given only when it has the colour of the warning: a yellow
    warning is not marked on an orange square.
    """
    values = {parameter.value_name: parameter.value for parameter in parameters}
    rated = values.get("GMS:likelihood", ""), values.get("GMS:impact", "")
    if rated[0] in LIKELIHOODS and rated[1] in IMPACTS:
        return rated
    colour = read_level(parameters)[1]
    likelihood = LIKELIHOOD_FROM_CERTAINTY.get(certainty, "")
    impact = IMPACT_FROM_SEVERITY.get(severity, "")
    if not (colour and likelihood and impact):
        return "", ""
    same = colour_for(likelihood, impact) == colour.value
    return (likelihood, impact) if same else ("", "")


def is_retired_product(parameter: CapNameValue) -> bool:
    return (
        parameter.value_name == PRODUCT_PARAMETER
        and parameter.value == GmsProduct.ADVISORY.value
    )


def outlook_defaults() -> tuple[CapUrgency, CapCertainty]:
    """CAP convention for an early heads-up: expected in the future, possible."""
    return CapUrgency.FUTURE, CapCertainty.POSSIBLE


def validate_level(
    parameters: Sequence[CapNameValue], severity: CapSeverity, prefix: str
) -> tuple[list[str], list[str]]:
    """Errors and warnings for one info block's product and colour.

    A missing product is only a warning: imported feeds and alerts authored
    before this model existed carry none. Everything present must be valid.
    """
    errors: list[str] = []
    warnings: list[str] = []
    values = {
        parameter.value_name: parameter.value
        for parameter in parameters
        if parameter.value_name in {AWARENESS_PARAMETER, PRODUCT_PARAMETER}
    }

    raw_product = values.get(PRODUCT_PARAMETER)
    raw_colour = values.get(AWARENESS_PARAMETER)
    if raw_product is None:
        warnings.append(f"{prefix} has no GMS product (Outlook, Watch, Warning)")
        return errors, warnings
    try:
        product = GmsProduct(raw_product)
    except ValueError:
        errors.append(f"{prefix}.{PRODUCT_PARAMETER} '{raw_product}' is not a product")
        return errors, warnings

    if product is GmsProduct.OUTLOOK:
        if raw_colour is not None:
            errors.append(f"{prefix}: an Outlook has no colour yet; remove the colour")
        return errors, warnings

    if raw_colour is None:
        errors.append(f"{prefix}: choose a colour for this {product.value}")
        return errors, warnings
    colour = parse_awareness(raw_colour)
    if colour is None:
        errors.append(f"{prefix}.{AWARENESS_PARAMETER} '{raw_colour}' is not valid")
        return errors, warnings
    expected = severity_for(colour)
    if severity != expected:
        errors.append(
            f"{prefix}: {colour.value.capitalize()} requires severity "
            f"{expected.value}, not {severity.value}"
        )
    return errors, warnings


def validate_sectors(parameters: Sequence[CapNameValue], prefix: str) -> list[str]:
    """Errors for the optional `GMS:sectors` tag: only known sectors, set once.

    A missing tag is fine; it means the warning affects everyone.
    """
    tags = [p for p in parameters if p.value_name == SECTORS_PARAMETER]
    if len(tags) > 1:
        return [f"{prefix}.{SECTORS_PARAMETER} may be set only once"]
    if not tags:
        return []
    unknown = unknown_sectors(tags[0].value)
    return (
        [f"{prefix}.{SECTORS_PARAMETER} has unknown sectors: {', '.join(unknown)}"]
        if unknown
        else []
    )
