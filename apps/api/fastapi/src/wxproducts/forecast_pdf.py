"""Forecast and bulletin PDFs (GMS design system, A4).

One renderer serves the live draft preview and the issued revision, so what a
forecaster reviews is what is published. The layout is HTML/CSS rendered by
WeasyPrint; this module prepares the data and the design tokens. The morning, midday
and evening forecasts have the look approved on 30 December 2026
(`templates/weather.html.j2`, `weather.css`, `weather_sheet.py`); the other sheets
still use `templates/base.html.j2` and `sheet.css`.
"""

import logging
import re
from collections.abc import Callable
from datetime import date, datetime
from functools import cache
from pathlib import Path
from typing import TYPE_CHECKING, Any, NamedTuple

from jinja2 import BaseLoader, Environment, FileSystemLoader, select_autoescape
from markupsafe import Markup

from src import advisory_snapshot, sheet_renderers
from src import weather_units as units
from src.guidance_schemas import ProductGuidance
from src.product_presentation import conditions as _conditions
from src.product_presentation import weather_text
from src.product_values import optional_number, period_values
from src.sectors import SECTORS, parse_sectors
from src.sheet_format import clock, moment, period_end
from src.sheet_format import local as _local
from src.sheet_format import span_text as _span_text
from src.sheet_format import when as _when
from src.utils.risk_matrix import IMPACTS, LIKELIHOODS, WMO_MATRIX

from . import weather_sheet
from .exceptions import UnsupportedSheetKind
from .validation import (
    FIELDS,
    LEGACY_MARINE_FIELDS,
    MARINE_FORECAST_AREA,
    SUPERSEDED,
)
from .weather_sheet import grenada_time as _grenada

if TYPE_CHECKING:
    # WeasyPrint loads Pango/Cairo (seconds); import it only when rendering, so
    # the API starts fast enough for its deploy healthcheck.
    from weasyprint import CSS, Document
    from weasyprint.document import DocumentMetadata
    from weasyprint.text.fonts import FontConfiguration

logger = logging.getLogger(__name__)

BASE = Path(__file__).parent
ASSETS = BASE / "assets"
TEMPLATES = BASE / "templates"

# Mirrors of the `--gm-*` tokens in packages/gms/src/styles/foundation.css
# (tests/wxproducts/test_forecast_pdf.py fails if they drift).
PALETTE = {
    "navy": "#150578",
    "sky-ink": "#0b6bbd",
    "blue-ink": "#1565e6",
    "cloud": "#a2d6f9",
    "pale": "#f5fafe",
    "orange": "#fe9920",
    "surface-muted": "#e6f2fd",
    "border": "#cfe0f3",
    "text-primary": "#111827",
    "text-secondary": "#4b5563",
    "text-muted": "#5d6472",
    "risk-green": "#00843d",
    "risk-yellow": "#ffe923",
    "risk-amber": "#ff9900",
    "risk-red": "#cc0033",
    "risk-grey": "#dcdcdc",
}

# Warning fills and their contrast-safe ink (`--gm-warning-*-bg/-fg`).
WARNING_TOKENS = {
    "green": ("risk-green", "#ffffff"),
    "yellow": ("risk-yellow", PALETTE["text-primary"]),
    "amber": ("risk-amber", PALETTE["text-primary"]),
    "red": ("risk-red", "#ffffff"),
    "grey": ("risk-grey", PALETTE["text-primary"]),
}
COLOUR_NAMES = {"green": "Green", "yellow": "Yellow", "orange": "Amber", "red": "Red"}

# The standard IBF risk matrix, defined once in src/utils/risk_matrix.py. Rows run from
# "Very low" to "High" likelihood.
MATRIX = [list(row) for row in WMO_MATRIX]

TITLES = {
    "morning": "Morning Forecast",
    "midday": "Midday Forecast",
    "evening": "Evening Forecast",
}

PERIODS = {
    "morning": "Today and tonight",
    "midday": "This afternoon and tonight",
    "evening": "Tonight",
}

PRODUCT_CODES = {
    "morning": "GMS-PWF-MORNING",
    "midday": "GMS-PWF-MIDDAY",
    "evening": "GMS-PWF-EVENING",
}

NEXT_ISSUE = {
    "morning": "12:00 noon today",
    "midday": "6:00 p.m. today",
    "evening": "7:00 a.m. tomorrow",
}

CONDITION_ICONS = {
    # Sky cover terms (owner, 23 October 2026).
    "Clear": "sun",
    "Fair": "sun",
    "Partly cloudy": "cloud-sun",
    "Cloudy": "cloud",
    "Overcast": "cloud",
    # Older issues.
    "Sunny": "sun",
    "Sunny intervals": "cloud-sun",
    "Showers": "cloud-rain",
}
# The evening forecast speaks of tonight: no sun on it.
NIGHT_ICONS = {"sun": "moon", "cloud-sun": "cloud-moon"}


def _condition_icon(kind: str, condition: str) -> str:
    name = CONDITION_ICONS.get(condition, "cloud-sun")
    return NIGHT_ICONS.get(name, name) if kind == "evening" else name


