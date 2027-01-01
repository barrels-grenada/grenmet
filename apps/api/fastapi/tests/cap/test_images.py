"""CAP image renderer tests (pure Pillow — no DB, no storage, no network)."""

import io
import json
import logging
import math
from datetime import UTC, datetime, timedelta

import pytest
from PIL import Image, ImageDraw, ImageFont
from shapely.geometry import LineString, Point, box, shape

from src.cap import images, picture
from src.cap.images import AreaShapes, InfoBlock, render_area_map, render_social_image
from src.cap.models import CapArea, CapInfo, CapSeverity
from src.cap.publish.publishers import map_blocks

_PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
_IDENTIFIER = "EXERCISE-GRD-2026-001"
_SENT = datetime(2026, 12, 21, 19, 0, tzinfo=UTC)
# Naive means UTC, as some stored values are.
_ENDS = datetime(2026, 12, 22, 1, 0, tzinfo=UTC).replace(tzinfo=None)
_NOW = datetime(2026, 12, 21, 20, 0, tzinfo=UTC)  # the clock the pictures get
_TEXT_ONLY = "See the full warning for the area."
_SEVERITIES = ["Extreme", "Severe", "Moderate", "Minor"]
_PARISHES = {
    feature["properties"]["id"]: feature
    for feature in json.loads(images.BASEMAP.read_text(encoding="utf-8"))["features"]
}

type Ring = list[list[float]]


def _box(west: float, south: float, east: float, north: float) -> Ring:
    return [[west, south], [east, south], [east, north], [west, north], [west, south]]


_SEA_BOX = _box(-61.66, 12.28, -61.50, 12.42)


def _dense(points: int) -> Ring:
    """The sea box with its southern edge cut into ``points - 3`` pieces."""
    south = [[-61.66 + 0.16 * i / (points - 3), 12.28] for i in range(points - 3)]
    return [*south, [-61.50, 12.28], [-61.50, 12.42], [-61.66, 12.42]]


def _codes(*parish_ids: str) -> list[dict[str, str]]:
    return [
        {
            "value_name": images.PARISH_GEOCODE,
            "value": _PARISHES[parish_id]["properties"]["isoCode"],
        }
        for parish_id in parish_ids
    ]


def _area(desc: str = "EXERCISE: invented area", **shapes: object) -> AreaShapes:
    return AreaShapes(area_desc=desc, **shapes)


def _block(
    *areas: AreaShapes,
    severity: str = "Severe",
    event: str = "Flash Flood Warning",
    expires: datetime | None = _ENDS,
    starts: datetime | None = None,
) -> InfoBlock:
    return InfoBlock(
        severity=severity, event=event, expires=expires, areas=areas, starts=starts
    )


