"""Generate alert images with Pillow only — no external tile service (no OSM ToS,
no network). Used by the social-image and static-map publishers. The static map's
base map is the file in ``basemap/`` (source and licence in ``basemap/NOTICE.md``).
"""

from __future__ import annotations

import io
import json
import logging
import math
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from functools import lru_cache
from pathlib import Path
from typing import Any

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont
from shapely.geometry import LineString, Polygon, box
from shapely.ops import unary_union

from src.cap.geo import circle_values
from src.cap.picture import (
    CANCELLED_COLOR,
    MAX_TEXT,
    SEE_FULL,
    SEVERITY_COLORS,
    SEVERITY_ORDER,
    Heading,
    font,
    heading,
    severity_rank,
    text_lines,
)
from src.cap.picture import area_lines as area_text_lines
from src.utils.timezones import GRENADA

logger = logging.getLogger(__name__)

_SEVERITY_BG: dict[str, tuple[int, int, int]] = {
    "Extreme": (153, 0, 0),
    "Severe": (204, 85, 0),
    "Moderate": (191, 144, 0),
    "Minor": (90, 110, 40),
    "Unknown": (60, 60, 60),
}


def _font() -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    return ImageFont.load_default()


def _wrap(text: str, width: int) -> list[str]:
    words = text.split()
    lines: list[str] = []
    current = ""
    for word in words:
        candidate = f"{current} {word}".strip()
        if len(candidate) > width:
            if current:
                lines.append(current)
            current = word
        else:
            current = candidate
    if current:
        lines.append(current)
    return lines[:8]


def render_social_image(
    *, identifier: str, headline: str, severity: str, area_desc: str
) -> bytes:
    """1200x630 severity-coloured card suitable for social sharing."""
    width, height = 1200, 630
    img = Image.new("RGB", (width, height), _SEVERITY_BG.get(severity, (60, 60, 60)))
    draw = ImageDraw.Draw(img)
    font = _font()

    draw.text((60, 50), f"{severity.upper()} ALERT", fill=(255, 255, 255), font=font)
    y = 120
    for line in _wrap(headline, 60):
        draw.text((60, y), line, fill=(255, 255, 255), font=font)
        y += 26
    draw.text((60, height - 90), area_desc[:120], fill=(235, 235, 235), font=font)
    draw.text((60, height - 50), identifier, fill=(200, 200, 200), font=font)
    return _to_png(img)


Points = list[tuple[float, float]]
Bounds = tuple[float, float, float, float]  # min_lon, min_lat, max_lon, max_lat
Color = tuple[int, int, int]
Project = Callable[[float, float], tuple[float, float]]
Font = ImageFont.ImageFont | ImageFont.FreeTypeFont

MAP_CREDIT = (
    "Map adapted from geoBoundaries, © OpenStreetMap contributors, "
    "creativecommons.org/licenses/by-sa/2.0"
)
BASEMAP = Path(__file__).parent / "basemap" / "grenada_parishes.geojson"
PARISH_GEOCODE = "ISO3166-2:GD"  # as catalogue.GEOCODE_NAME
OUTSIDE_NOTE = "Also covers an area outside this map"
# Limits that keep drawing time bounded; above them the picture is text only.
MAX_SHAPES = 200
MAX_POINTS = 20_000
MAX_RADIUS_KM = 1000.0
_MAX_EVENTS = 12  # hazard names under one severity

# Town centres (lon, lat), sources in ``basemap/NOTICE.md``, in the order their
# names are placed, each with the side of the dot tried first.
TOWNS: tuple[tuple[str, float, float, str], ...] = (
    ("St. George's", -61.749, 12.056, "left"),
    ("Hillsborough", -61.457, 12.482, "left"),
    ("Grenville", -61.6264, 12.1192, "right"),
    ("Sauteurs", -61.6392, 12.2183, "above"),
    ("Gouyave", -61.7300, 12.1664, "left"),
    ("Victoria", -61.7000, 12.1833, "left"),
)

