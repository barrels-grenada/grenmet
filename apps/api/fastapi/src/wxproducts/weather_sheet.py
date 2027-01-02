"""The approved look of the weather PDFs (owner, 30 December 2026).

`forecast_pdf` reads a stored revision; this module says how the forecast sheets show
it: the conditions cells, the matrix legend, the alert cards, the next four days, and
which alerts go on which page. Plain data in, plain data out, except the pictures and
the PDF metadata class. Rules: `docs/api/contracts.md`, "Forecast and bulletin PDF
sheets".
"""

import base64
from datetime import date, datetime, time, timedelta
from pathlib import Path
from typing import Any, NamedTuple

from markupsafe import Markup

from src.sheet_format import clock, local, span_text, time_of_day

from .validation import GRENADA

ICONS = Path(__file__).parent / "assets" / "icons"

LEVEL_NAMES = {"green": "Green", "yellow": "Yellow", "orange": "Orange", "red": "Red"}
ACTIONS = {
    "green": "Low impact",
    "yellow": "Be aware",
    "orange": "Be prepared",
    "red": "Take action now",
}
# What each likelihood stands for, from the most likely row down.
LIKELIHOOD_ROWS = (
    ("High", "over 75%"),
    ("Medium", "50 to 75%"),
    ("Low", "25 to 50%"),
    ("Very low", "10 to 25%"),
)
# A title of more letters than this takes the smaller size in the band.
LONG_TITLE = 18
# From this many characters the first sentence is set as running text.
LONG_SUMMARY = 600


def picture(svg: str, alt: str, colour: str) -> Markup:
    """An SVG as an image with a description: PDF/UA wants one for every figure."""
    data = base64.b64encode(svg.replace("currentColor", colour).encode()).decode()
    return Markup('<img alt="{}" src="data:image/svg+xml;base64,{}">').format(alt, data)


def svg_image(width: float, height: float, body: str, alt: str) -> Markup:
    """A drawing in millimetres as an image with a description."""
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" '
        f'width="{width}mm" height="{height}mm">{body}</svg>'
    )
    return picture(svg, alt, "")


def arrow(up: bool, colour: str) -> Markup:
    path = "M5 100V2M1 9 5 1 9 9" if up else "M0 5H98M91 1 99 5 91 9"
    box = "0 0 10 100" if up else "0 0 100 10"
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{box}" '
        f'preserveAspectRatio="none"><path d="{path}" fill="none" '
        'stroke="currentColor" stroke-width="1.4"/></svg>'
    )
    alt = "Likelihood rises upwards" if up else "Impact rises to the right"
    return picture(svg, alt, colour)


def grenada_time(value: str) -> datetime | None:
    """A stored time as Grenada time; bulletin times are already local."""
    parsed = local(value.replace("Z", "+00:00"))
    if parsed is None:
        return None
    return (
        parsed.astimezone(GRENADA) if parsed.tzinfo else parsed.replace(tzinfo=GRENADA)
    )


def _long(value: datetime) -> str:
    return f"{time_of_day(value)}, {value:%A %-d %B}"


def issued_line(values: dict[str, str]) -> str:
    issued = local(values.get("issuedAt", ""))
    return f"{_long(issued)} {issued.year}" if issued else "—"


def valid_line(values: dict[str, str]) -> str:
    """The whole span with its days in full; a midnight says which day it belongs to."""
    start, end = values.get("validFrom", ""), values.get("validTo", "")
    begins, ends = local(start), local(end)
    if not (begins and ends) or time(0) in (begins.time(), ends.time()):
        return span_text(start, end)
    year = "" if begins.year == ends.year else f" {begins.year}"
    return f"{_long(begins)}{year} to {_long(ends)} {ends.year}"