# Contact block from the GMS forecast sheet design (GrenMet v1).
CONTACT = {
    "Phone": "+1 473 444 4142",
    "Email": "contact@weather.gd",
    "Website": "weather.gd",
}


@cache
def _icon_svg(name: str) -> str:
    return (ASSETS / "icons" / f"{name}.svg").read_text()


def warning_period(start: str, end: str) -> str:
    """ "From ... until ..." in the words every sheet uses for a warning's period."""
    begins, ends = _grenada(start), _grenada(end)
    until = period_end(ends) if ends else "further notice"
    if begins:
        return f"From {period_end(begins, starting=True)} until {until}"
    return f"Until {until}"


def _day_label(value: str) -> str:
    try:
        return f"{date.fromisoformat(value):%a %-d %b}"
    except ValueError:
        return value or "—"


# Type sizes a sheet steps through (`sheet.css`), and the length of stored values
# from which the roomy step is not tried.
DENSITIES: tuple[str, ...] = ("roomy", "normal", "compact")
DENSE_AT = 6000


def token_css() -> str:
    """`--gm-*` custom properties for the sheet, from the mirrored tokens."""
    props = {f"--gm-{name}": value for name, value in PALETTE.items()}
    props["--gm-surface-page"] = "#ffffff"
    props["--gm-text-inverse"] = "#ffffff"
    # Paper only: `--gm-border` is too faint for the frame of a printed box.
    props["--sheet-line"] = "#9db0c8"
    for level, (fill, ink) in WARNING_TOKENS.items():
        props[f"--gm-warning-{level}-bg"] = PALETTE[fill]
        props[f"--gm-warning-{level}-fg"] = ink
    return ":root {" + "".join(f"{k}: {v};" for k, v in props.items()) + "}"


# WeasyPrint does not resolve an SVG's `currentColor` from CSS, so icons get
# their stroke colour here: a mirrored token name, or a warning colour's ink.
def icon(name: str, css_class: str, tone: str = "navy") -> Markup:
    if tone in WARNING_TOKENS:
        colour = WARNING_TOKENS[tone][1]
    else:
        colour = PALETTE.get(tone, PALETTE["navy"])
    svg = _icon_svg(name).replace("currentColor", colour)
    svg = svg.replace("<svg ", f'<svg class="{css_class}" ', 1)
    return Markup(svg)  # noqa: S704 - vendored lucide SVG files, not user input


def picture(name: str, alt: str, tone: str = "sky-ink") -> Markup:
    """An icon as an image with a description, for the PDF/UA sheets."""
    colour = WARNING_TOKENS[tone][1] if tone in WARNING_TOKENS else PALETTE[tone]
    return weather_sheet.picture(_icon_svg(name), alt, colour)


def sky_picture(name: str, alt: str) -> Markup:
    """A weather symbol: the sun in the brand orange, everything else blue."""
    sunny = name in ("sun", "cloud-sun")
    return picture(name, alt, "orange" if sunny else "blue-ink")


def tone_for(colour: str | None) -> str:
    """Warning-token key for a risk colour (`orange` is the amber token)."""
    return {"orange": "amber"}.get(colour or "", colour or "grey")


class _SheetLoader(BaseLoader):
    """wxproducts' templates, then those of every module that registered a sheet."""

    def get_source(
        self, environment: Environment, template: str
    ) -> tuple[str, str | None, Callable[[], bool] | None]:
        return FileSystemLoader(
            [TEMPLATES, *sheet_renderers.template_dirs()]
        ).get_source(environment, template)


@cache
def _environment() -> Environment:
    env = Environment(
        loader=_SheetLoader(),
        autoescape=select_autoescape(["html", "j2"]),
        trim_blocks=True,
        lstrip_blocks=True,
    )
    env.globals["icon"] = icon
    env.globals["tone_for"] = tone_for
    env.globals["picture"] = picture
    env.globals["sky_picture"] = sky_picture
    env.globals["arrow"] = lambda up: weather_sheet.arrow(up, PALETTE["text-secondary"])
    env.globals["likelihood_rows"] = weather_sheet.LIKELIHOOD_ROWS
    env.globals["impacts"] = IMPACTS
    env.globals["long_title"] = weather_sheet.LONG_TITLE
    env.globals["long_summary"] = weather_sheet.LONG_SUMMARY
    return env


@cache
def _fonts() -> FontConfiguration:
    from weasyprint.text.fonts import FontConfiguration

    return FontConfiguration()


@cache
def _stylesheet(name: str = "sheet.css") -> CSS:
    from weasyprint import CSS

    return CSS(
        string=token_css() + (TEMPLATES / name).read_text(),
        base_url=str(BASE) + "/",
        font_config=_fonts(),
    )


def _matrix(items: list[dict[str, Any]]) -> list[list[dict[str, Any]]]:
    rows = []
    for likelihood_index in reversed(range(4)):
        row = []
        for impact_index, colour in enumerate(MATRIX[likelihood_index]):
            marks = [
                number
                for number, item in enumerate(items, start=1)
                if item.get("likelihood") == LIKELIHOODS[likelihood_index]
                and item.get("impact") == IMPACTS[impact_index]
            ]
            row.append({"colour": colour, "marks": marks})
        rows.append(row)
    return rows