_PARISH_NAMES = {
    "andrew": "ST. ANDREW",
    "david": "ST. DAVID",
    "george": "ST. GEORGE",
    "john": "ST. JOHN",
    "mark": "ST. MARK",
    "patrick": "ST. PATRICK",
}
# Lowest first: areas are drawn in this order, so the most severe is on top.
_WIDTH = _HEIGHT = 1000
_SCALE = 2  # the map is drawn larger and scaled down to smooth its edges
_MARGIN_DEG = 0.02
# A shape further than this from the islands does not stretch the map.
_REACH_DEG = 0.6
_KM_PER_DEGREE = 111.32
# About a square metre: rounding gives points in a straight line a tiny area.
_MIN_AREA_DEG2 = 1e-10

_SEA: Color = (207, 227, 240)
_LAND: Color = (242, 238, 224)
_BORDER: Color = (150, 145, 130)
_COAST: Color = (70, 80, 90)
_INK: Color = (30, 35, 40)
_MUTED: Color = (105, 100, 90)
_WHITE: Color = (255, 255, 255)
_CANCELLED: Color = (125, 125, 125)
_FILL_ALPHA = 115
_EDGE_PX = 5  # half the drawn width of the warning outline and its casing
_SMALL_PX = 18  # a shape narrower than this gets a marker of its own
_MARKER_PX = 12


@dataclass(frozen=True)
class AreaShapes:
    """One CAP area as stored. Only what the published XML carries is drawn."""

    area_desc: str
    polygons: Any = ()
    multipolygons: Any = ()
    circles: Any = ()
    geocodes: Any = ()


@dataclass(frozen=True)
class InfoBlock:
    severity: str
    event: str
    expires: datetime | None
    areas: tuple[AreaShapes, ...]
    starts: datetime | None = None  # onset, else effective


@dataclass(frozen=True)
class _Summary:
    """The words on the picture, shared by the map and the text-only picture."""

    identifier: str
    title: str
    color: Color
    hazards: tuple[tuple[Color | None, str], ...]
    areas: tuple[str, ...]
    times: tuple[str, ...]


@dataclass(frozen=True)
class _Shape:
    severity: str
    points: Points


class _NotDrawable(Exception):
    """The map would not show the whole warning."""


@dataclass(frozen=True)
class _Label:
    text: str
    xy: tuple[float, float]
    anchor: str
    size: int
    fill: Color
    box: tuple[float, float, float, float]
    leader: tuple[float, float] | None = None  # the dot a distant name belongs to


def render_area_map(
    *,
    identifier: str,
    sent: datetime | None,
    message_type: str,
    blocks: Sequence[InfoBlock],
) -> bytes | None:
    """The warning areas over a map of Grenada, Carriacou and Petite Martinique.

    A map is drawn only when it can show every area of every info block: polygons,
    circles and parish codes. Otherwise, and on any fault, the picture carries the
    words and no shading. Returns None when the warning has no area at all.
    """
    if not any(block.areas for block in blocks):
        return None
    top = heading((block.severity for block in blocks), message_type)
    try:
        summary = _summary(identifier, sent, top, blocks)
    except Exception as exc:
        logger.exception(
            "Warning picture words failed; keeping the title only",
            extra={"error_type": type(exc).__name__},
        )
        summary = _Summary(str(identifier)[:80], top.title, top.color, (), (), ())
    try:
        png = _render_on_map(_shapes(blocks), summary, cancelled=top.cancelled)
        if png is not None:
            return png
        logger.warning("Warning map not drawn: every area is off the map")
    except _NotDrawable as exc:
        logger.warning("Warning map not drawn: %s", str(exc))
    except Exception as exc:
        logger.exception(
            "Warning map drawing failed; using the text picture",
            extra={"error_type": type(exc).__name__},
        )
    return _render_text(summary)


def _clean(text: object) -> str:
    """One line, cut far beyond what can be shown; the drawing marks the cut."""
    return " ".join(str(text or "")[: 2 * MAX_TEXT].split())