def _by_label(tiles: list[dict[str, str]]) -> dict[str, list[dict[str, str]]]:
    found: dict[str, list[dict[str, str]]] = {}
    for tile in tiles:
        label, _, more = tile["label"].partition(" · ")
        label, _, height = label.partition(" (")
        found.setdefault(label, []).append(tile | {"more": more or height.rstrip(")")})
    return found


def _wind(by: dict[str, list[dict[str, str]]]) -> tuple[str, str]:
    """ "NE to E 12–23 mph" and the gusts, or an older issue's typed wind."""

    def first(label: str) -> str:
        return by[label][0]["value"] if label in by else ""

    speed = first("Wind speed") or first("Wind")
    return " ".join(filter(None, (first("Wind direction"), speed))), first("Gusts")


TIDE_ICONS = {"arrow-up-to-line": "tide-high", "arrow-down-to-line": "tide-low"}


def _add_tides(
    cells: list[dict[str, str]], by: dict[str, list[dict[str, str]]]
) -> None:
    for icon, name in (("tide-high", "High tide"), ("tide-low", "Low tide")):
        found = by.get(name, []) + by.get(f"{name}s", [])
        if not found:
            continue
        # A height without its tide could be read for the other one.
        complete = all(tile["more"] for tile in found)
        heights = [tile["more"].removesuffix(" ft") for tile in found if complete]
        cells.append(
            {
                "icon": icon,
                "value": ", ".join(clock(tile["value"]) for tile in found),
                "label": f"{name}, {' and '.join(heights)} ft" if heights else name,
            }
        )


def conditions(kind: str, tiles: list[dict[str, str]]) -> list[dict[str, str]]:
    """The cells of the Conditions box, in reading order, only what is given."""
    by = _by_label(tiles)
    today, tonight = ("", " tonight") if kind == "evening" else (" today", " tonight")
    cells = []

    def add(icon: str, value: str, label: str) -> None:
        if value:
            cells.append({"icon": icon, "value": value, "label": label})

    def one(icon: str, name: str, label: str) -> None:
        if name in by:
            add(icon, by[name][0]["value"], label)

    def value(name: str) -> str:
        return by[name][0]["value"] if name in by else ""

    high, low = value("Max temp"), value("Min temp")
    observed, rain = value("Midday temperature at MBIA"), value("Chance of rain")
    wind, gusts = _wind(by)
    sea, waves = value("Sea state"), value("Wave height")
    # Two cells a row, so that both tides and both sun times stand side by side: an odd
    # number gives the gusts a cell of their own, or takes the waves into the sea cell.
    odd = sum(map(bool, (observed, high, low, wind, rain, sea, waves))) % 2 == 1
    apart = odd and bool(gusts) and not observed
    joined = odd and not apart and bool(sea and waves)
    add("thermometer-sun", observed, "Airport at midday")
    add("thermometer-sun", high, f"Highest{today}")
    add("thermometer-snowflake", low, f"Lowest{tonight}")
    blow = [("wind", wind, f"Wind, gusts {gusts}" if gusts and not apart else "Wind")]
    if apart:
        blow.append(("wind", gusts, "Gusts"))
    chance = [("cloud-rain", rain, "Chance of rain")]
    for icon, given, label in chance + blow if apart or observed else blow + chance:
        add(icon, given, label)
    add("waves", sea, f"Seas, {waves}" if joined else "Seas")
    if not joined:
        add("wave-height", waves, "Waves")
    if swell := by.get("Swell"):
        more = swell[0]["more"]
        add("ship", swell[0]["value"], f"Swell, {more}" if more else "Swell")
    _add_tides(cells, by)
    # Each sun event once: an issue with tomorrow's sunrise leaves out today's.
    if "Sunrise tomorrow" not in by:
        one("sunrise", "Sunrise", "Sunrise")
    if "Sunset today" not in by:
        one("sunset", "Sunset", "Sunset")
    one("sunset", "Sunset today", "Sunset today")
    one("sunrise", "Sunrise tomorrow", "Sunrise tomorrow")
    for cell in cells:
        if cell["icon"] in ("sunrise", "sunset"):
            cell["value"] = clock(cell["value"])
    return cells