# Day cards keep to the essentials; each GMS outlook day shows its own sun
# times, while tides stay on the full report.
DAY_CARD_ICONS = {
    # Weather type (synop_codes.weather_icon).
    "cloud-lightning",
    "cloud-rain",
    "haze",
    "cloud",
    "sun",
    "thermometer-sun",
    "thermometer-snowflake",
    "wind",
    "compass",
    "umbrella",
    "waves",
    "sunrise",
    "sunset",
}


def _headline_tiles(kind: str, values: dict[str, str]) -> list[dict[str, str]]:
    tiles = [
        {"icon": i, "value": v, "label": label} for i, v, label in _conditions(values)
    ]
    # The midday sheet prints the reading taken at the airport at issue.
    observed = optional_number(values, "observedTemperature")
    if kind == "midday" and observed is not None:
        tiles.insert(
            0,
            {
                "icon": "thermometer-sun",
                "value": f"{units._num(observed)}°C",
                "label": "Midday temperature at MBIA",
            },
        )
    return tiles


def _outlook(values: dict[str, str]) -> list[dict[str, Any]]:
    days = []
    for day in range(1, 5):
        p = period_values(values, f"day{day}")
        days.append(
            {
                "label": _day_label(p.get("date", "")),
                "date": p.get("date", ""),
                "icon": CONDITION_ICONS.get(p.get("condition", ""), ""),
                "weather": p.get("weather", "") or "—",
                "tiles": [
                    {"icon": i, "value": v, "label": label}
                    for i, v, label in _conditions(values, f"day{day}")
                    if i in DAY_CARD_ICONS
                ],
            }
        )
    return days


LEVELS = {
    "green": "Green",
    "yellow": "Yellow: be aware",
    "orange": "Amber: be prepared",
    "red": "Red: take action",
}
# The land and sea rows of the impact-based forecast, matched on the hazard title.
# Anything else in force gets a row of its own. Sea is read first: a coastal
# flood belongs to the sea.
HAZARD_WORDS = {
    "sea": r"marine|small craft|swells?|surf|coastal|seas?|(?<!heat[ -])(?<!tropical[ -])waves?|storm surge|rip current",
    "weather": r"rain|rainfall|floods?|flooding|thunder\w*|showers?|lightning",
    "wind": r"winds?|gales?",
}
HAZARD_ROWS = {"weather": "Rain and weather", "wind": "Wind", "sea": "Sea"}


def _hazard_row(title: str) -> str:
    text = title.lower()
    for row, words in HAZARD_WORDS.items():
        if re.search(rf"\b({words})\b", text):
            return row
    return ""


def _sheet_item(item: dict[str, str], as_of: datetime | None) -> dict[str, Any]:
    begins = _grenada(item.get("validFrom", ""))
    sent = _grenada(item.get("issuedAt", ""))
    title, product = str(item.get("title", "")), str(item.get("product", ""))
    if product.lower() not in title.lower():
        title = f"{title} {product.lower()}"
    return item | {
        "heading": title,
        "level": LEVELS.get(item.get("colour", ""), "Level not given"),
        "period": warning_period(item.get("validFrom", ""), item.get("validTo", "")),
        "starts_later": bool(as_of and begins and begins > as_of),
        "over_by_issue": _ended(item, as_of),
        "sent": moment(sent) if sent else "",
        "clipped": any(
            str(item.get(key, "")).endswith("…")
            for key in ("impacts", "response", "areas")
        ),
    }


def _ended(item: dict[str, str], as_of: datetime | None) -> bool:
    ends = _grenada(item.get("validTo", ""))
    return bool(as_of and ends and ends <= as_of)


