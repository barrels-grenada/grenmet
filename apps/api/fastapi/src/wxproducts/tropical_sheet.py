"""The systems of a Tropical Weather Outlook, for its PDF: a map and a table row each.

The Met Service follows none, one or many systems at a time, from troughs to hurricanes
(owner, 30 December 2026). Each is a `GuidanceSystem`; what its facts do not give is
said to be missing or left off the map, and no fact is dropped: those without a place in
the row are listed under it. Coast: Natural Earth (public domain), rounded to 0.1 degree.
"""

import base64
import json
import math
import re
from functools import cache
from pathlib import Path
from typing import Any, NamedTuple

from markupsafe import Markup

from src.guidance_schemas import GuidanceFact, GuidanceSystem

COAST = Path(__file__).parent / "assets" / "atlantic.json"
# The part of the world on the map, in degrees, and its size on paper in mm.
WEST, EAST, SOUTH, NORTH = -100.0, -10.0, 3.5, 28.2
WIDTH, HEIGHT = 193.4, 53.0
GRENADA_AT = (-61.7, 12.1)
# The number of a system, 5 mm across, is put where it covers the least.
NUMBER = 5.0
PLACES = (
    (4.2, -5.4),
    (4.2, 0.4),
    (-9.2, -5.4),
    (-9.2, 0.4),
    (-2.5, -9.0),
    (-2.5, 4.2),
    (6.5, -2.5),
    (-11.5, -2.5),
)

KINDS = {
    "hurricane": "Hurricane",
    "storm": "Tropical storm",
    "depression": "Tropical depression",
    "cyclone": "Tropical cyclone",
    "substorm": "Subtropical storm",
    "subdepression": "Subtropical depression",
    "subcyclone": "Subtropical cyclone",
    "past": "Post-tropical or remnants",
    "low": "Low pressure",
    "disturbance": "Disturbance",
    "wave": "Tropical wave",
    "trough": "Trough",
    "other": "Other system",
}
# The strongest first, like the alerts of the forecasts.
RANK = {kind: place for place, kind in enumerate(KINDS)}
CYCLONES = (
    "hurricane",
    "storm",
    "depression",
    "cyclone",
    "substorm",
    "subdepression",
    "subcyclone",
)
# NHC names a cyclone with its stage, which the form does not hold on its own.
STAGE = re.compile(
    r"\b(hurricane|(?:sub)?tropical (?:storm|depression|cyclone)|depression)\b"
)
STAGES = {
    "hurricane": "hurricane",
    "tropical storm": "storm",
    "tropical depression": "depression",
    "depression": "depression",
    "tropical cyclone": "cyclone",
    "subtropical storm": "substorm",
    "subtropical depression": "subdepression",
    "subtropical cyclone": "subcyclone",
}
# What a system was, or will be, says nothing of what it is: left out up to the next
# comma, semicolon or bracket.
OTHER_TIMES = re.compile(
    r"\b(?:formerly|former|previously|ex|was|downgraded from"
    r"|becoming|to become|transitioning|turning)\b[^,;()\[\]]*"
)
ONLY_FORMER = re.compile(r"\W*(?:the )?(?:formerly|former|previously|ex)\b")
PAST = re.compile(r"\b(?:post-?\s?tropical|extra-?\s?tropical|remnants?|dissipated)\b")
NOT_YET = re.compile(r"\bpotential (?:sub)?tropical cyclone\b")
COMPASS = [
    "north",
    "north-northeast",
    "northeast",
    "east-northeast",
    "east",
    "east-southeast",
    "southeast",
    "south-southeast",
    "south",
    "south-southwest",
    "southwest",
    "west-southwest",
    "west",
    "west-northwest",
    "northwest",
    "north-northwest",
]
# The corners of the area where NHC says that a system may form in 7 days.
AREA = ("longitude_west", "latitude_max", "longitude_east", "latitude_min")
FEATURES = {
    "low_pressure_area": "low",
    "low_pressure_centre": "low",
    "tropical_wave": "wave",
    "disturbance": "disturbance",
}
UNITS = {
    "percent": "%",
    "degrees_north": "° N",
    "degrees_east": "° E",
    "degrees": "°",
}


class Colours(NamedTuple):
    ink: str
    sea: str
    land: str
    line: str
    grid: str
    area: str


