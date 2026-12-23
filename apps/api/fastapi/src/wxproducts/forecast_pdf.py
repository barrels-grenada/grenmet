"""Forecast and bulletin PDFs (GMS design system, A4).

One renderer serves the live draft preview and the issued revision, so what a
forecaster reviews is what is published. The layout is HTML/CSS
(`templates/forecast.html.j2`, `templates/forecast.css`) rendered by
WeasyPrint; this module prepares the data and the design tokens.
"""

import logging
import re
from collections.abc import Callable
from datetime import date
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
from src.sheet_format import local as _local
from src.sheet_format import span_text as _span_text
from src.sheet_format import when as _when
from src.utils.risk_matrix import IMPACTS, LIKELIHOODS, WMO_MATRIX

from .exceptions import UnsupportedSheetKind
from .validation import (
    FIELDS,
    GRENADA,
    LEGACY_MARINE_FIELDS,
    MARINE_FORECAST_AREA,
    SUPERSEDED,
)

if TYPE_CHECKING:
    # WeasyPrint loads Pango/Cairo (seconds); import it only when rendering, so
    # the API starts fast enough for its deploy healthcheck.
    from weasyprint import CSS, Document
    from weasyprint.text.fonts import FontConfiguration

logger = logging.getLogger(__name__)

BASE = Path(__file__).parent
ASSETS = BASE / "assets"
TEMPLATES = BASE / "templates"

# Mirrors of the `--gm-*` tokens in packages/gms/src/styles/foundation.css
# (tests/wxproducts/test_forecast_pdf.py fails if they drift).
PALETTE = {
    "navy": "#0b132b",
    "sky-ink": "#0f70b5",
    "blue-ink": "#0b63ee",
    "lime": "#b9ee63",
    "surface": "#f3f8fc",
    "border": "#d0d5dd",
    "text-primary": "#111827",
    "text-secondary": "#4b5563",
    "text-muted": "#6b7280",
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

NEXT_ISSUE = {"morning": "12:00", "midday": "18:00", "evening": "07:00"}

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

# Contact block from the GMS forecast sheet design (GrenMet v1).
CONTACT = {
    "Phone": "1 473 444 4142",
    "Email": "contact@weather.gd",
    "Website": "weather.gd",
}


@cache
def _icon_svg(name: str) -> str:
    return (ASSETS / "icons" / f"{name}.svg").read_text()


def _advisory_valid(item: dict[str, str]) -> str:
    def fmt(value: str) -> str:
        parsed = _local(value.replace("Z", "+00:00")) if value else None
        if parsed is None:
            return ""
        if parsed.tzinfo is not None:
            parsed = parsed.astimezone(GRENADA)
        return f"{parsed:%H:%M %a %-d %b}"

    start, end = fmt(item.get("validFrom", "")), fmt(item.get("validTo", ""))
    if start and end:
        return f"{start} to {end}"
    return start or end or "Until further notice"


def _day_label(value: str) -> str:
    try:
        return f"{date.fromisoformat(value):%a %-d %b}"
    except ValueError:
        return value or "—"


def token_css() -> str:
    """`--gm-*` custom properties for the sheet, from the mirrored tokens."""
    props = {f"--gm-{name}": value for name, value in PALETTE.items()}
    props["--gm-surface-page"] = "#ffffff"
    props["--gm-text-inverse"] = "#ffffff"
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
    return env


@cache
def _fonts() -> FontConfiguration:
    from weasyprint.text.fonts import FontConfiguration

    return FontConfiguration()


@cache
def _stylesheet() -> CSS:
    from weasyprint import CSS

    return CSS(
        string=token_css() + (TEMPLATES / "sheet.css").read_text(),
        base_url=str(BASE) + "/",
        font_config=_fonts(),
    )


def _matrix(items: list[dict[str, str]]) -> list[list[dict[str, Any]]]:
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
                "weather": p.get("weather", "") or "—",
                "tiles": [
                    {"icon": i, "value": v, "label": label}
                    for i, v, label in _conditions(values, f"day{day}")
                    if i in DAY_CARD_ICONS
                ],
            }
        )
    return days


def _advisory_context(values: dict[str, str]) -> dict[str, Any]:
    """The imported alerts and warnings in force, as the sheets print them."""
    snapshot = advisory_snapshot.parse(values.get("advisories", ""))
    items = [
        item | {"valid": _advisory_valid(item)}
        for item in snapshot.get("items", [])
        if isinstance(item, dict)
    ]
    # An All clear is information: a short line, not plotted or carded, and
    # never counted toward the advisory limit (older snapshots may hold one).
    in_force = [item for item in items if not advisory_snapshot.is_all_clear(item)]
    all_clear = [item for item in items if advisory_snapshot.is_all_clear(item)]
    return {
        # False for a revision saved before alerts were captured (or one whose
        # snapshot cannot be read): the sheet must not say "none in force".
        "captured": bool(snapshot),
        "advisories": in_force[: advisory_snapshot.ITEM_LIMIT],
        "all_clear": all_clear[: advisory_snapshot.ITEM_LIMIT],
        "complete": bool(snapshot.get("complete", True)),
        "colour_names": COLOUR_NAMES,
    }