def _advisory_context(
    values: dict[str, str], *, rows_first: tuple[str, ...] = ("weather", "wind", "sea")
) -> dict[str, Any]:
    """The imported alerts and warnings in force, as the sheets print them."""
    snapshot = advisory_snapshot.parse(values.get("advisories", ""))
    # A sheet can be public before its scheduled hour, so "over" is measured from the
    # capture alone. An issue made again keeps that hour, so "later" is measured from
    # the later of the two.
    captured_at = _grenada(str(snapshot.get("capturedAt") or ""))
    issued = _grenada(values.get("issuedAt", ""))
    as_of = max((time for time in (issued, captured_at) if time), default=None)
    listed = snapshot.get("items", [])
    items = [_sheet_item(i, as_of) for i in listed if not _ended(i, captured_at)]
    # An All clear is information: a short line, not plotted or carded, and
    # never counted toward the advisory limit (older snapshots may hold one).
    in_force = [item for item in items if not advisory_snapshot.is_all_clear(item)]
    omitted = int(snapshot.get("omitted") or 0)
    omitted += max(0, len(in_force) - advisory_snapshot.ITEM_LIMIT)
    in_force = advisory_snapshot.most_needed_first(in_force)[
        : advisory_snapshot.ITEM_LIMIT
    ]
    all_clear = [item for item in items if advisory_snapshot.is_all_clear(item)]
    captured, complete = bool(snapshot), bool(snapshot.get("complete"))

    # The strongest first, then by start; the sheet's own hazards only break a tie.
    def place(item: dict[str, Any]) -> tuple[int, float, int]:
        row = _hazard_row(str(item.get("title", "")))
        tie = rows_first.index(row) if row in rows_first else len(rows_first)
        return (*advisory_snapshot.order(item), tie)

    numbered = sorted(in_force, key=place)
    # A row is only for alerts: the words of a title do not tell which hazards
    # have none, so no row ever says that of itself.
    rows: list[dict[str, Any]] = []
    for number, item in enumerate(numbered, start=1):
        item["number"] = number
        title = str(item.get("title", ""))
        name = HAZARD_ROWS.get(_hazard_row(title), title)
        if not rows or rows[-1]["name"] != name:
            rows.append({"name": name, "items": []})
        rows[-1]["items"].append(item)
    # A saved snapshot can hold one part of a warning. When the last alert was over at
    # the capture, or the time of the capture is not known, another part may have been
    # in force: then the sheet says that it is not known.
    warned = any(not advisory_snapshot.is_all_clear(item) for item in listed)
    empty = captured and complete and not numbered and not omitted
    known = captured_at is not None and not warned
    return {
        # False for a revision saved before alerts were captured (or one whose
        # snapshot cannot be read): the sheet must not say "none in force".
        "captured": captured,
        "complete": complete,
        # Only of an empty list read in full, with the moment it was true.
        "none_in_force": moment(captured_at) if empty and known and captured_at else "",
        "not_known": empty and not known,
        "omitted": omitted,
        "advisories": numbered,
        "all_clear": all_clear[: advisory_snapshot.ITEM_LIMIT],
        "hazards": rows,
        "matrix": _matrix(numbered),
        # The hour the list is true for, as its heading says it.
        "alerts_as_of": moment(captured_at) if captured_at else "",
    }


def _labelled(tiles: list[dict[str, str]]) -> dict[str, str]:
    values: dict[str, str] = {}
    for tile in tiles:
        values.setdefault(tile["label"].split(" (")[0].split(" · ")[0], tile["value"])
    return values


def _sea_list(tiles: list[dict[str, str]]) -> list[tuple[str, str]]:
    by = _labelled(tiles)
    swell = next((t for t in tiles if t["icon"] == "ship"), None)
    rows = [("State", by.get("Sea state", "")), ("Waves", by.get("Wave height", ""))]
    if swell:
        direction = swell["label"].partition(" · ")[2]
        if swell["label"] == "Swell" and not any(c.isdigit() for c in swell["value"]):
            rows.append(("Swell from", swell["value"]))
        else:
            rows.append(
                ("Swell", " · ".join(filter(None, (swell["value"], direction))))
            )
    return [(label, value) for label, value in rows if value]


def _tide_list(tiles: list[dict[str, str]]) -> list[tuple[str, str]]:
    return [
        (tile["label"], clock(tile["value"]))
        for tile in tiles
        if tile["icon"].startswith("arrow")
    ]


def _valid_line(values: dict[str, str]) -> str:
    """ "until ..." for a sheet that starts when it is issued, else the whole span."""
    start, end = values.get("validFrom", ""), values.get("validTo", "")
    ends = _local(end)
    if ends and start == values.get("issuedAt"):
        return f"until {period_end(ends)}"
    return _span_text(start, end)


def forecast_context(
    kind: str, values: dict[str, str], *, status: str, revision: str
) -> dict[str, Any]:
    tiles = _headline_tiles(kind, values)
    outlook = _outlook(values) if kind == "evening" else []
    summary = values.get("summary", "").strip()
    weather = weather_text(values).strip()
    advisories = _advisory_context(values)
    alerts = advisories["advisories"]
    weather_sheet.name_alerts(alerts)
    cells = weather_sheet.conditions(kind, tiles)
    return advisories | {
        "title": TITLES[kind],
        "subtitle": values.get("area", ""),
        "issued": weather_sheet.issued_line(values),
        "valid": weather_sheet.valid_line(values),
        "status": "" if status == "PUBLISHED ISSUE" else status,
        "revision": revision,
        "period": PERIODS[kind],
        "summary": summary or weather,
        # The weather wording, only when it says something the summary does not.
        "weather_note": weather if summary and weather != summary else "",
        "condition_icon": _condition_icon(kind, values.get("condition", "")),
        "tiles": tiles,
        "cells": cells,
        "row_height": weather_sheet.row_height(len(cells), len(alerts)),
        "outlook": outlook,
        "days": weather_sheet.day_columns(
            outlook,
            alerts,
            all_known=advisories["complete"]
            and not advisories["not_known"]
            and not advisories["omitted"],
        ),
        "tide_list": _tide_list(tiles),
        "word": values.get("word", "") if values.get("definition") else "",
        "definition": values.get("definition", ""),
        "forecaster": values.get("forecaster", ""),
        "product_code": PRODUCT_CODES[kind],
        "next_update": NEXT_ISSUE[kind],
        "contact": CONTACT,
    }


