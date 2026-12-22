"""CAP image renderer tests (pure Pillow — no DB, no storage, no network)."""

import io
import json
import logging
import time
from collections.abc import Sequence

import pytest
from PIL import Image, ImageChops
from shapely.geometry import Point, shape

from src.cap import images
from src.cap.images import render_area_map, render_social_image
from src.cap.models import CapArea
from src.cap.publish.publishers import area_rings, area_surfaces

_PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
_IDENTIFIER = "EXERCISE-GRD-2026-001"
_AREA_DESC = "EXERCISE: invented area"
_PARISHES = {
    feature["properties"]["id"]: feature["geometry"]
    for feature in json.loads(images.BASEMAP.read_text(encoding="utf-8"))["features"]
}


def _parish_rings(parish_id: str) -> list[list[list[float]]]:
    geometry = _PARISHES[parish_id]
    coordinates = geometry["coordinates"]
    parts = [coordinates] if geometry["type"] == "Polygon" else coordinates
    return [part[0] for part in parts]


def _box(west: float, south: float, east: float, north: float) -> list[list[float]]:
    return [[west, south], [east, south], [east, north], [west, north], [west, south]]


_AREAS = {
    "sea": [_box(-61.68, 12.28, -61.50, 12.42)],
    "parish": _parish_rings("george"),
    "islands": [ring for parish in _PARISHES for ring in _parish_rings(parish)],
}


def _draw(
    polygons: list[list[list[float]]],
    severity: str = "Severe",
    circles: Sequence[dict[str, float]] = (),
    surfaces: Sequence[list[list[list[float]]]] = (),
) -> bytes | None:
    return render_area_map(
        polygons=polygons,
        identifier=_IDENTIFIER,
        area_desc=_AREA_DESC,
        severity=severity,
        circles=circles,
        surfaces=surfaces,
    )


def _outline(polygons: list[list[list[float]]]) -> bytes | None:
    return images._render_outline(
        polygons=polygons, identifier=_IDENTIFIER, area_desc=_AREA_DESC
    )


def _open(png: bytes | None) -> Image.Image:
    assert png is not None
    assert png[:8] == _PNG_MAGIC
    img = Image.open(io.BytesIO(png))
    assert img.size == (1000, 1000)
    assert img.mode == "RGB"
    return img


def _is_map(png: bytes | None) -> bool:
    return _open(png).getpixel((5, 500)) == images._SEA


def test_render_social_image_returns_png() -> None:
    png = render_social_image(
        identifier="GRD-2026-001",
        headline="Flash Flood Warning for St. George's and surrounding parishes",
        severity="Severe",
        area_desc="St. George's",
    )
    assert png[:8] == _PNG_MAGIC
    assert len(png) > 500


@pytest.mark.parametrize("name", list(_AREAS))
def test_area_map_is_drawn_over_the_islands_within_limits(name: str) -> None:
    started = time.perf_counter()
    png = _draw(_AREAS[name])
    elapsed = time.perf_counter() - started
    assert _is_map(png)
    assert png is not None
    assert len(png) < 300_000
    assert elapsed < 5


@pytest.mark.parametrize("severity", ["Extreme", "Severe", "Moderate", "Minor"])
def test_area_map_uses_the_severity_colour(severity: str) -> None:
    img = _open(_draw(_AREAS["sea"], severity=severity))
    colours = {colour for _, colour in img.getcolors(1_000_000) or []}
    assert images._SEVERITY_BG[severity] in colours


def test_circle_area_is_drawn_on_the_map() -> None:
    assert _is_map(_draw([], circles=[{"lat": 12.05, "lon": -61.75, "radius": 8.0}]))


@pytest.mark.parametrize(
    "polygons",
    [
        [[[-61.75, 12.05], [-61.70, 12.10]]],  # two points enclose nothing
        [[[-61.75, 12.05], [-61.74, 12.06], [-61.73, 12.07], [-61.75, 12.05]]],  # line
        [_box(0.0, 0.0, 1.0, 1.0)],  # nowhere near Grenada
    ],
)
def test_no_usable_shape_falls_back_to_the_outline_image(
    polygons: list[list[list[float]]],
) -> None:
    png = _draw(polygons)
    assert png == _outline(polygons)
    assert not _is_map(png)


@pytest.mark.parametrize(
    "circles", [[], [{"lat": 12.05, "lon": -61.75, "radius": 0.0}]]
)
def test_no_geometry_returns_none(circles: list[dict[str, float]]) -> None:
    assert _draw([], circles=circles) is None


def test_drawing_failure_logs_and_keeps_the_outline_image(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    def broken() -> None:
        raise OSError("base map unreadable")

    monkeypatch.setattr(images, "_basemap", broken)
    with caplog.at_level(logging.ERROR, logger="src.cap.images"):
        png = _draw(_AREAS["parish"])
    assert png == _outline(_AREAS["parish"])
    assert [r.levelname for r in caplog.records] == ["ERROR"]


@pytest.mark.parametrize(
    ("town", "parish"),
    [
        ("St. George's", "george"),
        ("Gouyave", "john"),
        ("Victoria", "mark"),
        ("Sauteurs", "patrick"),
        ("Grenville", "andrew"),
        ("Hillsborough", "carriacou-pm"),
    ],
)
def test_town_dots_sit_in_their_parish(town: str, parish: str) -> None:
    lon, lat = next((t[1], t[2]) for t in images.TOWNS if t[0] == town)
    # Within about 700 m: the outlines are simplified and the towns are on the coast.
    assert shape(_PARISHES[parish]).distance(Point(lon, lat)) < 0.0065


def test_area_outlines_are_read_from_every_geometry_field() -> None:
    ring = _box(-61.7, 12.0, -61.6, 12.1)
    hole = _box(-61.67, 12.03, -61.63, 12.07)
    area = CapArea(
        area_desc="EXERCISE",
        polygons=[ring],
        multipolygons=[[ring, ring]],
        geometry={"type": "MultiPolygon", "coordinates": [[ring, hole]]},
    )
    assert area_rings(area) == [ring, ring, ring]
    assert area_surfaces(area) == [[ring, hole]]
    area.geometry = {"type": "Polygon", "coordinates": [ring, hole]}
    assert area_surfaces(area) == [[ring, hole]]


def test_hole_in_a_geojson_area_is_left_unshaded() -> None:
    outer = _box(-61.70, 12.26, -61.46, 12.42)  # open sea
    hole = _box(-61.62, 12.30, -61.54, 12.38)
    solid = _open(_draw([], surfaces=[[outer]]))
    holed = _open(_draw([], surfaces=[[outer, hole]]))
    changed = ImageChops.difference(solid, holed).getbbox()
    assert changed is not None
    left, top, right, bottom = changed
    centre = ((left + right) // 2, (top + bottom) // 2)
    assert solid.getpixel(centre) != images._SEA
    assert holed.getpixel(centre) == images._SEA


def test_fallback_outline_includes_circles(monkeypatch: pytest.MonkeyPatch) -> None:
    def broken() -> None:
        raise OSError("base map unreadable")

    monkeypatch.setattr(images, "_basemap", broken)
    circle = {"lat": 12.05, "lon": -61.75, "radius": 8.0}
    png = _draw([], circles=[circle])
    assert png == _outline(images._circle_rings([circle]))
    assert not _is_map(png)