def _utc(moment: datetime) -> datetime:
    return moment if moment.tzinfo else moment.replace(tzinfo=UTC)


def _when(moment: datetime) -> str:
    try:
        local = _utc(moment).astimezone(GRENADA)
    except OverflowError:  # the first or last hours a date can hold
        return f"({SEE_FULL} for the date)"
    half = "am" if local.hour < 12 else "pm"
    hour = local.hour % 12 or 12
    return f"{local.day} {local:%b %Y}, {hour}:{local:%M} {half}"


def _times(
    sent: datetime | None, cancelled: bool, blocks: Sequence[InfoBlock]
) -> tuple[str, ...]:
    """When it was issued, then when the most severe part starts and ends."""
    times = [f"Issued {_when(sent)}"] if sent else []
    if cancelled:
        return tuple(times)
    ranks = [severity_rank(block.severity) for block in blocks]
    highest = max(ranks)
    worst = [b for b, rank in zip(blocks, ranks, strict=True) if rank == highest]
    # Say which part the times belong to when the warning has several severities.
    label = f"{SEVERITY_ORDER[highest]}: " if len(set(ranks)) > 1 else ""
    ending: list[str] = []
    starts = [_utc(block.starts) for block in worst if block.starts]
    if sent and len(starts) == len(worst) and min(starts) > _utc(sent):
        ending.append(f"Starts {_when(min(starts))}")
    expiries = [_utc(block.expires) for block in worst if block.expires]
    if len(expiries) < len(worst):
        ending.append("Expiry not stated")
    else:
        ending.append(f"Expires {_when(max(expiries))}")
    ending[0] = f"{label}{ending[0]}"
    return (*times, *ending)


def _summary(
    identifier: str,
    sent: datetime | None,
    top: Heading,
    blocks: Sequence[InfoBlock],
) -> _Summary:
    ordered = sorted(blocks, key=lambda block: -severity_rank(block.severity))
    events: dict[str, dict[str, None]] = {}
    for block in ordered:
        names = events.setdefault(SEVERITY_ORDER[severity_rank(block.severity)], {})
        if event := _clean(block.event):
            names[event] = None

    def listed(names: Sequence[str]) -> str:
        text = ", ".join(names[:_MAX_EVENTS])
        return f"{text} and more: {SEE_FULL}" if len(names) > _MAX_EVENTS else text

    hazards: tuple[tuple[Color | None, str], ...]
    if top.cancelled or len(events) == 1:
        joined = dict.fromkeys(name for names in events.values() for name in names)
        hazards = ((None, listed(list(joined))),)
    else:  # each colour is named, with its own severity word
        hazards = tuple(
            (SEVERITY_COLORS[severity], f"{severity}: {listed(list(names))}")
            for severity, names in events.items()
        )
    return _Summary(
        identifier=_clean(identifier)[:80],
        title=top.title,
        color=top.color,
        hazards=hazards,
        areas=tuple(_clean(a.area_desc) for block in ordered for a in block.areas),
        times=_times(sent, top.cancelled, blocks),
    )


def _ring(ring: Any) -> Points:
    """A published ring as points; anything that would not show fails the map."""
    points: Points = []
    for point in ring:
        lon, lat = float(point[0]), float(point[1])
        if not (-180 <= lon <= 180 and -90 <= lat <= 90):
            raise _NotDrawable("a polygon point is not a place")
        points.append((lon, lat))
    if len(set(points)) < 3 or Polygon(points).convex_hull.area <= _MIN_AREA_DEG2:
        raise _NotDrawable("a polygon encloses no area")
    # Filling a ring that crosses or retraces itself would leave parts inside the
    # outline unshaded, so such a warning is shown in words.
    if not LineString([*points, points[0]]).is_simple:
        raise _NotDrawable("a polygon crosses or repeats itself")
    return points