def plain_cells(tiles: list[dict[str, str]]) -> list[dict[str, str]]:
    """Every value of a hazard bulletin as a cell, the wind direction with its speed."""
    by = _by_label(tiles)
    joined = "Wind direction" in by and "Wind speed" in by
    cells = []
    for tile in tiles:
        if joined and tile["label"] == "Wind direction":
            continue
        if joined and tile["label"] == "Wind speed":
            tile = tile | {"value": _wind(by)[0], "label": "Wind"}
        cells.append(tile | {"icon": TIDE_ICONS.get(tile["icon"], tile["icon"])})
    return cells


def marine_conditions(
    tiles: list[dict[str, str]], visibility: str, sky: list[tuple[str, str, str]]
) -> list[dict[str, str]]:
    """The cells of the Marine Forecast, two a row: wind, sea, swell and visibility,
    tides, then `sky`, the sun and moon as (icon, value, label)."""
    by = _by_label(tiles)
    value = {label: found[0]["value"] for label, found in by.items()}
    cells = []

    def add(icon: str, value: str, label: str, more: str = "") -> None:
        if value:
            label = f"{label}, {more}" if more else label
            cells.append({"icon": icon, "value": value, "label": label})

    def bracket(text: str) -> tuple[str, str]:
        """ "1.5–2.5 m (5–8 ft)" as the metres and the feet."""
        first, _, second = text.partition(" (")
        return first, second.replace(")", "", 1)

    wind, gusts = _wind(by)
    waves, feet = bracket(value.get("Wave height", ""))
    sea, (sight, term) = value.get("Sea state", ""), bracket(visibility)
    given = sum(map(bool, (wind, gusts, sea, waves, "Swell" in by, sight)))
    joined = given % 2 == 1 and bool(wind and gusts)
    add("wind", wind, "Wind", f"gusts {gusts}" if joined else "")
    if not joined:
        add("wind", gusts, "Gusts")
    add("waves", sea, "Seas")
    add("wave-height", waves, "Waves", feet)
    if "Swell" in by:
        tile = by["Swell"][0]
        height, feet = bracket(tile["value"])
        add("ship", height, "Swell", ", ".join(filter(None, (tile["more"], feet))))
    add("eye", sight, "Visibility", term)
    _add_tides(cells, by)
    for icon, text, label in sky:
        add(icon, text, label)
    return cells


def _said_after(title: str) -> str:
    """A title inside a sentence: "Rough seas" as "rough seas", an acronym as it is."""
    return title[:1].lower() + title[1:] if title[1:2].islower() else title


# The words an alert may call itself. Anything else, a GMS bulletin too, is an "alert".
PRODUCT_WORDS = ("outlook", "watch", "warning", "advisory")


def _word(item: dict[str, Any]) -> str:
    """The alert's own word. Never "warning" unless it is one."""
    for key in ("product", "noticeType"):
        word = str(item.get(key) or "").strip().lower()
        if word in PRODUCT_WORDS:
            return word
    return "alert"


def name_alerts(items: list[dict[str, Any]]) -> None:
    """The words of each alert's card, tag and legend."""
    for item in items:
        level, title = str(item.get("colour", "")), str(item.get("title", "")).strip()
        name = LEVEL_NAMES.get(level, "")
        # An official title that says its word already ("Hurricane Warning") is not
        # told twice; one that says another word keeps both. With no level to name, any
        # of these words in the title is enough. Such a title keeps its capitals.
        kind, last = _word(item), title.lower().rpartition(" ")[2]
        official = last in (*PRODUCT_WORDS, "alert")
        said = last == kind or (official and not name)
        lead = " ".join(filter(None, (name, "" if said else kind)))
        lead = f"{lead[:1].upper()}{lead[1:]}: " if lead else ""
        item["card"] = f"{lead}{title}"
        item["tag"] = f"{lead}{title if official else _said_after(title)}"
        item["action"] = ACTIONS.get(level, "Level not given")
        likelihood, impact = item.get("likelihood"), item.get("impact")
        item["rating"] = (
            f"{likelihood or 'Not given'} likelihood, "
            f"{str(impact or 'not given').lower()} impact"
            if likelihood or impact
            else "Likelihood and impact not given"
        )