WIND_ICONS = {"wind", "compass"}
SEA_ICONS = {"waves"}
SWELL_ICONS = {"ship"}
TIDE_ICONS = {"arrow-up-to-line", "arrow-down-to-line"}
ASTRONOMY = (
    ("sunrise", "Sunrise"),
    ("sunset", "Sunset"),
    ("moonrise", "Moonrise"),
    ("moonset", "Moonset"),
)
SMALL_CRAFT_TITLES = ("marine", "small craft")


def small_craft_statement(imported: dict[str, Any]) -> str:
    """The small-craft line, composed from the alerts in force (never typed)."""
    if not imported["captured"] or imported["not_known"]:
        return "Small craft: check the alerts in force at weather.gd."
    marine = [
        item
        for item in imported["advisories"]
        if any(
            word in str(item.get("title", "")).lower() for word in SMALL_CRAFT_TITLES
        )
    ]
    later = [item for item in marine if item["starts_later"]]
    # A sheet can be public before its hour, so an alert that ends in between is listed.
    # The line speaks of the hour of issue, and says when that alert ends.
    over = [_grenada(i.get("validTo", "")) for i in marine if i["over_by_issue"]]
    if len(marine) > len(later) + len(over):
        return (
            "Small craft operators should exercise caution: a marine alert is in force."
        )
    if ends := max((end for end in over if end), default=None):
        another = ", and another starts later" if later else ""
        return (
            f"Small craft: a marine alert ends at {period_end(ends)}, by the time "
            f"of issue{another}. Check weather.gd."
        )
    if later:
        return "Small craft: a marine alert has been issued and starts later."
    if not imported["complete"]:
        return "Small craft: some warning sources were unavailable; check weather.gd."
    # A title without those words can still be a danger at sea.
    if not imported["none_in_force"]:
        return "Small craft: check the alerts above and at weather.gd."
    return f"No small craft advisory in force at {imported['none_in_force']}."


def _astronomy(values: dict[str, str]) -> list[tuple[str, str]]:
    rows = [(label, clock(values[key])) for key, label in ASTRONOMY if values.get(key)]
    phase = values.get("moonPhase", "").strip()
    if phase:
        # The date is the next principal phase, not the phase of this day.
        day = values.get("moonPhaseDate", "").strip()
        value = f"{phase}. Next principal phase: {_day_label(day)}" if day else phase
        rows.append(("Moon phase", value))
    return rows


def marine_forecast_context(
    values: dict[str, str], *, status: str, revision: str
) -> dict[str, Any]:
    """Marine Forecast in the order of owner decision 3 (#1197).

    Validity, advisories in force, synopsis, wind, sea state and significant
    wave height, swell, weather, visibility, small-craft statement, outlook,
    then tides and astronomy. Wind in knots, heights in metres with feet in
    brackets (`product_presentation.conditions(marine=True)`); storage stays knots and
    metres. Small craft and other warnings are the imported advisories, never
    typed text.
    """
    tiles = [
        {"icon": i, "value": v, "label": label}
        for i, v, label in _conditions(values, marine=True)
    ]
    imported = _advisory_context(values, rows_first=("sea", "wind", "weather"))
    by = _labelled(tiles)
    height, _, feet = by.get("Wave height", "").partition(" (")
    visibility, _, term = values.get("visibility", "").partition(" (")
    winds = [by.get("Wind direction", "")]
    if gusts := by.get("Gusts"):
        winds.append(f"gusts {gusts}")
    figures = [
        ("Sea", by.get("Sea state", ""), ""),
        ("Waves", height, feet.rstrip(")")),
        (
            "Wind",
            by.get("Wind speed") or by.get("Wind", ""),
            " · ".join(filter(None, winds)),
        ),
        ("Visibility", visibility, f"({term}" if term else ""),
    ]
    return imported | {
        "title": "Marine Forecast",
        "sheet_class": "marine",
        "subtitle": values.get("area") or MARINE_FORECAST_AREA,
        "issued": _when(values.get("issuedAt", "")),
        "valid": _valid_line(values),
        "figures": [
            {"label": label, "value": value, "detail": detail}
            for label, value, detail in figures
            if value
        ],
        "swell_list": [
            (label.removeprefix("Swell ").capitalize(), value)
            for label, value in _sea_list(tiles)
            if label.startswith("Swell")
        ],
        "tide_list": _tide_list(tiles),
        "status": "" if status == "PUBLISHED ISSUE" else status,
        "revision": revision,
        "area": values.get("area") or MARINE_FORECAST_AREA,
        "synopsis": values.get("synopsis", ""),
        "wind_tiles": [t for t in tiles if t["icon"] in WIND_ICONS],
        "sea_tiles": [t for t in tiles if t["icon"] in SEA_ICONS],
        "swell_tiles": [t for t in tiles if t["icon"] in SWELL_ICONS],
        "tide_tiles": [t for t in tiles if t["icon"] in TIDE_ICONS],
        "weather": weather_text(values),
        "visibility": values.get("visibility", ""),
        "small_craft": small_craft_statement(imported),
        "astronomy": _astronomy(values),
        "outlook": values.get("outlook", ""),
        # Typed small-craft advice from revisions saved before it was replaced
        # by the imported advisories; shown read-only, as recorded.
        "small_craft_recorded": [
            text
            for key in LEGACY_MARINE_FIELDS
            if (text := values.get(key, "").strip())
        ],
        "forecaster": values.get("forecaster", ""),
        "product_code": "GMS-MWF-MARINE",
        "next_update": "5:00 a.m. tomorrow",
        "contact": CONTACT,
    }