def _circle(circle: Any) -> Points:
    # As the XML publishes it: either field name, and no radius means a point.
    stored_lat, stored_lon, stored_radius = circle_values(circle)
    if stored_lat is None or stored_lon is None:
        raise _NotDrawable("a circle has no centre")
    lat, lon = float(stored_lat), float(stored_lon)
    radius = float(stored_radius or 0)
    if not (-180 <= lon <= 180 and -89 <= lat <= 89 and 0 <= radius <= MAX_RADIUS_KM):
        raise _NotDrawable("a circle is out of range")
    d_lat = radius / _KM_PER_DEGREE
    d_lon = d_lat / math.cos(math.radians(lat))
    return [
        (
            lon + d_lon * math.cos(math.tau * step / 90),
            lat + d_lat * math.sin(math.tau * step / 90),
        )
        for step in range(90)
    ]


def _shapes(blocks: Sequence[InfoBlock]) -> list[_Shape]:
    """Every area of the warning as rings, least severe first."""
    parishes = {iso: rings for _, iso, rings in _basemap()}
    shapes: list[_Shape] = []
    codes: set[tuple[str, str]] = set()
    count = points = 0
    for block in sorted(blocks, key=lambda block: severity_rank(block.severity)):
        for area in block.areas:
            rings = list(area.polygons or ())
            for multipolygon in area.multipolygons or ():
                rings.extend(multipolygon)
            circles = list(area.circles or ())
            area_codes = [
                code["value"]
                for code in area.geocodes or ()
                if code["value_name"] == PARISH_GEOCODE
            ]
            if not (rings or circles or area_codes):
                raise _NotDrawable("an area has no shape or parish code")
            count += len(rings) + len(circles)
            points += sum(len(ring) for ring in rings)
            if count > MAX_SHAPES or points > MAX_POINTS:
                raise _NotDrawable("too many shapes or points")
            shapes += [_Shape(block.severity, _ring(ring)) for ring in rings]
            shapes += [_Shape(block.severity, _circle(c)) for c in circles]
            for code in area_codes:
                if code not in parishes:
                    raise _NotDrawable("a parish code is not on the map")
                if (block.severity, code) not in codes:
                    codes.add((block.severity, code))
                    shapes += [
                        _Shape(block.severity, list(ring)) for ring in parishes[code]
                    ]
    return shapes


@lru_cache(maxsize=1)
def _basemap() -> tuple[
    tuple[str, str, tuple[tuple[tuple[float, float], ...], ...]], ...
]:
    """(parish id, ISO code, outer rings) for each feature of the boundaries."""
    data = json.loads(BASEMAP.read_text(encoding="utf-8"))
    parishes = []
    for feature in data["features"]:
        geometry = feature["geometry"]
        parts = (
            [geometry["coordinates"]]
            if geometry["type"] == "Polygon"
            else geometry["coordinates"]
        )
        rings = tuple(tuple((p[0], p[1]) for p in part[0]) for part in parts)
        properties = feature["properties"]
        parishes.append((properties["id"], properties["isoCode"], rings))
    return tuple(parishes)


def _bounds(points: Sequence[tuple[float, float]]) -> Bounds:
    lons, lats = [p[0] for p in points], [p[1] for p in points]
    return min(lons), min(lats), max(lons), max(lats)


def _view(shapes: list[_Shape]) -> tuple[Bounds, bool] | None:
    """All three islands, widened to take in shapes nearby.

    Also says whether any part of the warning is left outside. None when all of it is.
    """
    west, south, east, north = _bounds(
        [p for _, _, rings in _basemap() for ring in rings for p in ring]
    )
    limit = (
        west - _REACH_DEG,
        south - _REACH_DEG,
        east + _REACH_DEG,
        north + _REACH_DEG,
    )
    seen = outside = False
    for shape in shapes:
        s_west, s_south, s_east, s_north = _bounds(shape.points)
        if (
            s_west < limit[0]
            or s_south < limit[1]
            or s_east > limit[2]
            or s_north > limit[3]
        ):
            outside = True
        if (
            s_east < limit[0]
            or s_west > limit[2]
            or s_north < limit[1]
            or s_south > limit[3]
        ):
            continue
        seen = True
        west = min(west, max(s_west, limit[0]))
        south = min(south, max(s_south, limit[1]))
        east = max(east, min(s_east, limit[2]))
        north = max(north, min(s_north, limit[3]))
    if not seen:
        return None
    view = (
        west - _MARGIN_DEG,
        south - _MARGIN_DEG,
        east + _MARGIN_DEG,
        north + _MARGIN_DEG,
    )
    return view, outside


