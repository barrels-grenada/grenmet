"""Generate alert images with Pillow only — no external tile service (no OSM ToS,
no network). Used by the social-image and static-map publishers.
"""

from __future__ import annotations

import io
from collections.abc import Sequence

from PIL import Image, ImageDraw, ImageFont
from shapely.geometry import MultiPoint

from src.cap.picture import (
    SEE_FULL,
    Part,
    Standing,
    area_lines,
    characters_that_fit,
    clean,
    font,
    other_lines,
    summarise,
    text_lines,
    when,
)


def _font() -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    return ImageFont.load_default()


_CARD_WIDTH, _CARD_HEIGHT, _CARD_PAD = 1200, 630, 60


def render_social_image(
    *,
    identifier: str,
    message_type: str,
    parts: Sequence[Part],
    standing: Standing = "current",
) -> bytes:
    """1200x630 card in the warning's colour, for social sharing."""
    said = summarise(parts, message_type, standing)
    width = _CARD_WIDTH - 2 * _CARD_PAD
    img = Image.new("RGB", (_CARD_WIDTH, _CARD_HEIGHT), said.color)
    draw = ImageDraw.Draw(img)

    def write(y: int, text: str, size: int, shade: int = 255) -> None:
        draw.text((_CARD_PAD, y), text, fill=(shade, shade, shade), font=font(size))

    size = 68
    while size > 40 and font(size).getlength(said.title) > width:
        size -= 4
    write(32, said.title, size)
    for row, line in enumerate(text_lines(said.headline, 40, width, 3)):
        write(136 + row * 52, line, 40)
    if said.until:
        write(300, f"Until {when(said.until)} (Grenada time)", 30)
    for row, line in enumerate(area_lines(said.areas, 30, width, 3)):
        write(356 + row * 42, line, 30)
    for row, line in enumerate(other_lines(said.others, 26, width, 2)):
        write(488 + row * 36, line, 26, 240)
    if said.incomplete:
        write(560, f"Some text cannot be shown: {SEE_FULL}.", 22, 240)
    reference, _ = clean(identifier, 200)
    if characters_that_fit(reference, 20, width) < len(reference):
        reference = f"{reference[: characters_that_fit(reference, 20, width - 40)]}…"
    write(_CARD_HEIGHT - 36, reference, 20, 225)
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
