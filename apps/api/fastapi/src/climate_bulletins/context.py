"""Grenada National Climate Bulletin sheet: the print context (#3001).

First sheet taken out of the wxproducts PDF renderer. ``register()`` hands
``climate_bulletin_context`` and ``templates/climate.html.j2`` to the kernel
sheet registry (``src/sheet_renderers.py``); wxproducts renders the sheet
without importing this module. Pure: no database, no I/O.
"""

from datetime import date
from typing import Any

from src import climate_labels as climate
from src.climate_labels import (
    CLIMATE_SECTORS,
    CLIMATE_VERIFICATION,
    LEGACY_CLIMATE_FIELDS,
)
from src.sheet_format import span_text, when


def _issue_date(values: dict[str, str]) -> date | None:
    try:
        return date.fromisoformat(values.get("issuedAt", "")[:10])
    except ValueError:
        return None


def _text(values: dict[str, str], key: str) -> str:
    return values.get(key, "").strip()


def climate_bulletin_context(
    values: dict[str, str], *, status: str, revision: str
) -> dict[str, Any]:
    """Grenada National Climate Bulletin: two pages from the owner's examples.

    Period labels come from the month reviewed and the issue date
    (`src/climate_labels.py`); the intro, disclaimer and closing statement are fixed
    template text. Optional parts (temperature table, sector table, general
    implications, trivia) print only when filled in. The precipitation and mean
    temperature maps are not stored yet, so the sheet marks where they go.
    """
    month = _text(values, "month")
    issued = _issue_date(values)
    code, season_label = climate.season(issued) if issued else ("", "")
    v = {key: _text(values, key) for key in values}

    def pair(key: str, unit: str = "", *, up_to: bool = False) -> str:
        return climate.range_text(
            v.get(f"{key}Min", ""), v.get(f"{key}Max", ""), unit, up_to_when_zero=up_to
        )

    rows = [
        ("Wet days", "wetDays", "Usually there are", False),
        ("7-day wet spells (20% wettest)", "wetSpells", "Historically", False),
        (
            "Extreme 3-day wet spells (1% wettest)",
            "extremeSpells",
            "Historically",
            True,
        ),
    ]
    spells = [
        {
            "title": title,
            "outlook": v.get(f"{key}Outlook", ""),
            "range_label": label,
            "range": pair(key, up_to=up_to),
            "implication": v.get(f"{key}Implication", ""),
        }
        for title, key, label, up_to in rows
    ]
    temperature_table = bool(v.get("heatStress") or v.get("extremeHeat"))
    day_range = pair("tempMaxRange", "°C")
    night_range = pair("tempMinRange", "°C")
    return {
        "title": "Grenada National Climate Bulletin",
        "subtitle": " / ".join(
            part
            for part in (
                f"Vol {v['volume']}" if v.get("volume") else "",
                f"Issue {v['issue']}" if v.get("issue") else "",
            )
            if part
        ),
        "issue_month": f"{issued:%B %Y}" if issued else "",
        "issued": when(values.get("issuedAt", "")),
        "valid": span_text(values.get("validFrom", ""), values.get("validTo", "")),
        "status": "" if status == "PUBLISHED ISSUE" else status,
        "revision": revision,
        "monitoring_label": climate.window_label(month, 1),
        "season_code": code,
        "season_year": climate.season_year(issued) if issued else "",
        "season_label": season_label,
        "contacts": [
            line.strip()
            for line in values.get("contacts", "").splitlines()
            if line.strip()
        ],
        "enso": v.get("enso", ""),
        "sst": v.get("sst", ""),
        "spi": [
            {
                "period": climate.window_label(month, months),
                "category": v.get(key) or "—",
            }
            for months, key in climate.SPI_WINDOWS
        ],
        "pet": v.get("pet", ""),
        "pet_ratio": v.get("petRatio", ""),
        "precip_outlook": v.get("precipOutlook", ""),
        "precip_range": pair("precipRange", "mm"),
        "spells": spells,
        "temp_mean": v.get("tempMeanOutlook", ""),
        "temperature_table": temperature_table,
        "temperature_rows": [
            ("Daytime temperatures", v.get("tempMaxOutlook", ""), day_range),
            ("Night-time temperatures", v.get("tempMinOutlook", ""), night_range),
            *(
                (label, text, "")
                for label, text in (
                    ("Potential heat stress", v.get("heatStress", "")),
                    ("Extreme heat", v.get("extremeHeat", "")),
                )
                if text
            ),
        ],
        "temp_max": v.get("tempMaxOutlook", ""),
        "temp_max_range": day_range,
        "temp_min": v.get("tempMinOutlook", ""),
        "temp_min_range": night_range,
        "drought": v.get("droughtOutlook", ""),
        "sectors": [(label, v[key]) for key, label in CLIMATE_SECTORS if v.get(key)],
        "general": v.get("generalImplications", ""),
        "verification_label": climate.verification_label(month),
        "verification": [
            {
                "label": label,
                "outlook": v.get(f"{key}Outlook", ""),
                "range": pair(f"{key}Range"),
                "observed": v.get(f"{key}Observed", "") or "—",
            }
            for key, label in CLIMATE_VERIFICATION
        ],
        "trivia_answer": v.get("triviaAnswer", ""),
        "trivia_question": v.get("triviaQuestion", ""),
        "legacy": [
            (label, v[key]) for key, label in LEGACY_CLIMATE_FIELDS if v.get(key)
        ],
        "area": v.get("area", ""),
        "forecaster": v.get("forecaster", ""),
        "product_code": "GMS-CLB",
        "next_update": "15th of next month",
    }