def _render_on_map(
    shapes: list[_Shape], summary: _Summary, *, cancelled: bool
) -> bytes | None:
    found = _view(shapes)
    if found is None:
        return None
    (west, south, east, north), outside = found
    times = _time_lines(summary.times)
    top = 100 + 40 * len(summary.hazards)
    bottom = 170 + (40 if outside else 0) + 36 * max(len(times) - 1, 0)
    lon_scale = math.cos(math.radians((south + north) / 2))
    map_height = _HEIGHT - top - bottom
    scale = min(_WIDTH / ((east - west) * lon_scale), map_height / (north - south))

    def project(lon: float, lat: float) -> tuple[float, float]:
        return (
            _WIDTH / 2 + (lon - (west + east) / 2) * lon_scale * scale,
            top + map_height / 2 - (lat - (south + north) / 2) * scale,
        )

    def enlarged(ring: Points) -> Points:
        return [(x * _SCALE, y * _SCALE) for x, y in ring]

    def big(ring: Sequence[tuple[float, float]]) -> Points:
        return enlarged([project(*p) for p in ring])

    def color_of(severity: str) -> Color:
        if cancelled:
            return CANCELLED_COLOR
        return SEVERITY_COLORS[SEVERITY_ORDER[severity_rank(severity)]]

    size = (_WIDTH * _SCALE, _HEIGHT * _SCALE)
    img = Image.new("RGB", size, _SEA)
    draw = ImageDraw.Draw(img)
    land = [big(ring) for _, _, rings in _basemap() for ring in rings]
    for ring in land:
        draw.polygon(ring, fill=_LAND)

    # One colour layer and one mask: where areas overlap, the later (more severe)
    # colour replaces the earlier one and the shading is not doubled.
    layer = Image.new("RGB", size)
    mask = Image.new("L", size, 0)
    layer_draw, mask_draw = ImageDraw.Draw(layer), ImageDraw.Draw(mask)
    screen = [
        (shape, _simplified([project(*p) for p in shape.points])) for shape in shapes
    ]
    for shape, points in screen:
        ring = enlarged(points)
        layer_draw.polygon(ring, fill=color_of(shape.severity))
        mask_draw.polygon(ring, fill=_FILL_ALPHA)
    img = Image.composite(layer, img, mask)
    draw = ImageDraw.Draw(img)

    for ring in land:
        draw.line([*ring, ring[0]], fill=_BORDER, width=2 * _SCALE, joint="curve")
    _draw_coast(img, land)
    for shape, points in screen:
        ring = enlarged(points)
        closed = [*ring, ring[0], ring[1]]
        draw.line(closed, fill=_WHITE, width=8 * _SCALE, joint="curve")
        draw.line(closed, fill=color_of(shape.severity), width=4 * _SCALE)

    img = img.resize((_WIDTH, _HEIGHT), Image.Resampling.LANCZOS)
    draw = ImageDraw.Draw(img)
    edges = Image.new("L", img.size, 0)
    edges_draw = ImageDraw.Draw(edges)
    markers: list[tuple[float, float, Color]] = []
    for shape, ring in screen:
        edges_draw.line([*ring, ring[0]], fill=255, width=2 * _EDGE_PX)
        left, upper, right, lower = _bounds(ring)
        if max(right - left, lower - upper) < _SMALL_PX:
            markers.append(
                ((left + right) / 2, (upper + lower) / 2, color_of(shape.severity))
            )
    dots = [project(lon, lat) for _, lon, lat, _ in TOWNS]
    labels = _place_labels(
        project,
        edges,
        markers=[(x, y) for x, y, _ in markers],
        top=top,
        bottom=bottom,
    )
    _draw_labels(draw, labels, dots)
    # Above the names and dots, so that a very small area cannot be hidden.
    for x, y, color in markers:
        for radius, fill in ((_MARKER_PX + 3, _INK), (_MARKER_PX + 2, _WHITE)):
            draw.ellipse((x - radius, y - radius, x + radius, y + radius), fill=fill)
        draw.ellipse(
            (x - _MARKER_PX, y - _MARKER_PX, x + _MARKER_PX, y + _MARKER_PX),
            fill=color,
        )
    _draw_bands(draw, summary, times, top=top, bottom=bottom, outside=outside)
    return _to_png(img)