def _draw(
    *blocks: InfoBlock, cancelled: bool = False, message_type: str = "Alert"
) -> bytes | None:
    return render_area_map(
        identifier=_IDENTIFIER,
        sent=_SENT,
        message_type="Cancel" if cancelled else message_type,
        blocks=blocks,
        now=_NOW,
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


def _drawn_text(
    monkeypatch: pytest.MonkeyPatch,
    *blocks: InfoBlock,
    cancelled: bool = False,
    message_type: str = "Alert",
) -> dict[str, tuple[float, float, float, float]]:
    """The box of every piece of text on the picture, by the text."""
    boxes: list[tuple[str, tuple[float, float, float, float]]] = []
    real = ImageDraw.ImageDraw.text

    def record(
        self: ImageDraw.ImageDraw, xy: tuple[float, float], text: str, **kwargs: object
    ) -> None:
        real(self, xy, text, **kwargs)
        bounds = self.textbbox(
            xy,
            text,
            font=kwargs.get("font"),
            anchor=kwargs.get("anchor"),
            stroke_width=kwargs.get("stroke_width", 0),
        )
        boxes.append((text, bounds))

    with monkeypatch.context() as patched:
        patched.setattr(ImageDraw.ImageDraw, "text", record)
        _draw(*blocks, cancelled=cancelled, message_type=message_type)
    return dict(boxes)


def _drawn_without_names(
    monkeypatch: pytest.MonkeyPatch, *blocks: InfoBlock, cancelled: bool = False
) -> tuple[Image.Image, images.Project]:
    """The map without town and parish names, and its lon/lat to pixel function."""
    seen: list[images.Project] = []
    real = images._place_labels

    def record(project: images.Project, *args: object, **kwargs: object) -> object:
        seen.append(project)
        return real(project, *args, **kwargs)

    with monkeypatch.context() as patched:
        patched.setattr(images, "_place_labels", record)
        patched.setattr(images, "_draw_labels", lambda *_: None)
        img = _open(_draw(*blocks, cancelled=cancelled))
    return img, seen[0]


def _shade(base: images.Color, severity: str) -> images.Color:
    color = picture.SEVERITY_COLORS[severity]
    alpha = images._FILL_ALPHA
    red, green, blue = (
        round((c * alpha + b * (255 - alpha)) / 255)
        for c, b in zip(color, base, strict=True)
    )
    return red, green, blue


def _assert_pixel(
    img: Image.Image, project: images.Project, lon: float, lat: float, want: object
) -> None:
    got = img.getpixel(tuple(round(v) for v in project(lon, lat)))
    assert all(abs(a - b) <= 2 for a, b in zip(got, want, strict=True)), (
        lon,
        lat,
        got,
        want,
    )


# --- the shaded area is where, and as large as, the warning ---


def test_parish_codes_alone_are_shaded(monkeypatch: pytest.MonkeyPatch) -> None:
    """The desk's default choice saves parish codes and no shape."""
    img, project = _drawn_without_names(
        monkeypatch, _block(_area(geocodes=_codes("george")))
    )
    geometry = shape(_PARISHES["george"]["geometry"])
    inside = geometry.representative_point()
    _assert_pixel(img, project, inside.x, inside.y, _shade(images._LAND, "Severe"))
    for neighbour in ("john", "andrew", "david"):
        point = shape(_PARISHES[neighbour]["geometry"]).representative_point()
        _assert_pixel(img, project, point.x, point.y, images._LAND)
    # Just inside and just outside its eastern border.
    lat = 12.05
    across = geometry.intersection(LineString([(-61.9, lat), (-61.5, lat)]))
    east = across.bounds[2]
    _assert_pixel(img, project, east - 0.007, lat, _shade(images._LAND, "Severe"))
    _assert_pixel(img, project, east + 0.009, lat, images._LAND)


@pytest.mark.parametrize("field", ["polygons", "multipolygons"])
def test_polygon_is_shaded_up_to_its_edges(
    monkeypatch: pytest.MonkeyPatch, field: str
) -> None:
    value = [_SEA_BOX] if field == "polygons" else [[_SEA_BOX]]
    img, project = _drawn_without_names(monkeypatch, _block(_area(**{field: value})))
    shaded = _shade(images._SEA, "Severe")
    for lon, lat, d_lon, d_lat in (
        (-61.66, 12.36, -1, 0),
        (-61.50, 12.36, 1, 0),
        (-61.55, 12.42, 0, 1),
        (-61.55, 12.28, 0, -1),
    ):
        step = 0.008
        _assert_pixel(img, project, lon - d_lon * step, lat - d_lat * step, shaded)
        _assert_pixel(img, project, lon + d_lon * step, lat + d_lat * step, images._SEA)


def test_circle_is_shaded_up_to_its_radius(monkeypatch: pytest.MonkeyPatch) -> None:
    lon, lat, radius = -61.56, 12.37, 7.0
    img, project = _drawn_without_names(
        monkeypatch,
        _block(_area(circles=[{"lat": lat, "lon": lon, "radius": radius}])),
    )
    shaded = _shade(images._SEA, "Severe")
    degrees = radius / 110.63  # km per degree of latitude here
    across = degrees / math.cos(math.radians(lat))
    for d_lon, d_lat in ((across, 0), (-across, 0), (0, degrees), (0, -degrees)):
        _assert_pixel(img, project, lon + d_lon * 0.85, lat + d_lat * 0.85, shaded)
        _assert_pixel(img, project, lon + d_lon * 1.15, lat + d_lat * 1.15, images._SEA)


def test_inner_ring_is_shaded_as_the_xml_publishes_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """CAP has no holes: every ring is written as a polygon that is covered."""
    hole = _box(-61.62, 12.32, -61.54, 12.38)
    img, project = _drawn_without_names(
        monkeypatch, _block(_area(multipolygons=[[_SEA_BOX, hole]]))
    )
    _assert_pixel(img, project, -61.58, 12.35, _shade(images._SEA, "Severe"))


def _stored(**fields: object) -> list[InfoBlock]:
    info = CapInfo(
        event="Flash Flood Warning", severity=CapSeverity.SEVERE, expires=_ENDS
    )
    return map_blocks([info], [CapArea(info_id=info.id, area_desc="EX", **fields)])


def test_geometry_the_xml_does_not_carry_is_not_drawn(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    geometry = {"type": "Polygon", "coordinates": [_box(-61.8, 12.3, -61.7, 12.4)]}
    assert not _is_map(_draw(*_stored(geometry=geometry)))
    img, project = _drawn_without_names(
        monkeypatch, *_stored(polygons=[_SEA_BOX], geometry=geometry)
    )
    _assert_pixel(img, project, -61.75, 12.35, images._SEA)


@pytest.mark.parametrize(
    "areas",
    [
        [_area("EXERCISE: low-lying roads")],
        [_area(polygons=[_SEA_BOX]), _area("EXERCISE: and the north")],
        [_area(geocodes=[{"value_name": images.PARISH_GEOCODE, "value": "GD-99"}])],
        [_area(geocodes=[{"value_name": "OTHER", "value": "GD-03"}])],
        [
            _area(
                polygons=[_SEA_BOX],
                geocodes=[{"value_name": images.PARISH_GEOCODE, "value": "GD-99"}],
            )
        ],
        [_area(polygons=[_SEA_BOX, [[-61.75, 12.05], [-61.70, 12.10]]])],
        [_area(polygons=[_box(0.0, 0.0, 1.0, 1.0)])],  # nowhere near Grenada
    ],
)
def test_area_that_cannot_be_shown_gives_the_text_picture(
    monkeypatch: pytest.MonkeyPatch, areas: list[AreaShapes]
) -> None:
    assert not _is_map(_draw(_block(*areas)))
    drawn = _drawn_text(monkeypatch, _block(*areas))
    assert {"SEVERE ALERT", "Flash Flood Warning", _TEXT_ONLY} <= set(drawn)
    assert not set(images.MAP_CREDIT) & set(drawn)


def test_warning_with_no_area_has_no_picture() -> None:
    assert _draw(_block()) is None
    assert _draw() is None


# --- severity, status, hazard and times ---


@pytest.mark.parametrize("severity", _SEVERITIES)
def test_area_is_shaded_in_its_severity_colour(
    monkeypatch: pytest.MonkeyPatch, severity: str
) -> None:
    block = _block(_area(polygons=[_SEA_BOX]), severity=severity)
    img, project = _drawn_without_names(monkeypatch, block)
    _assert_pixel(img, project, -61.58, 12.35, _shade(images._SEA, severity))


def test_highest_severity_is_titled_and_drawn_on_top(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    blocks = (
        _block(
            _area(polygons=[_box(-61.66, 12.28, -61.54, 12.42)]),
            severity="Moderate",
            event="High Surf Advisory",
        ),
        _block(_area(polygons=[_box(-61.58, 12.28, -61.46, 12.42)])),
        _block(_area(geocodes=_codes("george")), severity="Extreme", event="Flood"),
    )
    img, project = _drawn_without_names(monkeypatch, *blocks)
    _assert_pixel(img, project, -61.62, 12.35, _shade(images._SEA, "Moderate"))
    _assert_pixel(img, project, -61.56, 12.35, _shade(images._SEA, "Severe"))
    _assert_pixel(img, project, -61.50, 12.35, _shade(images._SEA, "Severe"))
    drawn = set(_drawn_text(monkeypatch, *blocks))
    assert {
        "EXTREME ALERT",
        "Extreme: Flood",
        "Severe: Flash Flood Warning",
        "Moderate: High Surf Advisory",
    } <= drawn


def test_cancellation_is_titled_and_has_no_severity_colour(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    block = _block(_area(polygons=[_SEA_BOX]))
    drawn = set(_drawn_text(monkeypatch, block, cancelled=True))
    assert "CANCELLED" in drawn
    assert "SEVERE ALERT" not in drawn
    assert "Issued 21 Dec 2026, 3:00 pm (Grenada time)" in drawn
    img = _open(_draw(block, cancelled=True))
    colours = {colour for _, colour in img.getcolors(1_000_000) or []}
    assert picture.SEVERITY_COLORS["Severe"] not in colours
    assert _shade(images._SEA, "Severe") not in colours


def test_hazard_and_grenada_times_are_on_the_picture(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    area = _area(polygons=[_SEA_BOX])
    drawn = set(_drawn_text(monkeypatch, _block(area)))
    assert "Flash Flood Warning" in drawn
    assert (
        "Issued 21 Dec 2026, 3:00 pm. Expires 21 Dec 2026, 9:00 pm (Grenada time)"
        in drawn
    )
    open_ended = set(_drawn_text(monkeypatch, _block(area, expires=None)))
    assert "Issued 21 Dec 2026, 3:00 pm. Expiry not stated (Grenada time)" in open_ended


def test_map_distinguishes_the_warning_start_from_the_hazard(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    info = CapInfo(
        event="Flood",
        severity=CapSeverity.SEVERE,
        effective=_SENT + timedelta(hours=2),
        onset=_SENT + timedelta(hours=3),
        expires=_ENDS,
    )
    area = CapArea(info_id=info.id, area_desc="Grenada", polygons=[_SEA_BOX])
    drawn = _drawn_text(monkeypatch, *map_blocks([info], [area], sent=_SENT))
    text = " ".join(drawn)
    assert "Starts 21 Dec 2026, 5:00 pm" in text
    assert "Expected from 21 Dec 2026, 6:00 pm" in text


def test_area_outside_the_map_is_mentioned(monkeypatch: pytest.MonkeyPatch) -> None:
    near = _area(polygons=[_SEA_BOX])
    far = _area(polygons=[_box(-58.0, 12.0, -57.0, 13.0)])
    assert _is_map(_draw(_block(near, far)))
    assert images.OUTSIDE_NOTE in _drawn_text(monkeypatch, _block(near, far))
    assert images.OUTSIDE_NOTE not in _drawn_text(monkeypatch, _block(near))


@pytest.mark.parametrize("radius", [0.0, 0.05, 0.5])
def test_very_small_circle_is_marked_above_the_town_dot(radius: float) -> None:
    lon, lat = images.TOWNS[0][1], images.TOWNS[0][2]
    png = _draw(_block(_area(circles=[{"lat": lat, "lon": lon, "radius": radius}])))
    img = _open(png)
    colour = picture.SEVERITY_COLORS["Severe"]
    count = sum(
        n for n, c in img.crop((0, 140, 1000, 830)).getcolors(1_000_000) if c == colour
    )
    assert count > 300  # a disc of 12 pixels radius


# --- bad input and limits ---


@pytest.mark.parametrize(
    "shapes",
    [
        {"polygons": [None]},
        {"polygons": [[[1]]]},
        {"polygons": [[["a", "b"], ["c", "d"], ["e", "f"]]]},
        {"polygons": [[[math.nan, 12.0], [-61.7, 12.0], [-61.7, 12.1]]]},
        {"polygons": [[[1e308, 12.0], [-1e308, 12.0], [-61.7, 12.1]]]},
        {"polygons": 5},
        {"multipolygons": [5]},
        {"circles": [{}]},
        {"circles": [{"lat": None, "lon": -61.7, "radius": 1}]},
        {"circles": [{"lat": 12.0, "lon": -61.7, "radius": -1}]},
        {"geocodes": [None]},
        {"geocodes": [{"value": "GD-03"}]},
    ],
)
def test_malformed_shape_ends_at_the_text_picture(shapes: dict[str, object]) -> None:
    assert not _is_map(_draw(_block(_area(**shapes))))


@pytest.mark.parametrize(
    "shapes",
    [
        {"polygons": [_SEA_BOX] * (images.MAX_SHAPES + 1)},
        {"polygons": [_dense(images.MAX_POINTS + 1)]},
        {"circles": [{"lat": 12.0, "lon": -61.7, "radius": images.MAX_RADIUS_KM + 1}]},
    ],
)
def test_over_a_limit_gives_the_text_picture(shapes: dict[str, object]) -> None:
    assert not _is_map(_draw(_block(_area(**shapes))))


def test_caps_are_fixed() -> None:
    """Changing a cap changes how long drawing can take."""
    assert (images.MAX_SHAPES, images.MAX_POINTS, images.MAX_RADIUS_KM) == (
        200,
        20_000,
        1000.0,
    )


@pytest.mark.parametrize(
    "areas",
    [
        [_area(polygons=[_SEA_BOX] * images.MAX_SHAPES)],
        [_area(polygons=[_dense(images.MAX_POINTS)])],
        [_area(geocodes=_codes(*_PARISHES))],
    ],
)
def test_area_at_a_cap_is_still_mapped(areas: list[AreaShapes]) -> None:
    png = _draw(_block(*areas))
    assert _is_map(png)
    assert png is not None
    assert len(png) < 300_000


def test_rings_are_simplified_before_they_are_drawn(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    edge = [[-61.66 + 0.16 * i / 4000, 12.28] for i in range(4000)]
    ring = [*edge, [-61.50, 12.42], [-61.66, 12.42]]
    drawn: list[int] = []
    real = images._simplified

    def record(points: images.Points) -> images.Points:
        simpler = real(points)
        drawn.append(len(simpler))
        return simpler

    monkeypatch.setattr(images, "_simplified", record)
    assert _is_map(_draw(_block(_area(polygons=[ring]))))
    assert drawn == [5]


def _expected_pixel(lon: float, lat: float) -> tuple[int, int]:
    """Where a place belongs, worked out here and not by the drawing code.

    The map shows all the islands with a 0.02 degree margin, north up, between a
    140 pixel header and a 206 pixel footer.
    """
    rings = [
        ring
        for feature in _PARISHES.values()
        for part in (
            [feature["geometry"]["coordinates"]]
            if feature["geometry"]["type"] == "Polygon"
            else feature["geometry"]["coordinates"]
        )
        for ring in part
    ]
    lons = [p[0] for ring in rings for p in ring]
    lats = [p[1] for ring in rings for p in ring]
    west, east = min(lons) - 0.02, max(lons) + 0.02
    south, north = min(lats) - 0.02, max(lats) + 0.02
    squeeze = math.cos(math.radians((south + north) / 2))
    scale = min(1000 / ((east - west) * squeeze), 654 / (north - south))
    return (
        round(500 + (lon - (west + east) / 2) * squeeze * scale),
        round(140 + 327 - (lat - (south + north) / 2) * scale),
    )


def test_area_lands_where_it_is_on_earth() -> None:
    """Swapped longitude and latitude, or a flipped map, would fail this."""
    # A square in the sea to the north-east of Grenada island.
    img = _open(_draw(_block(_area(polygons=[_box(-61.55, 12.24, -61.45, 12.34)]))))
    fill = _shade(images._SEA, "Severe")
    inside = img.getpixel(_expected_pixel(-61.50, 12.29))
    assert all(abs(a - b) <= 2 for a, b in zip(inside, fill, strict=True))
    for lon, lat in ((-61.40, 12.29), (-61.60, 12.29), (-61.50, 12.38)):
        assert img.getpixel(_expected_pixel(lon, lat)) == images._SEA
    # Its mirror images, north to south and east to west, stay empty sea.
    for lon, lat in ((-61.50, 12.05), (-61.78, 12.29)):
        assert img.getpixel(_expected_pixel(lon, lat)) == images._SEA


@pytest.mark.parametrize(
    "circle",
    [
        {"latitude": 12.37, "longitude": -61.56, "radius_km": 7.0},
        {"lat": 12.37, "lon": -61.56, "radius_km": 7.0},
    ],
)
def test_circle_under_the_other_field_names_is_drawn(
    circle: dict[str, float],
) -> None:
    usual = {"lat": 12.37, "lon": -61.56, "radius": 7.0}
    png = _draw(_block(_area(circles=[circle])))
    assert _is_map(png)
    assert png == _draw(_block(_area(circles=[usual])))


@pytest.mark.parametrize("radius", [1e9, 1e308, math.inf])
def test_huge_radius_gives_the_text_picture(radius: float) -> None:
    circle = {"latitude": 12.0, "longitude": -61.7, "radius_km": radius}
    assert not _is_map(_draw(_block(_area(circles=[circle]))))


def test_drawing_failure_logs_and_gives_the_text_picture(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    def broken() -> None:
        raise OSError("base map unreadable")

    monkeypatch.setattr(images, "_basemap", broken)
    with caplog.at_level(logging.ERROR, logger="src.cap.images"):
        png = _draw(_block(_area(polygons=[_SEA_BOX])))
    assert not _is_map(png)
    assert [r.levelname for r in caplog.records] == ["ERROR"]


# --- names ---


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
    assert shape(_PARISHES[parish]["geometry"]).distance(Point(lon, lat)) < 0.0065


_SMALL_AREAS = {
    "george": _area(geocodes=_codes("george")),
    "mark": _area(geocodes=_codes("mark")),
    "town": _area(polygons=[_box(-61.76, 12.04, -61.73, 12.07)]),
    "south": _area(polygons=[_box(-61.81, 11.96, -61.60, 12.09)]),
}
_LABELLED = {
    *(town[0] for town in images.TOWNS),
    *images._PARISH_NAMES.values(),
    "Carriacou",
    "Petite Martinique",
}


@pytest.mark.parametrize(
    "area",
    [
        *_SMALL_AREAS.values(),
        _area(polygons=[_SEA_BOX]),
        _area(geocodes=_codes(*_PARISHES)),
        _area("EXERCISE: a long invented area " * 4, polygons=[_SEA_BOX]),
    ],
)
def test_no_two_pieces_of_text_overlap(
    monkeypatch: pytest.MonkeyPatch, area: AreaShapes
) -> None:
    drawn = _drawn_text(monkeypatch, _block(area))
    assert set(drawn) >= _LABELLED
    items = list(drawn.items())
    for index, (text, bounds) in enumerate(items):
        assert box(0, 0, 1000, 1000).contains(box(*bounds)), text
        for other, other_bounds in items[index + 1 :]:
            assert not box(*bounds).intersects(box(*other_bounds)), (text, other)


@pytest.mark.parametrize("area", list(_SMALL_AREAS.values()))
def test_no_name_crosses_the_edge_of_a_small_warning_area(
    monkeypatch: pytest.MonkeyPatch, area: AreaShapes
) -> None:
    masks: list[Image.Image] = []
    real = images._place_labels

    def record(project: object, edges: Image.Image, **kwargs: object) -> object:
        masks.append(edges)
        return real(project, edges, **kwargs)

    monkeypatch.setattr(images, "_place_labels", record)
    drawn = _drawn_text(monkeypatch, _block(area))
    crossing = [
        name
        for name in _LABELLED
        if masks[0].crop(tuple(round(v) for v in drawn[name])).getbbox()
    ]
    assert crossing == []


def test_headline_area_times_and_town_names_are_phone_sized(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    drawn = _drawn_text(monkeypatch, _block(_area(geocodes=_codes("george"))))
    times = "Issued 21 Dec 2026, 3:00 pm. Expires 21 Dec 2026, 9:00 pm (Grenada time)"
    # Shown 350 px wide the picture is scaled to 0.35: capitals need about 7 px.
    least = {
        "SEVERE ALERT": 36,
        "Flash Flood Warning": 24,
        "EXERCISE: invented area": 24,
        times: 20,
        **{town[0]: 24 for town in images.TOWNS},
    }
    for text, height in least.items():
        assert drawn[text][3] - drawn[text][1] >= height, text


# --- everything inside the outline is shaded, or the warning is in words ---

_BOWTIE = [[-61.66, 12.28], [-61.50, 12.42], [-61.50, 12.28], [-61.66, 12.42]]
# Two loops of one ring that lie over each other: a plain fill leaves a hole.
_OVERLAPPING = [
    *_box(-61.66, 12.28, -61.54, 12.38),
    *_box(-61.60, 12.32, -61.48, 12.42),
    [-61.66, 12.28],
]


@pytest.mark.parametrize(
    "ring", [_BOWTIE, _OVERLAPPING, _SEA_BOX * 2, _SEA_BOX * 5_000]
)
def test_ring_that_crosses_or_repeats_itself_gives_the_text_picture(
    ring: Ring,
) -> None:
    img = _open(_draw(_block(_area(polygons=[ring]))))
    assert img.getpixel((5, 500)) == images._WHITE
    colours = {colour for _, colour in img.getcolors(1_000_000) or []}
    assert _shade(images._SEA, "Severe") not in colours


def test_separate_rings_over_each_other_are_all_shaded(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    rings = [_box(-61.66, 12.28, -61.54, 12.38), _box(-61.60, 12.32, -61.48, 12.42)]
    img, project = _drawn_without_names(monkeypatch, _block(_area(polygons=rings)))
    for lon, lat in ((-61.63, 12.30), (-61.57, 12.35), (-61.51, 12.40)):
        _assert_pixel(img, project, lon, lat, _shade(images._SEA, "Severe"))


# --- long text ---


def test_text_is_measured_a_bounded_number_of_times(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    measured: list[int] = []
    real = ImageFont.FreeTypeFont.getlength

    def record(self: ImageFont.FreeTypeFont, text: str, *args: object) -> float:
        measured.append(len(text))
        return real(self, text, *args)

    monkeypatch.setattr(ImageFont.FreeTypeFont, "getlength", record)

    def measurements(blocks: int) -> int:
        measured.clear()
        for polygons in ([_SEA_BOX], []):  # the map, then the words alone
            _draw(
                *(
                    _block(
                        _area(f"invented area {n} " * 200, polygons=polygons),
                        severity=_SEVERITIES[n % 4],
                        event=f"Invented hazard {n} " * 200,
                    )
                    for n in range(blocks)
                )
            )
        assert max(measured) <= 2 * picture.MAX_TEXT
        return len(measured)

    few, many = measurements(100), measurements(400)
    assert many <= few * 1.2
    assert many < 2_000


@pytest.mark.parametrize("polygons", [[_SEA_BOX], []])
def test_cut_text_says_where_to_read_the_rest(
    monkeypatch: pytest.MonkeyPatch, polygons: list[Ring]
) -> None:
    drawn = _drawn_text(
        monkeypatch,
        _block(
            *(_area(f"Invented district {n}", polygons=polygons) for n in range(90)),
            event="Invented hazard with a very long name " * 6,
        ),
    )
    words = " ".join(drawn)
    assert "(see the full warning)" in words
    assert "and more areas: see the full warning." in words
    assert "..." not in words
    for bounds in drawn.values():
        assert box(0, 0, 1000, 1000).contains(box(*bounds))


def test_accented_area_is_drawn_as_written(monkeypatch: pytest.MonkeyPatch) -> None:
    drawn = _drawn_text(monkeypatch, _block(_area("Grand Étang – côte ouest")))
    assert "Grand Étang – côte ouest" in drawn


# --- dates, status and times ---


@pytest.mark.parametrize(
    "moment",
    [datetime(1, 1, 1, tzinfo=UTC), datetime(9999, 12, 31, 23, 59, tzinfo=UTC)],
)
def test_extreme_date_does_not_fail_the_picture(moment: datetime) -> None:
    for polygons in ([_SEA_BOX], []):
        block = _block(_area(polygons=polygons), expires=moment, starts=moment)
        png = render_area_map(
            identifier=_IDENTIFIER,
            sent=moment,
            message_type="Alert",
            blocks=[block],
            now=_NOW,
        )
        _open(png)


def test_words_that_cannot_be_put_together_leave_the_title(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    def broken(*_: object) -> None:
        raise ValueError("invented")

    monkeypatch.setattr(images, "_times", broken)
    with caplog.at_level(logging.ERROR, logger="src.cap.images"):
        drawn = _drawn_text(monkeypatch, _block(_area(polygons=[_SEA_BOX])))
    assert "SEVERE ALERT" in drawn
    assert caplog.records


def test_update_is_marked(monkeypatch: pytest.MonkeyPatch) -> None:
    block = _block(_area(polygons=[_SEA_BOX]))
    drawn = _drawn_text(monkeypatch, block, message_type="Update")
    assert "UPDATED: SEVERE ALERT" in drawn


def test_start_is_shown_only_when_it_is_in_the_future(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    area = _area(polygons=[_SEA_BOX])
    later = datetime(2026, 12, 21, 22, 0, tzinfo=UTC)
    words = " ".join(_drawn_text(monkeypatch, _block(area, starts=later)))
    assert "Starts 21 Dec 2026, 6:00 pm. Expires 21 Dec 2026, 9:00 pm" in words
    words = " ".join(_drawn_text(monkeypatch, _block(area, starts=_SENT)))
    assert "Starts" not in words


def test_times_are_those_of_the_most_severe_part(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    area = _area(polygons=[_SEA_BOX])
    long_minor = datetime(2026, 12, 28, 1, 0, tzinfo=UTC)
    words = " ".join(
        _drawn_text(
            monkeypatch,
            _block(area, severity="Minor", expires=long_minor),
            _block(area, severity="Extreme"),
        )
    )
    assert "Extreme: Expires 21 Dec 2026, 9:00 pm" in words
    assert "27 Dec" not in words


def _part(
    severity: str = "Severe",
    *areas: str,
    headline: str = "EXERCISE: invented flood warning",
    expires: datetime | None = None,
    all_clear: bool = False,
) -> picture.Part:
    return picture.Part(
        severity=severity,
        headline=headline,
        areas=areas or ("St. George",),
        expires=expires,
        all_clear=all_clear,
    )


def _card(
    monkeypatch: pytest.MonkeyPatch,
    *parts: picture.Part,
    message_type: str = "Alert",
    standing: picture.Standing = "current",
    identifier: str = "EXERCISE-GRD-2026-001",
) -> tuple[str, tuple[int, int, int]]:
    """All the words on a social card, in order, and its background colour."""
    words: list[str] = []
    real = ImageDraw.ImageDraw.text

    def record(
        self: ImageDraw.ImageDraw, xy: tuple[float, float], text: str, **kwargs: object
    ) -> None:
        real(self, xy, text, **kwargs)
        _, _, right, bottom = self.textbbox(xy, text, font=kwargs["font"])
        assert right <= 1200 - 40, text
        assert bottom <= 630, text
        words.append(text)

    with monkeypatch.context() as patched:
        patched.setattr(ImageDraw.ImageDraw, "text", record)
        png = render_social_image(
            identifier=identifier,
            message_type=message_type,
            parts=parts or (_part(),),
            standing=standing,
            now=_NOW,
        )
    assert png[:8] == _PNG_MAGIC
    img = Image.open(io.BytesIO(png))
    assert img.size == (1200, 630)
    return " ".join(words), img.convert("RGB").getpixel((5, 5))


def test_social_card_names_the_expected_hazard_time(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    part = picture.Part(
        severity="Severe",
        headline="Flood warning",
        areas=("Grenada",),
        expires=_ENDS,
        expected_from=_SENT + timedelta(hours=3),
    )
    text, colour = _card(monkeypatch, part)
    assert "Expected from 21 Dec 2026, 6:00 pm (Grenada time)" in text
    assert "Until 21 Dec 2026, 9:00 pm" in text
    assert colour == picture.SEVERITY_COLORS["Severe"]


@pytest.mark.parametrize(
    ("message_type", "standing", "title"),
    [
        ("Cancel", "current", "CANCELLED"),
        ("Alert", "cancelled", "CANCELLED"),
        ("Alert", "replaced", "REPLACED. See the latest warning."),
        ("Update", "replaced", "REPLACED. See the latest warning."),
        ("Alert", "ended", "ENDED"),
        ("Update", "ended", "ENDED"),
    ],
)
def test_card_of_a_withdrawn_warning_is_grey_and_says_so(
    monkeypatch: pytest.MonkeyPatch,
    message_type: str,
    standing: picture.Standing,
    title: str,
) -> None:
    words, color = _card(
        monkeypatch,
        _part("Extreme", expires=datetime(2026, 12, 22, tzinfo=UTC)),
        message_type=message_type,
        standing=standing,
    )
    assert words.startswith(f"{title} ")
    assert "ALERT" not in words
    assert "Until" not in words
    assert color == picture.GREY


@pytest.mark.parametrize("swapped", [False, True])
def test_card_shows_no_area_under_a_higher_level_than_its_own(
    monkeypatch: pytest.MonkeyPatch, swapped: bool
) -> None:
    parts = [
        _part("Minor", "Carriacou", headline="Minor surf", expires=None),
        _part(
            "Extreme",
            "St. George",
            headline="Extreme flood",
            expires=datetime(2026, 12, 22, 1, 0, tzinfo=UTC),
        ),
    ]
    words, color = _card(monkeypatch, *(parts[::-1] if swapped else parts))
    assert words.startswith(
        "EXTREME ALERT Extreme flood Until 21 Dec 2026, 9:00 pm (Grenada time) "
        "St. George Also: MINOR in Carriacou "
    )
    assert "Minor surf" not in words
    assert color == picture.SEVERITY_COLORS["Extreme"]


def test_card_cuts_lower_areas_and_never_the_most_severe(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    low = [f"Invented district number {n}" for n in range(200)]
    words, _ = _card(
        monkeypatch, _part("Minor", *low), _part("Extreme", "The north coast")
    )
    assert "The north coast" in words
    assert "Other areas are at a lower level. See the full warning." in words
    assert "Invented district" not in words


def test_card_of_an_update_says_so(monkeypatch: pytest.MonkeyPatch) -> None:
    words, color = _card(monkeypatch, message_type="Update")
    assert words.startswith("UPDATED: SEVERE ALERT ")
    assert color == picture.SEVERITY_COLORS["Severe"]


def test_card_of_all_clear(monkeypatch: pytest.MonkeyPatch) -> None:
    clear = _part("Extreme", "Carriacou", all_clear=True)
    words, color = _card(monkeypatch, clear)
    assert words.startswith("ALL CLEAR ")
    assert color == picture.GREY
    words, color = _card(monkeypatch, clear, _part("Minor", "St. George"))
    assert words.startswith("MINOR ALERT ")
    assert "Also: ALL CLEAR in Carriacou" in words
    assert color == picture.SEVERITY_COLORS["Minor"]


def test_card_names_every_area(monkeypatch: pytest.MonkeyPatch) -> None:
    areas = ("St. George", "St. David", "Carriacou and Petite Martinique")
    words, _ = _card(monkeypatch, _part("Severe", *areas))
    assert "St. George; St. David; Carriacou and Petite Martinique" in words
    assert "full warning" not in words


@pytest.mark.parametrize(
    "areas",
    [
        tuple(f"Invented district number {n}" for n in range(60)),
        tuple(f"Area {n}" for n in range(500)),
        ("An invented area with a very long description " * 40,),
    ],
)
def test_card_says_where_to_find_areas_that_do_not_fit(
    monkeypatch: pytest.MonkeyPatch, areas: tuple[str, ...]
) -> None:
    words, _ = _card(monkeypatch, _part("Severe", *areas))
    assert "see the full warning" in words
    assert "..." not in words


def test_card_marks_a_cut_headline(monkeypatch: pytest.MonkeyPatch) -> None:
    long = "EXERCISE: heavy rain expected " * 100
    words, _ = _card(monkeypatch, _part(headline=long))
    assert "(see the full warning)" in words.replace("  ", " ")


def test_card_cuts_a_long_identifier(monkeypatch: pytest.MonkeyPatch) -> None:
    words, _ = _card(monkeypatch, identifier="urn:oid:" + "2.49.0.1.308" * 40)
    assert words.endswith("…")


@pytest.mark.parametrize(
    ("raw", "shown", "lost"),
    [
        ("Waves ≥ 3 m", "Waves at least 3 m", False),
        ("north\u202eeast\x00 side\n now", "northeast side now", False),
        ("Z" + "\u0301" * 30, "\u0179\u0301\u0301", False),
        ("Grand Étang – côte", "Grand Étang – côte", False),
        ("Flood \U0001f30a here", "Flood here", True),
    ],
)
def test_text_is_cleaned_before_it_is_drawn(raw: str, shown: str, lost: bool) -> None:
    assert picture.clean(raw) == (shown, lost)


def test_card_sends_the_reader_on_when_characters_are_left_out(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    words, _ = _card(monkeypatch, _part(headline="Invented \U0001f30a warning"))
    assert "see the full warning" in words
    assert "\U0001f30a" not in words


@pytest.mark.parametrize("letter", ["É", "é", "ñ", "–", "—", "’", "…"])
def test_picture_font_has_accented_letters_and_dashes(letter: str) -> None:
    face = picture.font(40)
    missing = bytes(face.getmask("\uffff"))
    assert bytes(face.getmask(letter)) != missing


# --- the map follows the same rules as the card ---


@pytest.mark.parametrize("standing", ["current", "cancelled", "replaced", "ended"])
@pytest.mark.parametrize("message_type", ["Alert", "Update", "Cancel"])
@pytest.mark.parametrize(
    "severities", [("Minor", "Extreme"), ("Severe", "Moderate"), ("Unknown",)]
)
def test_card_and_map_choose_the_same_words_and_colour(
    monkeypatch: pytest.MonkeyPatch,
    standing: picture.Standing,
    message_type: str,
    severities: tuple[str, ...],
) -> None:
    said = picture.summarise(
        [_part(s) for s in severities], message_type, standing=standing, now=_NOW
    )
    words, color = _card(
        monkeypatch,
        *(_part(s) for s in severities),
        message_type=message_type,
        standing=standing,
    )
    assert words.startswith(f"{said.title} ")
    assert color == said.color
    blocks = [_block(_area(polygons=[_SEA_BOX]), severity=s) for s in severities]
    seen: list[str] = []
    real = ImageDraw.ImageDraw.text

    def record(
        self: ImageDraw.ImageDraw, xy: tuple[float, float], text: str, **kwargs: object
    ) -> None:
        real(self, xy, text, **kwargs)
        seen.append(text)

    with monkeypatch.context() as patched:
        patched.setattr(ImageDraw.ImageDraw, "text", record)
        png = render_area_map(
            identifier=_IDENTIFIER,
            sent=_SENT,
            message_type=message_type,
            blocks=blocks,
            standing=standing,
            now=_NOW,
        )
    assert said.title in seen
    assert _open(png).getpixel((5, 5)) == said.color


@pytest.mark.parametrize("swapped", [False, True])
@pytest.mark.parametrize("polygons", [True, False])
def test_map_shows_no_area_under_a_higher_level_than_its_own(
    monkeypatch: pytest.MonkeyPatch, swapped: bool, polygons: bool
) -> None:
    west = [_box(-61.66, 12.28, -61.58, 12.42)] if polygons else []
    east = [_box(-61.56, 12.28, -61.48, 12.42)] if polygons else []
    blocks = [
        _block(_area("Carriacou", polygons=west), severity="Minor", event="Surf"),
        _block(_area("St. George", polygons=east), severity="Extreme", event="Flood"),
    ]
    blocks = blocks[::-1] if swapped else blocks
    drawn = set(_drawn_text(monkeypatch, *blocks))
    assert {"EXTREME ALERT", "St. George", "Also: MINOR in Carriacou"} <= drawn
    assert {"Extreme: Flood", "Minor: Surf"} <= drawn
    if polygons:
        img, project = _drawn_without_names(monkeypatch, *blocks)
        _assert_pixel(img, project, -61.62, 12.35, _shade(images._SEA, "Minor"))
        _assert_pixel(img, project, -61.52, 12.35, _shade(images._SEA, "Extreme"))


def test_replaced_map_is_grey() -> None:
    png = render_area_map(
        identifier=_IDENTIFIER,
        sent=_SENT,
        message_type="Alert",
        blocks=[_block(_area(polygons=[_SEA_BOX]))],
        standing="replaced",
        now=_NOW,
    )
    img = _open(png)
    assert img.getpixel((5, 5)) == picture.GREY
    colours = {colour for _, colour in img.getcolors(1_000_000) or []}
    assert _shade(images._SEA, "Severe") not in colours


def test_all_clear_part_is_grey_and_does_not_set_the_level(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    clear = InfoBlock(
        severity="Extreme",
        event="Flood",
        expires=_ENDS,
        areas=(_area("Carriacou", polygons=[_box(-61.66, 12.28, -61.58, 12.42)]),),
        all_clear=True,
    )
    live = _block(
        _area("St. George", polygons=[_box(-61.56, 12.28, -61.48, 12.42)]),
        severity="Minor",
    )
    drawn = set(_drawn_text(monkeypatch, clear, live))
    assert {"MINOR ALERT", "Also: ALL CLEAR in Carriacou"} <= drawn
    assert "ALL CLEAR" in set(_drawn_text(monkeypatch, clear))
    img, project = _drawn_without_names(monkeypatch, clear, live)
    alpha = images._FILL_ALPHA
    grey = tuple(
        round((c * alpha + b * (255 - alpha)) / 255)
        for c, b in zip(picture.GREY, images._SEA, strict=True)
    )
    _assert_pixel(img, project, -61.62, 12.35, grey)


def test_two_hazards_at_one_level_send_the_reader_on() -> None:
    said = picture.summarise(
        [_part(headline="Flood"), _part(headline="Landslides")], "Alert", now=_NOW
    )
    assert said.headline == "Flood (see the full warning)"


def test_area_cut_from_a_long_list_is_not_listed_at_a_lower_level() -> None:
    high = [f"High {n}" for n in range(picture.MAX_NAMES + 20)]
    said = picture.summarise(
        [_part("Extreme", *high), _part("Minor", high[-1], "Low")], "Alert", now=_NOW
    )
    assert said.others == (("MINOR", ("Low",)),)


def test_date_that_cannot_be_written_is_put_in_words() -> None:
    assert picture.when(datetime(1, 1, 1, tzinfo=UTC)) == (
        "a date given in the full warning"
    )


@pytest.mark.parametrize(
    ("lat", "north_south", "east_west"),
    # Kilometres in one degree, from published WGS 84 tables.
    [(0.0, 110.574, 111.320), (12.0, 110.624, 108.904), (60.0, 111.412, 55.800)],
)
def test_circle_is_round_on_the_earth(
    lat: float, north_south: float, east_west: float
) -> None:
    ring = images._circle({"lat": lat, "lon": -61.7, "radius": 100})
    height = max(p[1] for p in ring) - min(p[1] for p in ring)
    width = max(p[0] for p in ring) - min(p[0] for p in ring)
    assert height * north_south == pytest.approx(200, rel=0.001)
    assert width * east_west == pytest.approx(200, rel=0.001)


def test_credit_names_every_source_and_is_drawn_large(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    credit = " ".join(images.MAP_CREDIT)
    for source in ("geoBoundaries", "OpenStreetMap", "Wikipedia", "by-sa/2.0"):
        assert source in credit
    drawn = _drawn_text(monkeypatch, _block(_area(polygons=[_SEA_BOX])))
    for line in images.MAP_CREDIT:
        assert drawn[line][3] - drawn[line][1] >= 16


def test_text_picture_that_fails_gives_no_picture_and_no_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def broken(_: object) -> bytes:
        raise OSError("invented")

    monkeypatch.setattr(images, "_render_text", broken)
    assert _draw(_block(_area("EXERCISE: no shape"))) is None


def test_label_work_does_not_grow_with_the_number_of_shapes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    measured: list[str] = []
    real = ImageDraw.ImageDraw.textbbox

    def record(
        self: ImageDraw.ImageDraw,
        xy: tuple[float, float],
        text: str,
        **kwargs: object,
    ) -> tuple[float, float, float, float]:
        measured.append(text)
        return real(self, xy, text, **kwargs)

    monkeypatch.setattr(ImageDraw.ImageDraw, "textbbox", record)

    def measurements(shapes: int) -> int:
        measured.clear()
        circles = [{"lat": 12.36, "lon": -61.56, "radius": 0.1}] * shapes
        assert _draw(_block(_area(circles=circles))) is not None
        return len(measured)

    one = measurements(1)
    assert measurements(images.MAX_SHAPES) <= one * 1.1


# --- only what is still in force ---

_SIX = datetime(2026, 12, 21, 22, 0, tzinfo=UTC)
_MIDNIGHT = datetime(2026, 12, 22, 4, 0, tzinfo=UTC)


@pytest.mark.parametrize(
    ("now", "title", "color"),
    [
        (_SIX - timedelta(seconds=1), "EXTREME ALERT", "Extreme"),
        (_SIX, "MINOR ALERT", "Minor"),
        (_MIDNIGHT, "ENDED", None),
    ],
)
def test_a_part_that_has_ended_leaves_the_card_and_the_map(
    now: datetime, title: str, color: str | None
) -> None:
    want = picture.SEVERITY_COLORS[color] if color else picture.GREY
    said = picture.summarise(
        [
            _part("Extreme", "St. George", expires=_SIX),
            _part("Minor", "Carriacou", expires=_MIDNIGHT),
        ],
        "Alert",
        now=now,
    )
    assert (said.title, said.color) == (title, want)
    assert said.until == {"Extreme": _SIX, "Minor": _MIDNIGHT, None: None}[color]
    assert ("St. George" in said.areas) == (color != "Minor")
    blocks = [
        _block(
            _area("St. George", polygons=[_SEA_BOX]), severity="Extreme", expires=_SIX
        ),
        _block(
            _area("Carriacou", geocodes=_codes("george")),
            severity="Minor",
            expires=_MIDNIGHT,
        ),
    ]
    png = render_area_map(
        identifier=_IDENTIFIER,
        sent=_SENT,
        message_type="Alert",
        blocks=blocks,
        now=now,
    )
    assert _open(png).getpixel((5, 5)) == want


@pytest.mark.parametrize(
    ("message_type", "standing"), [("Cancel", "current"), ("Alert", "cancelled")]
)
def test_withdrawn_all_clear_on_both_pictures(
    monkeypatch: pytest.MonkeyPatch, message_type: str, standing: picture.Standing
) -> None:
    card, colour = _card(
        monkeypatch,
        _part(all_clear=True, headline="Flood over"),
        message_type=message_type,
        standing=standing,
    )
    assert colour == picture.GREY
    assert "Flood over" not in card
    block = InfoBlock(
        severity="Minor",
        event="Flood",
        expires=_ENDS,
        areas=(_area(polygons=[_SEA_BOX]),),
        all_clear=True,
    )
    blocks = [block]
    seen: list[str] = []
    real = ImageDraw.ImageDraw.text

    def record(
        self: ImageDraw.ImageDraw, xy: tuple[float, float], text: str, **kwargs: object
    ) -> None:
        real(self, xy, text, **kwargs)
        seen.append(text)

    with monkeypatch.context() as patched:
        patched.setattr(ImageDraw.ImageDraw, "text", record)
        png = render_area_map(
            identifier=_IDENTIFIER,
            sent=_SENT,
            message_type=message_type,
            blocks=blocks,
            standing=standing,
            now=_NOW,
        )

    assert png
    for words in (card, " ".join(seen)):
        assert "ALL CLEAR WITHDRAWN" in words
        assert "Check the warnings now in force" in words
        assert "CANCELLED" not in words