def render_forecast_document(
    kind: str, values: dict[str, str], *, status: str, revision: str
) -> Document:
    return render_document(kind, values, status=status, revision=revision)


def render_forecast_pdf(
    kind: str, values: dict[str, str], *, status: str, revision: str
) -> bytes:
    return render_sheet_pdf(kind, values, status=status, revision=revision)


BULLETIN_NAMES = {
    "cyclone": "Tropical Cyclone",
    "marine": "Marine / Small Craft",
    "flood": "Flood / Heavy Rain",
    "thunderstorm": "Thunderstorm",
    "wind": "Wind",
    "heat": "Heat",
    "dust": "Dust / Haze",
    "coastal": "Coastal Hazard",
    "tsunami": "Tsunami",
}
HAZARD_ICONS = {
    "cyclone": "tornado",
    "marine": "waves",
    "flood": "droplets",
    "thunderstorm": "cloud-lightning",
    "wind": "wind",
    "heat": "thermometer-sun",
    "dust": "haze",
    "coastal": "waves",
    "tsunami": "waves",
}
LEVEL_COLOURS = {"Green": "green", "Yellow": "yellow", "Amber": "orange", "Red": "red"}
# Shown in the banner, headline, tiles or assessment rather than as details.
BULLETIN_CORE = {
    "issuedAt",
    "validFrom",
    "validTo",
    "validity",
    "area",
    "forecaster",
    "bulletinNumber",
    "level",
    "notice",
    "sectors",
    "synopsis",
    "likelihood",
    "impact",
    "impacts",
    "response",
    "nextUpdate",
    "visibility",
    "maxTemperature",
    "minTemperature",
    "sunrise",
    "sunset",
    "wind",
    "seaState",
    "highTides",
    "lowTides",
    "reference",
}
STRUCTURED_KEY = re.compile(
    r"^(visibility(Min|Max)|windDir(From|To)|windSpeed(Min|Max)|windGust|seaState(From|To)"
    r"|waveHeight(Min|Max)|swell(Dir|Period|Height)|tide[1-4](Type|Time|Height))$"
)


def _bulletin_details(kind: str, values: dict[str, str]) -> list[tuple[str, str]]:
    has_structured_swell = any(values.get(k) for k in ("swellDir", "swellHeight"))
    details = []
    for rule in FIELDS[kind]:
        value = values.get(rule.key, "").strip()
        if not value or rule.key in BULLETIN_CORE or STRUCTURED_KEY.match(rule.key):
            continue
        if rule.key == "swell" and has_structured_swell:
            continue
        details.append((rule.label, clock(value)))
    return details


def bulletin_context(
    kind: str, values: dict[str, str], *, status: str, revision: str
) -> dict[str, Any]:
    level = values.get("level", "")
    name = BULLETIN_NAMES[kind]
    tiles = [
        # Tides and the sun are stored as "HH:MM".
        {"icon": i, "value": clock(v), "label": label}
        for i, v, label in _conditions(values, marine=kind == "marine")
    ]
    if values.get("visibility"):
        tiles.append(
            {"icon": "eye", "value": values["visibility"], "label": "Visibility"}
        )
    items = [{"likelihood": values.get("likelihood"), "impact": values.get("impact")}]
    number = values.get("bulletinNumber", "")
    tone_level = LEVEL_COLOURS.get(level, "")
    all_clear = advisory_snapshot.is_all_clear(
        {"colour": tone_level, "noticeType": values.get("notice", "")}
    )
    return {
        "title": f"{name} Bulletin",
        "subtitle": f"Bulletin No. {number}" if number else "",
        "valid_short": _valid_line(values),
        "period_line": (
            f"{warning_period(values.get('validFrom', ''), values.get('validTo', ''))}"
            f", or until {SUPERSEDED}"
        ),
        "sectors": ", ".join(
            dict(SECTORS)[key] for key in parse_sectors(values.get("sectors"))
        ),
        "issued": _when(values.get("issuedAt", "")),
        # Machine fields only, plus the fixed rule (owner decision 4, #1197).
        "valid": f"{_span_text(values.get('validFrom', ''), values.get('validTo', ''))}"
        f", or until {SUPERSEDED}",
        "status": "" if status == "PUBLISHED ISSUE" else status,
        "revision": revision,
        "level_colour": LEVEL_COLOURS.get(level, ""),
        "level_title": "All clear"
        if all_clear
        else LEVELS.get(tone_level, "Level not set"),
        "kind_word": ""
        if all_clear
        else "alert"
        if level in ("", "Green")
        else "bulletin",
        "period_word": "Period" if all_clear else "Alert period",
        # The title says an All clear already.
        "notice": "" if all_clear else values.get("notice", ""),
        "area": values.get("area", ""),
        "hazard_name": name,
        "hazard_icon": HAZARD_ICONS[kind],
        "synopsis": values.get("synopsis", ""),
        "tiles": tiles,
        "details": _bulletin_details(kind, values),
        "matrix": _matrix([{k: v or "" for k, v in item.items()} for item in items]),
        "likelihood": values.get("likelihood", ""),
        "impact": values.get("impact", ""),
        "impacts": values.get("impacts", ""),
        "response": values.get("response", ""),
        "forecaster": values.get("forecaster", ""),
        "product_code": f"GMS-BUL-{kind.upper()}",
        "next_update": _when(values["nextUpdate"]) if values.get("nextUpdate") else "",
        "contact": CONTACT,
    }