def _simplified(ring: Points) -> Points:
    """A ring in pixels without the detail under a pixel, which bounds the drawing."""
    simpler = list(LineString([*ring, ring[0]]).simplify(1.0).coords)
    return simpler if len(set(simpler)) >= 3 else ring


def _draw_coast(img: Image.Image, land: list[list[tuple[float, float]]]) -> None:
    """A dark line round each island, leaving the parish borders inside it light."""
    islands = Image.new("L", img.size, 0)
    islands_draw = ImageDraw.Draw(islands)
    for ring in land:
        # The wide edge closes the slivers between simplified neighbouring parishes.
        islands_draw.polygon(ring, fill=255)
        islands_draw.line([*ring, ring[0]], fill=255, width=3 * _SCALE)
    edge = ImageChops.subtract(islands.filter(ImageFilter.MaxFilter(5)), islands)
    img.paste(_COAST, mask=edge)


_STROKE = 3
# Where a name sits round its dot: direction and text anchor.
_SIDES = {
    "left": (-1, 0, "rm"),
    "right": (1, 0, "lm"),
    "above": (0, -1, "md"),
    "below": (0, 1, "ma"),
    "above left": (-0.7, -0.7, "rd"),
    "above right": (0.7, -0.7, "ld"),
    "below left": (-0.7, 0.7, "ra"),
    "below right": (0.7, 0.7, "la"),
}
_GAPS = (10, 26, 46, 70)


