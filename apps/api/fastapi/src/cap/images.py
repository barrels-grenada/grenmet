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
from functools import lru_cache
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont
from shapely.geometry import MultiPoint, Polygon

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


Ring = list[list[float]]
Bounds = tuple[float, float, float, float]  # min_lon, min_lat, max_lon, max_lat
Color = tuple[int, int, int]
Points = list[tuple[float, float]]

MAP_CREDIT = "Boundaries: geoBoundaries, © OpenStreetMap contributors (ODbL)"
BASEMAP = Path(__file__).parent / "basemap" / "grenada_parishes.geojson"

# Approximate town centres (lon, lat) and the side of the dot the name sits on.
TOWNS: tuple[tuple[str, float, float, str], ...] = (
    ("St. George's", -61.749, 12.056, "left"),
    ("Gouyave", -61.730, 12.163, "left"),
    ("Victoria", -61.706, 12.190, "left"),
    ("Sauteurs", -61.639, 12.227, "above"),
    ("Grenville", -61.625, 12.122, "right"),
    ("Hillsborough", -61.457, 12.482, "left"),
)

_PARISH_NAMES = {
    "andrew": "ST. ANDREW",
    "david": "ST. DAVID",
    "george": "ST. GEORGE",
    "john": "ST. JOHN",
    "mark": "ST. MARK",
    "patrick": "ST. PATRICK",
}

# Parish names that would sit on a town name at the middle of the parish.
_PARISH_LABELS = {"george": (-61.724, 12.033), "mark": (-61.692, 12.177)}

_WIDTH = _HEIGHT = 1000
_TOP, _BOTTOM = 90, 90  # header and footer bands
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
_FILL_ALPHA = 115


def render_area_map(
    *,
    polygons: list[Ring],
    identifier: str,
    area_desc: str,
    severity: str = "Unknown",
    circles: Sequence[dict[str, float]] = (),
    surfaces: Sequence[list[Ring]] = (),
) -> bytes | None:
    """The warning area drawn over a map of Grenada, Carriacou and Petite Martinique.

    ``surfaces`` are GeoJSON polygons: an outer ring, then any holes, which are
    left unshaded. Falls back to the outline alone when there is no shape to place on the map or
    drawing the map fails, so a fault here never stops the image. Returns None
    when there is no geometry at all.
    """
    outlines = [*polygons, *(ring for surface in surfaces for ring in surface)]
    try:
        round_rings = _circle_rings(circles)
        outlines += round_rings
        shapes: list[list[Points]] = []
        for rings in [*([ring] for ring in [*polygons, *round_rings]), *surfaces]:
            usable = [_points(ring) for ring in rings]
            if usable and _encloses(usable[0]):
                shapes.append([usable[0], *filter(_encloses, usable[1:])])
        if shapes:
            png = _render_on_map(
                shapes=shapes,
                identifier=identifier,
                area_desc=area_desc,
                severity=severity,
            )
            if png is not None:
                return png
    except Exception as exc:
        logger.exception(
            "Warning map drawing failed; using the outline image",
            extra={"error_type": type(exc).__name__},
        )
    return _render_outline(
        polygons=outlines, identifier=identifier, area_desc=area_desc
    )


def _points(ring: Ring) -> Points:
    return [
        (p[0], p[1])
        for p in ring
        if len(p) >= 2 and math.isfinite(p[0]) and math.isfinite(p[1])
    ]


def _encloses(points: Points) -> bool:
    return len(set(points)) >= 3 and Polygon(points).convex_hull.area > _MIN_AREA_DEG2


def _circle_rings(circles: Sequence[dict[str, float]]) -> list[Ring]:
    """Each circle with a centre and a radius as a ring of 90 points."""
    rings: list[Ring] = []
    for circle in circles:
        lon, lat = circle.get("lon", math.nan), circle.get("lat", math.nan)
        radius = circle.get("radius", 0.0)
        if not all(map(math.isfinite, (lon, lat, radius))) or radius <= 0:
            continue
        d_lat = radius / _KM_PER_DEGREE
        d_lon = d_lat / max(math.cos(math.radians(lat)), 0.01)
        rings.append(
            [
                [
                    lon + d_lon * math.cos(math.tau * step / 90),
                    lat + d_lat * math.sin(math.tau * step / 90),
                ]
                for step in range(90)
            ]
        )
    return rings