def formation_category(percent: float) -> tuple[str, str]:
    """NHC formation categories: low < 40 %, medium 40–60 %, high > 60 %."""
    if percent > 60:
        return "High", "red"
    if percent >= 40:
        return "Medium", "orange"
    return "Low", "yellow"


def _formation_chances(values: dict[str, str]) -> list[dict[str, str]]:
    chances = []
    for key, window in (
        ("formationChance48h", "48 hours"),
        ("formationChance7d", "7 days"),
    ):
        percent = optional_number(values, key)
        if percent is None:
            continue
        category, colour = formation_category(percent)
        chances.append(
            {
                "window": window,
                "percent": f"{units._num(percent)}%",
                "category": category,
                "colour": colour,
            }
        )
    return chances


def outlook_context(
    values: dict[str, str], *, status: str, revision: str
) -> dict[str, Any]:
    return {
        "title": "Tropical Weather Outlook",
        "subtitle": "",
        "issued": _when(values.get("issuedAt", "")),
        "valid": _span_text(values.get("validFrom", ""), values.get("validTo", "")),
        "status": "" if status == "PUBLISHED ISSUE" else status,
        "revision": revision,
        "special_interest": values.get("specialInterest", ""),
        "systems": values.get("systems", ""),
        "formation": values.get("formation", ""),
        "chances": _formation_chances(values),
        "area": values.get("area", ""),
        "source": values.get("source", ""),
        "forecaster": values.get("forecaster", ""),
        "product_code": "GMS-TWO",
        "next_update": _when(values["nextUpdate"]) if values.get("nextUpdate") else "",
        "contact": CONTACT,
    }


def weather_html(
    context: dict[str, Any], *, first: int | None = None, gap: float = 9
) -> str:
    """A forecast sheet before layout, with `first` alert cards on page 1 (all of them
    when it is not given)."""
    if first is None:
        first = len(context["advisories"])
    page = _environment().get_template("forecast.html.j2")
    return page.render(
        **context, first=first, gap=gap, dense=gap == weather_sheet.GAPS[-1]
    )


def _render_weather_sheet(context: dict[str, Any]) -> Document:
    """The first layout that keeps to its pages, with the most space between blocks."""
    from weasyprint import HTML

    def draw(plan: weather_sheet.Plan, gap: float) -> Document:
        return HTML(
            string=weather_html(context, first=plan.first, gap=gap),
            base_url=str(BASE) + "/",
        ).render(stylesheets=[_stylesheet("weather.css")], font_config=_fonts())

    roomy, *closer, tight = weather_sheet.GAPS
    longer = []
    for plan in weather_sheet.plans(len(context["advisories"]), bool(context["days"])):
        document = draw(plan, roomy)
        if len(document.pages) <= plan.pages:
            return document
        last = draw(plan, tight)
        if len(last.pages) > plan.pages:
            longer.append(last)
            continue
        for gap in closer:
            document = draw(plan, gap)
            if len(document.pages) <= plan.pages:
                return document
        return last
    return min(longer, key=lambda document: len(document.pages))


def render_document(
    kind: str,
    values: dict[str, str],
    *,
    status: str,
    revision: str,
    guidance: ProductGuidance | None = None,
    graphic_images: dict[str, str] | None = None,
) -> Document:
    """Forecast, bulletin, outlook, marine or climate sheet."""
    if kind not in SHEET_KINDS:
        raise UnsupportedSheetKind(kind)
    if kind in TITLES:
        return _render_weather_sheet(
            forecast_context(kind, values, status=status, revision=revision)
        )
    if kind == "marine-forecast":
        template, context = (
            "marine.html.j2",
            marine_forecast_context(values, status=status, revision=revision),
        )
    elif sheet := sheet_renderers.renderer(kind):
        # A sheet another module draws (climate_bulletins, #3001); without it the
        # kind is unsupported, like any kind outside SHEET_KINDS.
        template = sheet.template
        context = sheet.context(values, status=status, revision=revision)
        context["contact"] = CONTACT
    elif kind == "climate-bulletin":
        raise UnsupportedSheetKind(kind)
    elif kind == "outlook":
        template, context = (
            "outlook.html.j2",
            outlook_context(values, status=status, revision=revision),
        )
    else:
        template, context = (
            "bulletin.html.j2",
            bulletin_context(kind, values, status=status, revision=revision),
        )
    context["guidance"] = guidance
    context["graphic_images"] = graphic_images or {}
    if guidance and guidance.systems:
        context["chances"] = []
    page = _environment().get_template(template)
    from weasyprint import HTML

    # The largest type that keeps the sheet on one page. The last step is kept
    # when none does: text is never cut or hidden, it runs on.
    steps = DENSITIES[-1:] if kind == "climate-bulletin" else DENSITIES
    if len(str(values)) > DENSE_AT:
        steps = steps[-2:]
    for density in steps:
        document = HTML(
            string=page.render(**context, density=density), base_url=str(BASE) + "/"
        ).render(stylesheets=[_stylesheet()], font_config=_fonts())
        if len(document.pages) == 1:
            break
    return document