def kind_of(system: GuidanceSystem) -> str:
    name = system.name.lower()
    if system.feature_type == "tropical_cyclone":
        now = OTHER_TIMES.sub("", name)
        if PAST.search(now):
            return "past"
        if NOT_YET.search(now):
            return "disturbance"
        stages = {STAGES[word] for word in STAGE.findall(now)}
        if not stages and ONLY_FORMER.match(name):
            return "past"
        # Two stages in one name do not say which one it has.
        return stages.pop() if len(stages) == 1 else "cyclone"
    if "trough" in name and system.feature_type in ("other", "tropical_wave"):
        return "trough"
    return FEATURES.get(system.feature_type, "other")


def _amount(number: float, unit: str | None) -> str:
    unit = (unit or "").strip()
    if unit == "degrees_north" and number < 0:
        return f"{-number:g}° S"
    if unit == "degrees_east" and number < 0:
        return f"{-number:g}° W"
    mark = UNITS.get(unit)
    return f"{number:g}{mark}" if mark else f"{number:g} {unit}".strip()


def _changed(fact: GuidanceFact) -> bool:
    """The number is not the one that the source gave, so the source's words are not
    printed. The desk keeps the source's number and does not set `edited`."""
    return fact.edited or (
        fact.source_value is not None and fact.value != fact.source_value
    )


def fact_text(fact: GuidanceFact) -> str:
    """One fact in words: its qualifier, its number or range, and its description.
    Empty when nothing was given or the forecaster cleared it."""
    if fact.value is not None:
        number = _amount(fact.value, fact.unit)
    elif fact.minimum is not None or fact.maximum is not None:
        ends = [
            "not given" if end is None else _amount(end, fact.unit)
            for end in (fact.minimum, fact.maximum)
        ]
        number = " to ".join(ends)
    elif fact.key == "formation_probability" and not _changed(fact):
        return fact.source_text or fact.description
    else:
        number = ""
    words = " ".join(filter(None, (fact.qualifier, number, fact.description)))
    if number or fact.description:
        return words
    return "" if _changed(fact) else fact.source_text or words


class _Facts:
    """The facts of one system; what is taken for the row is not listed again."""

    def __init__(self, system: GuidanceSystem) -> None:
        self.left = list(system.facts)

    def take(self, key: str, horizon: int | None = None) -> GuidanceFact | None:
        for fact in self.left:
            if fact.key == key and horizon in (None, fact.horizon_hours):
                self.left.remove(fact)
                return fact
        return None

    def number(self, key: str) -> float | None:
        """A plain number to place on the map; it stays listed until taken."""
        return next(
            (f.value for f in self.left if f.key == key and f.value is not None), None
        )


def _position(facts: _Facts) -> str:
    axis, limit = facts.take("axis_longitude"), facts.take("axis_northern_limit")
    if axis:
        south = f", south of {fact_text(limit)}" if limit else ""
        return f"Along {fact_text(axis)}{south}"
    parts = [facts.take("latitude"), facts.take("longitude")]
    if any(part and not fact_text(part) for part in parts):
        # Half a position is no position; the other half stays in the list.
        facts.left += [part for part in parts if part]
        parts = []
    texts = [fact_text(part) for part in parts if part]
    near = [t.removeprefix("near ") for t in texts]
    text = ", ".join(near)
    text = f"Near {text}" if near != texts else text
    more = [f"North limit {fact_text(limit)}"] if limit else []
    where = facts.take("relative_location")
    return ". ".join(filter(None, [text, *more, fact_text(where) if where else ""]))


def _heading(word: str) -> float | None:
    """The degrees of a compass word: "west", "westward", "West-Northwest" or "WNW"."""
    name = re.sub(r"[\s-]+|wards?\b", "", word.lower())
    for n, point in enumerate(COMPASS):
        letters = "".join(re.findall("[nesw](?=orth|ast|outh|est)", point))
        if name in (point.replace("-", ""), letters):
            return 22.5 * n
    return None


def _toward(facts: _Facts) -> str:
    """The direction in words. A compass word says it better than the degrees it was
    read from, but only while the two agree: the arrow on the map follows the number."""
    fact = facts.take("movement_direction")
    if fact is None:
        return ""
    word = fact.description.strip()
    if fact.value is None or not word:
        return fact_text(fact)
    heading = _heading(word)
    if not _changed(fact):
        if heading is None:
            # Other words stay in the list under the row.
            facts.left.append(fact.model_copy(update={"value": None}))
        elif abs((fact.value - heading + 180) % 360 - 180) <= 22.5:
            return word
    return fact_text(fact.model_copy(update={"description": ""}))


def _movement(facts: _Facts) -> str:
    toward, speed = _toward(facts), facts.take("movement_speed")
    toward = toward[:1].upper() + toward[1:]
    if speed and (said := fact_text(speed)):
        return f"{toward} at {said}" if toward else f"Moving at {said}"
    return toward