def _touches(item: dict[str, Any], day: str) -> bool:
    try:
        begins = datetime.combine(date.fromisoformat(day), time(0), GRENADA)
    except ValueError:
        return False
    starts = grenada_time(str(item.get("validFrom", "")))
    ends = grenada_time(str(item.get("validTo", "")))
    return not (
        (starts and starts >= begins + timedelta(days=1)) or (ends and ends <= begins)
    )


def day_columns(
    days: list[dict[str, Any]], alerts: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """The next four days, each with the alerts known to touch it.

    A day never says that these are all, or that it has none: the snapshot leaves out a
    bulletin that is published already and starts later.
    """
    columns = []
    for day in days:
        by = _by_label(day["tiles"])
        value = {label: found[0]["value"] for label, found in by.items()}
        words = [day["weather"], value.get("Weather type", "")]
        weather = " ".join(dict.fromkeys(w for w in words if w and w != "—"))
        wind, gusts = _wind(by)
        sea = [value.get("Sea state", "").lower(), value.get("Wave height", "")]
        sun = [clock(value[k]) for k in ("Sunrise", "Sunset") if k in value]
        high, low = (
            value.get(k, "").replace("°C", "°") for k in ("Max temp", "Min temp")
        )
        temperatures = f"{high} / {low}"
        if not (high and low):
            temperatures = f"Highest {high}" if high else f"Lowest {low}" if low else ""
        touching = [a for a in alerts if _touches(a, day.get("date", ""))]
        lines = [
            ("Chance of rain", value.get("Chance of rain", "").lower()),
            ("Wind", ", gusts ".join(filter(None, (wind, gusts)))),
            ("Sea", ", ".join(filter(None, sea))),
            ("Sun", " to ".join(sun)),
        ]
        weather_icon = by["Weather type"][0]["icon"] if "Weather type" in by else ""
        columns.append(
            {
                "label": day["label"],
                "icon": weather_icon or day.get("icon", ""),
                "temperatures": temperatures,
                "weather": weather,
                "lines": [(name, text) for name, text in lines if text],
                "alerts": touching,
            }
        )
    given = any(c["weather"] or c["temperatures"] or c["lines"] for c in columns)
    return columns if given else []


class Plan(NamedTuple):
    """How many alert cards stand on page 1, and the pages the sheet then takes."""

    first: int
    pages: int


def plans(alerts: int, has_days: bool) -> list[Plan]:
    """The layouts to try, the best first. Text is never cut: when none fits, the
    renderer keeps the one with the fewest pages."""
    if not alerts:
        return [Plan(0, 1)]
    whole, moved = Plan(alerts, 1), Plan(0, 2)
    # The next four days leave no room for the cards, and the evening's alerts can be
    # for different days: they stand together on page 2.
    if has_days:
        return [moved]
    return [whole, Plan(2, 2), moved] if alerts > 2 else [whole, moved]


# Space between the blocks in mm, the roomiest first. The text keeps its size until the
# last step, which sets the longest texts smaller (`.dense` in weather.css).
GAPS = (9.0, 7.0, 5.0, 3.5)


def row_height(cells: int, alerts: int) -> float:
    """The Conditions rows fill the box beside the matrix, whose legend has two lines
    when there are two alerts."""
    rows = max(1, (cells + 1) // 2)
    return round(min(16.0, max(10.5, (71.5 if alerts == 2 else 65.0) / rows)), 2)
