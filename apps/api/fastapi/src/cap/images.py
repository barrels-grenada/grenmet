"""Generate alert images with Pillow only — no external tile service (no OSM ToS,
no network). Used by the social-image and static-map publishers.
"""

from __future__ import annotations

import io
from collections.abc import Callable, Sequence

from PIL import Image, ImageDraw, ImageFont
from shapely.geometry import MultiPoint

from src.cap.picture import font, heading, longest_that_fits


def _font() -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    return ImageFont.load_default()


_CARD_WIDTH, _CARD_HEIGHT, _CARD_PAD = 1200, 630, 60
_MORE = "see the full warning"
# Text is cut to this before it is measured, which keeps drawing time bounded.
_MAX_TEXT = 600
_MAX_AREAS = 100


def _characters(text: str, measure: Callable[[str], float], width: int) -> int:
    """How many of the first characters of ``text`` fit in ``width``."""
    return longest_that_fits(len(text), lambda n: measure(text[:n]) <= width)


def _lines(text: str, size: int, count: int) -> list[str] | None:
    """``text`` wrapped to the card in at most ``count`` lines, or None if too long."""
    if len(text) > count * 200:  # far more than fits: not worth measuring
        return None
    width = _CARD_WIDTH - 2 * _CARD_PAD
    measure = font(size).getlength
    lines: list[str] = []
    rest = text
    while rest and len(lines) < count:
        end = _characters(rest, measure, width)
        if end < len(rest) and (space := rest.rfind(" ", 0, end + 1)) > 0:
            end = space
        lines.append(rest[: max(end, 1)].strip())
        rest = rest[max(end, 1) :].strip()
    return None if rest else lines


def _headline_lines(headline: str) -> list[str]:
    words = " ".join(headline[:_MAX_TEXT].split()).split(" ")
    whole = len(headline) <= _MAX_TEXT
    if whole and (lines := _lines(" ".join(words), 40, 4)) is not None:
        return lines

    def cut(n: int) -> list[str] | None:
        return _lines(f"{' '.join(words[:n])} ({_MORE})", 40, 4)

    return cut(longest_that_fits(len(words), lambda n: cut(n) is not None)) or []


def _area_lines(names: Sequence[str]) -> list[str]:
    """Every area by name, or as many as fit and where to find the rest."""
    unique = list(
        dict.fromkeys(" ".join(name[:_MAX_TEXT].split()) for name in names[:_MAX_AREAS])
    )
    whole = len(names) <= _MAX_AREAS and all(len(n) <= _MAX_TEXT for n in names)
    if whole and (lines := _lines("; ".join(unique), 30, 3)) is not None:
        return lines

    def some(n: int) -> list[str] | None:
        if not n:
            return _lines(f"For the areas, {_MORE}.", 30, 3)
        named = "; ".join(unique[:n])
        return _lines(f"{named}; and more areas: {_MORE}.", 30, 3)

    return some(longest_that_fits(len(unique), lambda n: some(n) is not None)) or []


def render_social_image(
    *,
    identifier: str,
    headline: str,
    severities: Sequence[str],
    message_type: str,
    area_names: Sequence[str],
) -> bytes:
    """1200x630 card in the warning's colour, for social sharing."""
    top = heading(severities, message_type)
    img = Image.new("RGB", (_CARD_WIDTH, _CARD_HEIGHT), top.color)
    draw = ImageDraw.Draw(img)

    def write(y: int, text: str, size: int, shade: int = 255) -> None:
        draw.text((_CARD_PAD, y), text, fill=(shade, shade, shade), font=font(size))

    write(40, top.title, 68)
    for row, line in enumerate(_headline_lines(headline)):
        write(150 + row * 54, line, 40)
    for row, line in enumerate(_area_lines(area_names)):
        write(400 + row * 42, line, 30, 240)
    write(_CARD_HEIGHT - 66, identifier[:80], 22, 225)
    return _to_png(img)


def render_area_map(
    *, polygons: list[list[list[float]]], identifier: str, area_desc: str
) -> bytes | None:
    """Schematic render of area polygons (lon/lat rings) on a plain canvas.

    Returns None when there is no usable geometry. No basemap/tiles are fetched.
    """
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