# WeasyPrint writes one standard's identification for each file. PDF/A allows the PDF/UA
# one beside it when its property is described in the same metadata.
PDF_UA_XMP = b"""<rdf:Description xmlns:pdfuaid="http://www.aiim.org/pdfua/ns/id/" rdf:about=""><pdfuaid:part>1</pdfuaid:part></rdf:Description>
<rdf:Description rdf:about="" xmlns:pdfaExtension="http://www.aiim.org/pdfa/ns/extension/" xmlns:pdfaSchema="http://www.aiim.org/pdfa/ns/schema#" xmlns:pdfaProperty="http://www.aiim.org/pdfa/ns/property#"><pdfaExtension:schemas><rdf:Bag><rdf:li rdf:parseType="Resource">
<pdfaSchema:schema>PDF/UA identification</pdfaSchema:schema><pdfaSchema:namespaceURI>http://www.aiim.org/pdfua/ns/id/</pdfaSchema:namespaceURI><pdfaSchema:prefix>pdfuaid</pdfaSchema:prefix>
<pdfaSchema:property><rdf:Seq><rdf:li rdf:parseType="Resource"><pdfaProperty:name>part</pdfaProperty:name><pdfaProperty:valueType>Integer</pdfaProperty:valueType><pdfaProperty:category>internal</pdfaProperty:category><pdfaProperty:description>PDF/UA part</pdfaProperty:description></rdf:li></rdf:Seq></pdfaSchema:property>
</rdf:li></rdf:Bag></pdfaExtension:schemas></rdf:Description>"""


def _say_accessible(metadata: DocumentMetadata) -> None:
    """Let the file say in its metadata that it is PDF/UA-1 too."""
    describe = metadata.generate_rdf_metadata

    def both(*args: Any) -> bytes:
        rdf: bytes = describe(*args)
        return rdf.replace(b"</rdf:RDF>", PDF_UA_XMP + b"</rdf:RDF>")

    metadata.generate_rdf_metadata = both


class RenderedSheet(NamedTuple):
    content: bytes
    pages: int


def sheet_warning(kind: str, pages: int) -> str:
    """Plain-language warning when a sheet runs past its designed page count."""
    expected = EXPECTED_PAGES.get(kind)
    if expected is None or pages == expected or (kind in TITLES and pages < expected):
        return ""
    return (
        f"This sheet runs to {pages} pages; it is designed for {expected}. "
        "Shorten the longest text."
    )


def render_sheet(
    kind: str,
    values: dict[str, str],
    *,
    status: str,
    revision: str,
    archival: bool = False,
    guidance: ProductGuidance | None = None,
    graphic_images: dict[str, str] | None = None,
) -> RenderedSheet:
    """Render a sheet; saved revisions are official records, so they are PDF/A: 3a and
    PDF/UA-1 (readable by a screen reader) in the approved look, 3b before it."""
    document = render_document(
        kind,
        values,
        status=status,
        revision=revision,
        guidance=guidance,
        graphic_images=graphic_images,
    )
    accessible = kind in TITLES
    if archival and accessible:
        _say_accessible(document.metadata)
    variant = "pdf/a-3a" if accessible else "pdf/a-3b"
    pdf = document.write_pdf(pdf_variant=variant if archival else None)
    if not isinstance(pdf, bytes):
        raise TypeError("WeasyPrint returned no PDF bytes")
    pages = len(document.pages)
    if sheet_warning(kind, pages):
        logger.warning(
            "wxproducts sheet page count", extra={"kind": kind, "pages": pages}
        )
    return RenderedSheet(pdf, pages)


def render_sheet_pdf(
    kind: str,
    values: dict[str, str],
    *,
    status: str,
    revision: str,
    archival: bool = False,
    guidance: ProductGuidance | None = None,
    graphic_images: dict[str, str] | None = None,
) -> bytes:
    return render_sheet(
        kind,
        values,
        status=status,
        revision=revision,
        archival=archival,
        guidance=guidance,
        graphic_images=graphic_images,
    ).content


SHEET_KINDS = (
    frozenset(TITLES)
    | frozenset(BULLETIN_NAMES)
    | {"outlook", "marine-forecast", "climate-bulletin"}
)

# Sheets designed to fit a fixed number of pages. A longer one still renders,
# but the author is told (preview header) and the render is logged.
# A daily forecast is one page, and has a second one only for alerts.
EXPECTED_PAGES = (
    dict.fromkeys(SHEET_KINDS, 1) | dict.fromkeys(TITLES, 2) | {"climate-bulletin": 2}
)