def _place_labels(
    project: Project,
    edges: Image.Image,
    *,
    markers: list[tuple[float, float]],
    top: int,
    bottom: int,
) -> list[_Label]:
    """Island, town and parish names, none over another or over a town dot.

    Among the free places for a name, one that does not cross the edge of the
    warning area wins, then, for towns and islands, one in the sea. A name with
    no free place is left out.
    """
    measure = ImageDraw.Draw(Image.new("RGB", (1, 1)))
    dots = [project(lon, lat) for _, lon, lat, _ in TOWNS]
    taken = [box(x - 7, y - 7, x + 7, y + 7) for x, y in dots]
    reach = _MARKER_PX + 3
    taken += [box(x - reach, y - reach, x + reach, y + reach) for x, y in markers]
    frame = box(2, top + 2, _WIDTH - 2, _HEIGHT - bottom - 2)
    placed: list[_Label] = []
    land = unary_union(
        [
            Polygon([project(*p) for p in ring]).buffer(0)
            for _, _, rings in _basemap()
            for ring in rings
        ]
    )

    def crosses_edge(label: _Label) -> bool:
        left, upper, right, lower = label.box
        region = (int(left), int(upper), math.ceil(right), math.ceil(lower))
        return edges.crop(region).getbbox() is not None

    def candidate(
        text: str,
        xy: tuple[float, float],
        anchor: str,
        size: int,
        fill: Color,
        leader: tuple[float, float] | None = None,
    ) -> _Label:
        bounds = measure.textbbox(
            xy,
            text,
            font=font(size),
            anchor=anchor,
            stroke_width=_STROKE,
        )
        return _Label(text, xy, anchor, size, fill, bounds, leader)

    def free(label: _Label) -> bool:
        area = box(*label.box)
        return frame.contains(area) and not any(area.intersects(t) for t in taken)

    def place(options: Sequence[tuple[tuple[float, ...], _Label]]) -> None:
        for _, label in sorted(options, key=lambda option: option[0]):
            if free(label):
                taken.append(box(*label.box))
                placed.append(label)
                return

    def beside(
        text: str,
        dot: tuple[float, float],
        first: str,
        size: int,
        gaps: tuple[int, ...],
    ) -> None:
        options = []
        for rank, side in enumerate([first, *(k for k in _SIDES if k != first)]):
            dx, dy, anchor = _SIDES[side]
            for gap in gaps:
                xy = (dot[0] + dx * gap, dot[1] + dy * gap)
                label = candidate(
                    text, xy, anchor, size, _INK, dot if gap > 26 else None
                )
                area = box(*label.box)
                on_land = round(land.intersection(area).area / area.area, 1)
                options.append(((crosses_edge(label), on_land, gap, rank), label))
        place(options)

    parishes = {parish_id: rings for parish_id, _, rings in _basemap()}
    islands = sorted(
        (Polygon(ring) for ring in parishes["carriacou-pm"]), key=lambda p: -p.area
    )
    west, south, east, _ = islands[0].bounds
    beside("Carriacou", project((west + east) / 2, south), "below", 32, _GAPS)
    little = max(islands, key=lambda p: p.centroid.x).centroid
    beside("Petite Martinique", project(little.x, little.y), "below", 26, _GAPS)

    for (name, _, _, side), dot in zip(TOWNS, dots, strict=True):
        beside(name, dot, side, 30 if name == "St. George's" else 28, _GAPS)

    for parish_id, rings in parishes.items():
        if not (parish_name := _PARISH_NAMES.get(parish_id)):
            continue
        outline = Polygon([project(*p) for p in max(rings, key=len)]).buffer(0)
        middle = outline.representative_point()
        options = []
        for dx in range(-60, 61, 6):
            for dy in range(-60, 61, 6):
                xy = (middle.x + dx, middle.y + dy)
                label = candidate(parish_name, xy, "mm", 16, _MUTED)
                area = box(*label.box)
                if not outline.contains(area.centroid):
                    continue
                outside = round(1 - outline.intersection(area).area / area.area, 1)
                key = (crosses_edge(label), 0, outside, dx * dx + dy * dy)
                options.append((key, label))
        if not any(not key[0] and free(label) for key, label in options):
            # No room clear of the outline: name it from the sea, with a line.
            dot = (middle.x, middle.y)
            for dx in range(-160, 161, 8):
                for dy in range(-104, 105, 8):
                    xy = (middle.x + dx, middle.y + dy)
                    label = candidate(parish_name, xy, "mm", 16, _MUTED, dot)
                    if not land.intersects(box(*label.box)):
                        key = (crosses_edge(label), 1, 0, dx * dx + dy * dy)
                        options.append((key, label))
        place(options)
    return placed


def _draw_labels(
    draw: ImageDraw.ImageDraw,
    labels: list[_Label],
    dots: list[tuple[float, float]],
) -> None:
    for label in labels:
        if label.leader:
            draw.line((label.leader, label.xy), fill=_INK, width=2)
    for x, y in dots:
        draw.ellipse((x - 6, y - 6, x + 6, y + 6), fill=_INK, outline=_WHITE, width=2)
    for label in labels:
        draw.text(
            label.xy,
            label.text,
            fill=label.fill,
            font=font(label.size),
            anchor=label.anchor,
            stroke_width=_STROKE,
            stroke_fill=_WHITE,
        )


def _write(
    draw: ImageDraw.ImageDraw,
    xy: tuple[float, float],
    text: str,
    size: int,
    *,
    width: int = _WIDTH - 40,
    anchor: str = "lm",
) -> None:
    """One line of text, made smaller and then cut short to stay within ``width``."""
    while size > 22 and (len(text) > MAX_TEXT or font(size).getlength(text) > width):
        size -= 2
    lines = text_lines(text, size, width, 1)
    draw.text(xy, "".join(lines), fill=_INK, font=font(size), anchor=anchor)


