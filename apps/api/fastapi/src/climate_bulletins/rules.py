"""Climate Bulletin validation and schedule (#3001).

Moved out of wxproducts ``validation.py``. ``register()`` hands these rules to
the kernel ``src/product_rules.py``; wxproducts applies them without importing
this module. Pure: no database, no I/O.
"""

import math
import re
from datetime import date, timedelta

from src.climate_labels import CLIMATE_SECTORS, LEGACY_CLIMATE_FIELDS
from src.product_rules import KindRules
from src.product_rules import register as register_rules
from src.product_values import exceeds, local_time, optional_number

KIND = "climate-bulletin"
CLIMATE_ISSUE_DAY = 15
MONTH = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")

# Climate Bulletin ranges: (key prefix, label). `<prefix>Min` must not exceed `<prefix>Max`.
CLIMATE_RANGES = (
    ("precipRange", "Normal range for the season"),
    ("wetDays", "Usual number of wet days"),
    ("wetSpells", "Historical number of 7-day wet spells"),
    ("extremeSpells", "Historical number of extreme 3-day wet spells"),
    ("tempMaxRange", "Normal maximum temperature"),
    ("tempMinRange", "Normal minimum temperature"),
    ("verifyRainfallRange", "Rainfall, normal range"),
    ("verifyWetDaysRange", "Wet days, normal range"),
    ("verifyWetSpellRange", "7-day wet spell, normal range"),
    ("verifyTmaxRange", "Tmax, normal range"),
    ("verifyTminRange", "Tmin, normal range"),
)
CLIMATE_SECTOR_KEYS = tuple(key for key, _label in CLIMATE_SECTORS)


def previous_month(day: date) -> str:
    first = day.replace(day=1) - timedelta(days=1)
    return first.strftime("%Y-%m")


def next_climate_issue(day: date) -> date:
    """The 15th after ``day`` (the following month's 15th from the 15th on)."""
    if day.day < CLIMATE_ISSUE_DAY:
        return day.replace(day=CLIMATE_ISSUE_DAY)
    following = (day.replace(day=28) + timedelta(days=4)).replace(day=1)
    return following.replace(day=CLIMATE_ISSUE_DAY)


def _climate_schedule(result: dict[str, str]) -> dict[str, str]:
    """Climate Bulletin: reviews the month before issue, valid until the next 15th."""
    try:
        issued = local_time(result.get("issuedAt", ""))
    except ValueError, OverflowError:
        return result
    if not MONTH.fullmatch(result.get("month", "").strip()):
        result["month"] = previous_month(issued.date())
    end = next_climate_issue(issued.date() + timedelta(days=1))
    result.update(
        validFrom=issued.strftime("%Y-%m-%dT%H:%M"),
        validTo=f"{end.isoformat()}T23:59",
        validity="Until the next monthly bulletin",
    )
    return result


def normalize(result: dict[str, str]) -> dict[str, str]:
    # First-version text fields: stored revisions keep them (and still
    # render), but the desk posts stored values back, so writes drop them.
    for key, _label in LEGACY_CLIMATE_FIELDS:
        result.pop(key, None)
    return _climate_schedule(result)


def _climate_bounds() -> dict[str, tuple[float, float]]:
    """Plausible limits for the typed climate numbers (mm, counts, degrees Celsius)."""
    bounds: dict[str, tuple[float, float]] = {
        "pet": (0, 20),  # mm/day
        "petRatio": (0, 100),  # demand over supply
    }
    degrees = (10.0, 45.0)
    counts = (0.0, 10_000.0)
    temperatures = {
        "tempMaxRange",
        "tempMinRange",
        "verifyTmaxRange",
        "verifyTminRange",
    }
    for prefix, _ in CLIMATE_RANGES:
        limit = degrees if prefix in temperatures else counts
        bounds[f"{prefix}Min"] = bounds[f"{prefix}Max"] = limit
    for prefix in ("verifyRainfall", "verifyWetDays", "verifyWetSpell"):
        bounds[f"{prefix}Observed"] = counts
    for prefix in ("verifyTmax", "verifyTmin"):
        bounds[f"{prefix}Observed"] = degrees
    return bounds


CLIMATE_BOUNDS = _climate_bounds()


def errors(
    values: dict[str, str],
    *,
    publish: bool,
    issue: float,
    labels: dict[str, str],
) -> list[str]:
    found_errors: list[str] = []
    if values.get("month") and not MONTH.fullmatch(values["month"].strip()):
        found_errors.append("Month reviewed: enter the month as YYYY-MM")
    if MONTH.fullmatch(values.get("month", "").strip()):
        issued_day = (
            local_time(values["issuedAt"]).date() if math.isfinite(issue) else None
        )
        if issued_day and values["month"].strip() > previous_month(issued_day):
            found_errors.append(
                "Month reviewed: cannot be later than the month before the issue date"
            )
    for key, (low, high) in CLIMATE_BOUNDS.items():
        found = optional_number(values, key)
        if found is not None and not low <= found <= high:
            found_errors.append(
                f"{labels[key]}: enter a value from {low:g} to {high:g}"
            )
    for prefix, label in CLIMATE_RANGES:
        if exceeds(
            [
                optional_number(values, f"{prefix}Min"),
                optional_number(values, f"{prefix}Max"),
            ]
        ):
            found_errors.append(f"{label}: 'from' exceeds 'to'")
    if publish and not (
        values.get("generalImplications", "").strip()
        or any(values.get(key, "").strip() for key in CLIMATE_SECTOR_KEYS)
    ):
        found_errors.append(
            "Implications: fill in the sector table or the general implications"
        )
    return found_errors


def register() -> None:
    register_rules(
        KIND,
        KindRules(normalize=normalize, errors=errors, prose_may_say_example=True),
    )
