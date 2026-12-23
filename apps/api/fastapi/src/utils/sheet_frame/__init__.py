"""The shared frame of GMS PDF sheets (ADR-0077, kernel).

Stylesheet, fonts, logo, icons, the page template, the matrix drawing and the
size steps. wxproducts draws the weather sheets with it and cap the published
warning; it knows neither. WeasyPrint is imported only when a sheet is drawn.
"""

from collections.abc import Callable, Sequence
from functools import cache
from pathlib import Path
from typing import TYPE_CHECKING, Any

from markupsafe import Markup

from src.utils.risk_matrix import IMPACTS, LIKELIHOODS, WMO_MATRIX

if TYPE_CHECKING:
    # WeasyPrint loads Pango/Cairo (seconds); import it only when rendering, so
    # the API starts fast enough for its deploy healthcheck.
    from weasyprint import CSS, Document
    from weasyprint.text.fonts import FontConfiguration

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

# The level word said with each colour; colour is never the only sign.
LEVELS = {
    "green": "Green",
    "yellow": "Yellow: be aware",
    "orange": "Amber: be prepared",
    "red": "Red: take action",
}

# The standard IBF risk matrix, defined once in src/utils/risk_matrix.py. Rows run from
# "Very low" to "High" likelihood.
MATRIX = [list(row) for row in WMO_MATRIX]

# Contact block from the GMS forecast sheet design (GrenMet v1).
CONTACT = {
    "Phone": "1 473 444 4142",
    "Email": "contact@weather.gd",
    "Website": "weather.gd",
}

# Type sizes a sheet steps through (`sheet.css`), largest first.
DENSITIES: tuple[str, ...] = ("roomy", "normal", "compact")


def token_css() -> str:
    """`--gm-*` custom properties for the sheet, from the mirrored tokens."""
    props = {f"--gm-{name}": value for name, value in PALETTE.items()}
    props["--gm-surface-page"] = "#ffffff"
    props["--gm-text-inverse"] = "#ffffff"
    for level, (fill, ink) in WARNING_TOKENS.items():
        props[f"--gm-warning-{level}-bg"] = PALETTE[fill]
        props[f"--gm-warning-{level}-fg"] = ink
    return ":root {" + "".join(f"{k}: {v};" for k, v in props.items()) + "}"


@cache
def _icon_svg(name: str) -> str:
    return (ASSETS / "icons" / f"{name}.svg").read_text()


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


def matrix_cells(items: Sequence[dict[str, Any]]) -> list[list[dict[str, Any]]]:
    """The matrix, "High" row first, each item's number in its cell."""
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


@cache
def _fonts() -> FontConfiguration:
    from weasyprint.text.fonts import FontConfiguration

    return FontConfiguration()


@cache
def _stylesheet() -> CSS:
    from weasyprint import CSS

    return CSS(
        string=token_css() + (BASE / "sheet.css").read_text(),
        base_url=str(BASE) + "/",
        font_config=_fonts(),
    )


def fit(html: Callable[[str], str], steps: Sequence[str] = DENSITIES) -> Document:
    """The largest type that keeps the sheet on one page.

    ``html`` gives the sheet for a size step. The last step is kept when none
    fits: text is never cut or hidden, it runs on.
    """
    from weasyprint import HTML

    for density in steps:
        document = HTML(string=html(density), base_url=str(BASE) + "/").render(
            stylesheets=[_stylesheet()], font_config=_fonts()
        )
        if len(document.pages) == 1:
            break
    return document