class Chance(NamedTuple):
    text: str
    percent: float | None
    note: str = ""


def _chance(facts: _Facts, horizon: int) -> Chance | None:
    fact = facts.take("formation_probability", horizon)
    if fact is None:
        return None
    if fact.value is None:
        return Chance(fact_text(fact) or "Not given", None)
    near = f"{fact.qualifier} " if fact.qualifier else ""
    return Chance(f"{near}{fact.value:g}%", fact.value, fact.description.strip())


def rows(systems: list[GuidanceSystem]) -> list[dict[str, Any]]:
    """The table: strongest first, then the likelier to form, then as they were given."""

    def place(system: GuidanceSystem) -> tuple[int, float]:
        chance = max(
            (
                fact.value
                for fact in system.facts
                if fact.key == "formation_probability" and fact.value is not None
            ),
            default=-1.0,
        )
        return RANK[kind_of(system)], -chance

    table = []
    for number, system in enumerate(sorted(systems, key=place), start=1):
        facts, kind = _Facts(system), kind_of(system)
        spot = _spot(facts, kind)
        position, movement = _position(facts), _movement(facts)
        wind, pressure = facts.take("maximum_wind"), facts.take("pressure")
        gust = facts.take("gust")
        said = [
            f"{name} {fact_text(fact) or 'not given'}"
            for name, fact in (("winds", wind), ("gusts", gust))
            if fact
        ]
        if pressure:
            said.append(fact_text(pressure) or "pressure not given")
        detail = ", ".join(said)
        if spot and spot.get("whole"):
            # The map shows it.
            for key in AREA:
                facts.take(key)
        chances = [_chance(facts, 48), _chance(facts, 168)]
        table.append(
            {
                "number": number,
                "name": system.name,
                "kind": kind,
                "detail": detail[:1].upper() + detail[1:],
                "position": position or "Not given",
                "movement": movement,
                "formed": f"Already a {KINDS[kind].lower()}"
                if kind in CYCLONES and not any(chances)
                else "",
                "chances": chances,
                "effect": system.local_assessment.strip(),
                "narrative": system.narrative.strip(),
                "more": [
                    (
                        f"{fact.key.replace('_', ' ')}"
                        + (
                            f", {fact.horizon_hours} hours"
                            if fact.horizon_hours
                            else ""
                        ),
                        fact_text(fact) or "not given",
                    )
                    for fact in facts.left
                ],
                "spot": spot,
            }
        )
    return table


def _x(longitude: float) -> float:
    return (longitude - WEST) / (EAST - WEST) * WIDTH


def _y(latitude: float) -> float:
    return (NORTH - latitude) / (NORTH - SOUTH) * HEIGHT


def _spot(facts: _Facts, kind: str) -> dict[str, Any] | None:
    """Where a system is drawn, or None without a place on this map."""
    axis, longitude = facts.number("axis_longitude"), facts.number("longitude")
    line = kind in ("wave", "trough")
    across = axis if axis is not None and line else longitude
    latitude, limit = facts.number("latitude"), facts.number("axis_northern_limit")
    top = None
    if line:
        # The line runs south from its northern limit; without one it is drawn short
        # through its position, or not at all.
        if limit is not None:
            top = min(limit, NORTH - 1)
            latitude = (top + max(SOUTH, top - 12)) / 2
        elif latitude is not None:
            top = latitude + 4
    if across is None or latitude is None:
        return None
    if not (WEST < across < EAST and SOUTH < latitude < NORTH):
        return None
    spot: dict[str, Any] = {"x": _x(across), "y": _y(latitude)}
    if top is not None:
        bottom = max(SOUTH + 0.5, top - (12 if limit is not None else 8))
        spot |= {"top": _y(min(top, NORTH - 0.5)), "bottom": _y(bottom)}
    heading = facts.number("movement_direction")
    if heading is not None and not line:
        spot["heading"] = heading
    box = [facts.number(key) for key in AREA]
    if None not in box:
        west, north, east, south = (float(b) for b in box if b is not None)
        if west < east and south < north:
            spot["area"] = (_x(west), _y(north), _x(east), _y(south))
            # The edge of the map cuts the other ones off; they stay in the text.
            spot["whole"] = (
                west >= WEST and east <= EAST and south >= SOUTH and north <= NORTH
            )
    return spot