def forecast_context(
    kind: str, values: dict[str, str], *, status: str, revision: str
) -> dict[str, Any]:
    imported = _advisory_context(values)
    return imported | {
        "title": TITLES[kind],
        "issued": _when(values.get("issuedAt", "")),
        "valid": _span_text(values.get("validFrom", ""), values.get("validTo", "")),
        "status": "" if status == "PUBLISHED ISSUE" else status,
        "revision": revision,
        "period": PERIODS[kind],
        "summary": values.get("summary", ""),
        "condition_icon": CONDITION_ICONS.get(values.get("condition", ""), "cloud-sun"),
        "tiles": _headline_tiles(kind, values),
        "matrix": _matrix(imported["advisories"]),
        "outlook": _outlook(values) if kind == "evening" else [],
        "word": values.get("word", "") if values.get("definition") else "",
        "definition": values.get("definition", ""),
        "forecaster": values.get("forecaster", ""),
        "product_code": PRODUCT_CODES[kind],
        "next_update": f"{NEXT_ISSUE[kind]} AST",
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
    if not imported["captured"]:
        return "Small craft: check the alerts in force at weather.gd."
    in_force = [
        item
        for item in imported["advisories"]
        if any(
            word in str(item.get("title", "")).lower() for word in SMALL_CRAFT_TITLES
        )
    ]
    if in_force:
        return (
            "Small craft operators should exercise caution: a marine alert is in "
            "force (see alerts and advisories above)."
        )
    if not imported["complete"]:
        return "Small craft: some warning sources were unavailable; check weather.gd."
    return "No small craft advisory is in force."


def _astronomy(values: dict[str, str]) -> list[tuple[str, str]]:
    rows = [(label, values[key]) for key, label in ASTRONOMY if values.get(key)]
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
    imported = _advisory_context(values)
    return imported | {
        "title": "Marine Forecast",
        "issued": _when(values.get("issuedAt", "")),
        "valid": _span_text(values.get("validFrom", ""), values.get("validTo", "")),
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
        "next_update": "05:00 AST",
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
        details.append((rule.label, value))
    return details


def bulletin_context(
    kind: str, values: dict[str, str], *, status: str, revision: str
) -> dict[str, Any]:
    level = values.get("level", "")
    name = BULLETIN_NAMES[kind]
    tiles = [
        {"icon": i, "value": v, "label": label}
        for i, v, label in _conditions(values, marine=kind == "marine")
    ]
    if values.get("visibility"):
        tiles.append(
            {"icon": "eye", "value": values["visibility"], "label": "Visibility"}
        )
    items = [{"likelihood": values.get("likelihood"), "impact": values.get("impact")}]
    number = values.get("bulletinNumber", "")
    return {
        "title": f"{name} Bulletin",
        "subtitle": f"Bulletin No. {number}" if number else "",
        "issued": _when(values.get("issuedAt", "")),
        # Machine fields only, plus the fixed rule (owner decision 4, #1197).
        "valid": f"{_span_text(values.get('validFrom', ''), values.get('validTo', ''))}"
        f", or until {SUPERSEDED}",
        "status": "" if status == "PUBLISHED ISSUE" else status,
        "revision": revision,
        "level_colour": LEVEL_COLOURS.get(level, ""),
        "level_title": f"{level} level" if level else "Level not set",
        "notice": values.get("notice", ""),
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
    elif kind in BULLETIN_NAMES:
        template, context = (
            "bulletin.html.j2",
            bulletin_context(kind, values, status=status, revision=revision),
        )
    else:
        template, context = (
            "forecast.html.j2",
            forecast_context(kind, values, status=status, revision=revision),
        )
    context["guidance"] = guidance
    context["graphic_images"] = graphic_images or {}
    if guidance and guidance.systems:
        context["chances"] = []
    html = _environment().get_template(template).render(**context)
    from weasyprint import HTML

    return HTML(string=html, base_url=str(BASE) + "/").render(
        stylesheets=[_stylesheet()], font_config=_fonts()
    )


class RenderedSheet(NamedTuple):
    content: bytes
    pages: int


# Sheets designed to fit a fixed number of pages. A longer one still renders,
# but the author is told (preview header) and the render is logged.
EXPECTED_PAGES = {"climate-bulletin": 2}


def sheet_warning(kind: str, pages: int) -> str:
    """Plain-language warning when a sheet runs past its designed page count."""
    expected = EXPECTED_PAGES.get(kind)
    if expected is None or pages == expected:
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
    """Render a sheet; saved revisions are official records, so they are PDF/A-3b."""
    document = render_document(
        kind,
        values,
        status=status,
        revision=revision,
        guidance=guidance,
        graphic_images=graphic_images,
    )
    pdf = document.write_pdf(pdf_variant="pdf/a-3b" if archival else None)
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