@lru_cache(maxsize=1)
def _basemap() -> tuple[tuple[str, tuple[tuple[tuple[float, float], ...], ...]], ...]:
    """(parish id, outer rings) for each feature of the bundled boundaries."""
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
        parishes.append((feature["properties"]["id"], rings))
    return tuple(parishes)


def _bounds(points: list[tuple[float, float]]) -> Bounds:
    lons, lats = [p[0] for p in points], [p[1] for p in points]
    return min(lons), min(lats), max(lons), max(lats)


def _view(outers: list[Points]) -> Bounds | None:
    """All three islands, widened to take in shapes nearby; None if all are far off."""
    west, south, east, north = _bounds(
        [p for _, rings in _basemap() for ring in rings for p in ring]
    )
    limit = (
        west - _REACH_DEG,
        south - _REACH_DEG,
        east + _REACH_DEG,
        north + _REACH_DEG,
    )
    seen = False
    for outer in outers:
        s_west, s_south, s_east, s_north = _bounds(outer)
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
    return (
        west - _MARGIN_DEG,
        south - _MARGIN_DEG,
        east + _MARGIN_DEG,
        north + _MARGIN_DEG,
    )


def _render_on_map(
    *,
    shapes: list[list[Points]],
    identifier: str,
    area_desc: str,
    severity: str,
) -> bytes | None:
    view = _view([shape[0] for shape in shapes])
    if view is None:
        return None
    west, south, east, north = view
    lon_scale = math.cos(math.radians((south + north) / 2))
    map_height = _HEIGHT - _TOP - _BOTTOM
    scale = min(_WIDTH / ((east - west) * lon_scale), map_height / (north - south))

    def project(lon: float, lat: float) -> tuple[float, float]:
        return (
            _WIDTH / 2 + (lon - (west + east) / 2) * lon_scale * scale,
            _TOP + map_height / 2 - (lat - (south + north) / 2) * scale,
        )

    def big(ring: Sequence[tuple[float, float]]) -> list[tuple[float, float]]:
        return [(x * _SCALE, y * _SCALE) for x, y in (project(*p) for p in ring)]

    color = _SEVERITY_BG.get(severity, _SEVERITY_BG["Unknown"])
    size = (_WIDTH * _SCALE, _HEIGHT * _SCALE)
    img = Image.new("RGB", size, _SEA)
    draw = ImageDraw.Draw(img)
    land = [big(ring) for _, rings in _basemap() for ring in rings]
    for ring in land:
        draw.polygon(ring, fill=_LAND)

    # One mask for every shape, so overlapping areas are not shaded twice.
    mask = Image.new("L", size, 0)
    for outer, *holes in shapes:
        # Holes are cut from their own polygon only, not from another one over them.
        own = Image.new("L", size, 0)
        own_draw = ImageDraw.Draw(own)
        own_draw.polygon(big(outer), fill=_FILL_ALPHA)
        for hole in holes:
            own_draw.polygon(big(hole), fill=0)
        mask = ImageChops.lighter(mask, own)
    img = Image.composite(Image.new("RGB", size, color), img, mask)
    draw = ImageDraw.Draw(img)

    for ring in land:
        draw.line([*ring, ring[0]], fill=_BORDER, width=2 * _SCALE, joint="curve")
    _draw_coast(img, land)
    for points in (ring for shape in shapes for ring in shape):
        ring = big(points)
        closed = [*ring, ring[0], ring[1]]
        draw.line(closed, fill=_WHITE, width=8 * _SCALE, joint="curve")
        draw.line(closed, fill=color, width=4 * _SCALE, joint="curve")

    img = img.resize((_WIDTH, _HEIGHT), Image.Resampling.LANCZOS)
    draw = ImageDraw.Draw(img)
    _draw_labels(draw, project)
    _draw_bands(
        draw,
        identifier=identifier,
        area_desc=area_desc,
        severity=severity,
        color=color,
    )
    return _to_png(img)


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