def _symbol(kind: str, x: float, y: float, c: Colours, r: float = 2.6) -> str:
    def cyclone(fill: str) -> str:
        return (
            f'<path d="M{x + r * 0.95:.2f} {y:.2f}c0 {-r * 1.3:.2f} {-r * 0.7:.2f} '
            f"{-r * 1.75:.2f} {-r * 1.75:.2f} {-r * 1.75:.2f}M{x - r * 0.95:.2f} {y:.2f}"
            f'c0 {r * 1.3:.2f} {r * 0.7:.2f} {r * 1.75:.2f} {r * 1.75:.2f} {r * 1.75:.2f}"'
            f' fill="none" stroke="{c.ink}" stroke-width=".95" stroke-linecap="round"/>'
            f'<circle cx="{x:.2f}" cy="{y:.2f}" r="{r * 0.8:.2f}" fill="{fill}" '
            f'stroke="{c.ink}" stroke-width=".95"/>'
        )

    def ring(width: float) -> str:
        return (
            f'<circle cx="{x:.2f}" cy="{y:.2f}" r="{r * 0.9:.2f}" fill="{c.land}" '
            f'stroke="{c.ink}" stroke-width="{width}"/>'
        )

    if kind == "hurricane":
        return cyclone(c.ink)
    if kind in ("storm", "cyclone", "substorm", "subcyclone"):
        return cyclone(c.land)
    if kind in ("depression", "subdepression"):
        return ring(0.95)
    if kind == "low":
        letter = f'<path d="M{x - 0.8:.2f} {y - 1.4:.2f}v2.8h1.8" fill="none" '
        return ring(0.5) + f'{letter}stroke="{c.ink}" stroke-width=".8"/>'
    if kind in ("wave", "trough"):
        dash = ' stroke-dasharray="2 1.1"' if kind == "trough" else ""
        return (
            f'<path d="M{x:.2f} {y - 3:.2f}v6" stroke="{c.ink}" '
            f'stroke-width="1.1"{dash}/>'
        )
    cross = f"M{x - 1.6:.2f} {y - 1.6:.2f}l3.2 3.2M{x + 1.6:.2f} {y - 1.6:.2f}l-3.2 3.2"
    return f'<path d="{cross}" stroke="{c.ink}" stroke-width=".95" stroke-linecap="round"/>'


@cache
def _coast() -> str:
    rings: list[list[list[float]]] = json.loads(COAST.read_text())
    return "".join(
        "M" + "L".join(f"{_x(lon):.1f} {_y(lat):.1f}" for lon, lat in ring) + "Z"
        for ring in rings
    )


def _background(c: Colours) -> str:
    grid = "".join(
        f"M{_x(lon):.1f} 0V{HEIGHT}" for lon in range(-90, int(EAST), 10)
    ) + "".join(f"M0 {_y(lat):.1f}H{WIDTH}" for lat in (10, 20))
    x, y = _x(GRENADA_AT[0]), _y(GRENADA_AT[1])
    return (
        f'<rect width="{WIDTH}" height="{HEIGHT}" fill="{c.sea}"/>'
        f'<path d="{grid}" stroke="{c.grid}" stroke-width=".2"/>'
        f'<path d="{_coast()}" fill="{c.land}" stroke="{c.line}" stroke-width=".2"/>'
        f'<circle cx="{x:.1f}" cy="{y:.1f}" r="1.5" fill="{c.area}" '
        f'stroke="{c.land}" stroke-width=".5"/>'
    )


def _drawn(row: dict[str, Any], c: Colours) -> str:
    spot, out = row["spot"], ""
    x, y = spot["x"], spot["y"]
    if area := spot.get("area"):
        west, north, east, south = area
        out += (
            f'<ellipse cx="{(west + east) / 2:.1f}" cy="{(north + south) / 2:.1f}" '
            f'rx="{(east - west) / 2:.1f}" ry="{(south - north) / 2:.1f}" '
            f'fill="{c.area}" fill-opacity=".16" stroke="{c.area}" stroke-width=".45" '
            'stroke-dasharray="1.6 1"/>'
        )
    if "top" in spot:
        dash = ' stroke-dasharray="2.4 1.3"' if row["kind"] == "trough" else ""
        return out + (
            f'<path d="M{x:.1f} {spot["top"]:.1f}V{spot["bottom"]:.1f}" fill="none" '
            f'stroke="{c.ink}" stroke-width="1.1"{dash}/>'
        )
    if (heading := spot.get("heading")) is not None:
        ux, uy = math.sin(math.radians(heading)), -math.cos(math.radians(heading))
        sx, sy = x + ux * 5, y + uy * 5
        ex, ey = sx + ux * 6, sy + uy * 6
        out += (
            f'<path d="M{sx:.1f} {sy:.1f}L{ex:.1f} {ey:.1f}'
            f"M{ex - ux * 2 - uy * 1.3:.1f} {ey - uy * 2 + ux * 1.3:.1f}"
            f"L{ex:.1f} {ey:.1f}L{ex - ux * 2 + uy * 1.3:.1f} "
            f'{ey - uy * 2 - ux * 1.3:.1f}" fill="none" stroke="{c.ink}" '
            'stroke-width=".6"/>'
        )
    return out + _symbol(row["kind"], x, y, c)