def _time_lines(times: Sequence[str]) -> list[str]:
    """The times on one line, or the issue time on its own when they do not fit."""
    joined = f"{'. '.join(times)} (Grenada time)"
    if len(times) < 2 or font(26).getlength(joined) <= _WIDTH - 40:
        return [joined] if times else []
    return [f"{times[0]} (Grenada time)", ". ".join(times[1:])]


def _draw_title(draw: ImageDraw.ImageDraw, summary: _Summary) -> None:
    """The colour bar, title and identifier at the top of either picture."""
    draw.rectangle((0, 0, _WIDTH, 10), fill=summary.color)
    draw.rectangle((20, 30, 72, 82), fill=summary.color)
    title_font = font(52)
    draw.text((90, 56), summary.title, fill=_INK, font=title_font, anchor="lm")
    room = _WIDTH - 20 - (90 + title_font.getlength(summary.title) + 30)
    # A reference: made smaller to fit, and left off rather than cut.
    for size in (20, 17, 14):
        if font(size).getlength(summary.identifier) <= room:
            draw.text(
                (_WIDTH - 20, 56),
                summary.identifier,
                fill=_INK,
                font=font(size),
                anchor="rm",
            )
            return


def _draw_bands(
    draw: ImageDraw.ImageDraw,
    summary: _Summary,
    times: list[str],
    *,
    top: int,
    bottom: int,
    outside: bool,
) -> None:
    """Severity and hazard above the map; area, times and credit below it.

    All but the identifier and credit can be read with the picture 350 px wide.
    """
    draw.rectangle((0, 0, _WIDTH, top - 1), fill=_WHITE)
    draw.rectangle((0, _HEIGHT - bottom, _WIDTH, _HEIGHT), fill=_WHITE)
    _draw_title(draw, summary)
    for row, (color, text) in enumerate(summary.hazards):
        y = 114 + row * 40
        left = 20
        if color:
            draw.rectangle((20, y - 14, 48, y + 14), fill=color)
            left = 60
        _write(draw, (left, y), text, 32, width=_WIDTH - 20 - left)
    y = _HEIGHT - bottom + 28
    for line in area_text_lines(summary.areas, 32, _WIDTH - 40, 2):
        _write(draw, (20, y), line, 32)
        y += 40
    y = _HEIGHT - bottom + 112
    if outside:
        _write(draw, (20, y), OUTSIDE_NOTE, 28)
        y += 40
    for line in times:
        _write(draw, (20, y), line, 26)
        y += 36
    draw.text(
        (_WIDTH - 20, _HEIGHT - 16),
        MAP_CREDIT,
        fill=_INK,
        font=font(16),
        anchor="rm",
    )


def _render_text(summary: _Summary) -> bytes:
    """The warning in words alone: no map and no shading."""
    img = Image.new("RGB", (_WIDTH, _HEIGHT), _WHITE)
    draw = ImageDraw.Draw(img)
    _draw_title(draw, summary)
    y = 160
    for color, text in summary.hazards:
        left = 20
        if color:
            draw.rectangle((20, y - 16, 52, y + 16), fill=color)
            left = 66
        _write(draw, (left, y), text, 40, width=_WIDTH - 20 - left)
        y += 56
    y += 30
    for line in area_text_lines(summary.areas, 40, _WIDTH - 40, 6):
        _write(draw, (20, y), line, 40)
        y += 54
    y += 30
    for line in summary.times:
        _write(draw, (20, y), f"{line} (Grenada time)", 32)
        y += 46
    _write(draw, (20, _HEIGHT - 60), "See the full warning for the area.", 32)
    return _to_png(img)


def _to_png(img: Image.Image) -> bytes:
    buffer = io.BytesIO()
    img.save(buffer, format="PNG")
    return buffer.getvalue()