def _draw_labels(
    draw: ImageDraw.ImageDraw, project: Callable[[float, float], tuple[float, float]]
) -> None:
    def label(
        xy: tuple[float, float], text: str, size: int, fill: Color, anchor: str
    ) -> None:
        draw.text(
            xy,
            text,
            fill=fill,
            font=ImageFont.load_default(size),
            anchor=anchor,
            stroke_width=3,
            stroke_fill=_WHITE,
        )

    for parish_id, rings in _basemap():
        if name := _PARISH_NAMES.get(parish_id):
            point = Polygon(max(rings, key=len)).representative_point()
            lon, lat = _PARISH_LABELS.get(parish_id, (point.x, point.y))
            label(project(lon, lat), name, 14, _MUTED, "mm")
        else:  # Carriacou and Petite Martinique share one boundary feature.
            islands = sorted((Polygon(r) for r in rings), key=lambda p: -p.area)
            west, south, east, _ = islands[0].bounds
            x, y = project((west + east) / 2, south)
            label((x, y + 8), "Carriacou", 20, _INK, "mt")
            little = max(islands, key=lambda p: p.centroid.x).centroid
            x, y = project(little.x, little.y)
            label((x, y - 24), "Petite Martinique", 18, _INK, "ms")

    offsets = {
        "left": (-9, 0, "rm"),
        "right": (9, 0, "lm"),
        "above": (0, -9, "ms"),
    }
    for name, lon, lat, side in TOWNS:
        x, y = project(lon, lat)
        draw.ellipse((x - 5, y - 5, x + 5, y + 5), fill=_INK, outline=_WHITE, width=2)
        dx, dy, anchor = offsets[side]
        label((x + dx, y + dy), name, 18, _INK, anchor)


def _draw_bands(
    draw: ImageDraw.ImageDraw,
    *,
    identifier: str,
    area_desc: str,
    severity: str,
    color: Color,
) -> None:
    """Severity and identifier above the map; area and map credit below it."""
    draw.rectangle((0, 0, _WIDTH, _TOP - 1), fill=_WHITE)
    draw.rectangle((0, _HEIGHT - _BOTTOM, _WIDTH, _HEIGHT), fill=_WHITE)
    draw.rectangle((0, 0, _WIDTH, 8), fill=color)
    draw.rectangle((20, 30, 56, 66), fill=color)
    title = (
        f"{severity.upper()} ALERT"
        if severity in _SEVERITY_BG and severity != "Unknown"
        else "ALERT"
    )
    draw.text((70, 48), title, fill=_INK, font=ImageFont.load_default(30), anchor="lm")
    draw.text(
        (_WIDTH - 20, 48),
        identifier[:48],
        fill=_INK,
        font=ImageFont.load_default(18),
        anchor="rm",
    )
    area_font = ImageFont.load_default(22)
    text = " ".join(area_desc.split())
    if area_font.getlength(text) > _WIDTH - 40:
        while text and area_font.getlength(f"{text}...") > _WIDTH - 40:
            text = text[:-1]
        text = f"{text}..."
    draw.text(
        (20, _HEIGHT - _BOTTOM + 30), text, fill=_INK, font=area_font, anchor="lm"
    )
    draw.text(
        (_WIDTH - 20, _HEIGHT - 20),
        MAP_CREDIT,
        fill=_INK,
        font=ImageFont.load_default(15),
        anchor="rm",
    )


def _render_outline(
    *, polygons: list[Ring], identifier: str, area_desc: str
) -> bytes | None:
    """The area outlines on a plain canvas: the fallback when no map can be drawn."""
    points = [pt for ring in polygons for pt in ring if len(pt) >= 2]
    if not points:
        return None

    width, height, pad = 1000, 1000, 60
    # bbox via shapely (minx, miny, maxx, maxy) over all geometry points
    min_lon, min_lat, max_lon, max_lat = MultiPoint(
        [(p[0], p[1]) for p in points]
    ).bounds
    span_lon = (max_lon - min_lon) or 1e-6
    span_lat = (max_lat - min_lat) or 1e-6

    def project(pt: list[float]) -> tuple[float, float]:
        x = pad + (pt[0] - min_lon) / span_lon * (width - 2 * pad)
        # Flip latitude so north is up.
        y = pad + (max_lat - pt[1]) / span_lat * (height - 2 * pad)
        return (x, y)

    img = Image.new("RGB", (width, height), (245, 245, 245))
    draw = ImageDraw.Draw(img)
    for ring in polygons:
        projected = [project(pt) for pt in ring if len(pt) >= 2]
        if len(projected) >= 2:
            draw.line([*projected, projected[0]], fill=(180, 30, 30), width=3)
    draw.text((20, 20), identifier, fill=(40, 40, 40), font=_font())
    draw.text((20, height - 30), area_desc[:120], fill=(40, 40, 40), font=_font())
    return _to_png(img)


def _to_png(img: Image.Image) -> bytes:
    buffer = io.BytesIO()
    img.save(buffer, format="PNG")
    return buffer.getvalue()