class _Box(NamedTuple):
    left: float
    top: float
    right: float
    bottom: float

    def shared(self, other: _Box) -> float:
        across = min(self.right, other.right) - max(self.left, other.left)
        down = min(self.bottom, other.bottom) - max(self.top, other.top)
        return max(0.0, across) * max(0.0, down)

    def outside(self) -> float:
        return max(0.0, -self.left, -self.top, self.right - WIDTH, self.bottom - HEIGHT)


def _freest(boxes: list[_Box], drawn: list[_Box], names: list[_Box]) -> _Box:
    """The box that covers the least; the first of equals. A number over another number
    cannot be read, over a symbol it can."""
    best = min(
        boxes,
        key=lambda box: (
            box.outside() * 100
            + sum(box.shared(name) for name in names) * 20
            + sum(box.shared(symbol) for symbol in drawn)
        ),
    )
    names.append(best)
    return best


def _labels(table: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], _Box]:
    """Where the number of each system stands, and the name of Grenada."""
    gx, gy = _x(GRENADA_AT[0]), _y(GRENADA_AT[1])
    taken = [_Box(gx - 1.5, gy - 1.5, gx + 1.5, gy + 1.5)]
    for row in table:
        spot = row["spot"]
        top, bottom = spot.get("top", spot["y"] - 4), spot.get("bottom", spot["y"] + 4)
        taken.append(_Box(spot["x"] - 4, top, spot["x"] + 4, bottom))
    names: list[_Box] = []
    home = _freest(
        [
            _Box(gx + dx, gy + dy, gx + dx + 15, gy + dy + 4)
            for dx, dy in ((2.2, -2), (-17.2, -2), (4.5, 3), (4.5, -7), (-20, 3))
        ],
        taken,
        names,
    )
    labels = []
    for row in table:
        x, y = row["spot"]["x"], row["spot"]["y"]
        boxes = [_Box(x + a, y + b, x + a + NUMBER, y + b + NUMBER) for a, b in PLACES]
        best = _freest(boxes, taken, names)
        labels.append({"text": row["number"], "left": best.left, "top": best.top})
    return labels, home


def _image(width: float, height: float, body: str, alt: str) -> Markup:
    svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" '
        f'width="{width}mm" height="{height}mm">{body}</svg>'
    )
    data = base64.b64encode(svg.encode()).decode()
    return Markup('<img alt="{}" src="data:image/svg+xml;base64,{}">').format(alt, data)


def sea_map(table: list[dict[str, Any]], colours: Colours) -> dict[str, Any] | None:
    """The map with its numbers and key, or None when no system has a place on it."""
    placed = [row for row in table if row["spot"]]
    if not placed:
        return None
    alt = "Map of the tropical North Atlantic. " + " ".join(
        f"{row['number']}: {row['name']}, {row['position']}." for row in placed
    )
    kinds = [row["kind"] for row in placed]
    key = [
        (_image(7, 7, _symbol(kind, 3.5, 3.5, colours, 1.9), "Symbol"), KINDS[kind])
        for kind in KINDS
        if kind in kinds
    ]
    if any("area" in row["spot"] for row in placed):
        area = (
            f'<ellipse cx="3.5" cy="3.5" rx="3.2" ry="2.2" fill="{colours.area}" '
            f'fill-opacity=".16" stroke="{colours.area}" stroke-width=".45" '
            'stroke-dasharray="1.2 .8"/>'
        )
        key.append((_image(7, 7, area, "Symbol"), "May form here"))
    labels, home = _labels(placed)
    body = _background(colours) + "".join(_drawn(row, colours) for row in placed)
    return {
        "image": _image(WIDTH, HEIGHT, body, alt),
        "labels": labels,
        "key": key,
        "absent": [row["number"] for row in table if not row["spot"]],
        "home": home,
        "degrees": [(f"{-lon}° W", _x(lon) + 0.7) for lon in range(-90, -20, 20)],
    }
