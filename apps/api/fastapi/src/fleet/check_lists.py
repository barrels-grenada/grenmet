"""Published versions are immutable. Append a version for the next change."""

from src.exceptions import AppValidationError

from . import schemas as s


def point(
    key: str, label: str, *, safety: bool = True, optional: bool = False
) -> s.Point:
    return s.Point(key=key, label=label, safety=safety, may_not_apply=optional)


_ROAD = [
    point("tyres", "Tyres"),
    point("brakes", "Brakes"),
    point("lights", "Lights"),
    point("body", "Body damage", safety=False),
    point("papers", "Papers", safety=False),
]
_ENGINE = [
    point("steering", "Steering"),
    point("mirrors", "Mirrors"),
    point("horn", "Horn"),
    point("leaks", "Leaks"),
    point("fuel", "Fuel or charge", safety=False),
]
_CAB = [point("windscreen", "Windscreen and wipers"), point("belts", "Seat belts")]
_EQUIPMENT = [
    point("beacon", "Warning beacon", safety=False, optional=True),
    point("extinguisher", "Fire extinguisher", safety=False, optional=True),
]
_TRAILER = [point("coupling", "Coupling and chains")]


def _versions(kind: str) -> tuple[s.CheckList, ...]:
    points = _ROAD + (_TRAILER if kind == "trailer" else _ENGINE)
    if kind not in ("trailer", "motorcycle"):
        points += _CAB + _EQUIPMENT
    points.append(point("first_aid", "First-aid kit", safety=False, optional=True))
    optional: set[str] = set()
    if kind in ("tractor", "other"):
        optional = {"windscreen", "belts", "mirrors", "horn"}
    elif kind == "trailer":
        optional = {"brakes", "lights"}
    points = [
        p.model_copy(update={"may_not_apply": True}) if p.key in optional else p
        for p in points
    ]
    return (s.CheckList(version=1, points=points),)


LISTS = {
    k: _versions(k)
    for k in (
        "car",
        "van",
        "bus",
        "truck",
        "tractor",
        "motorcycle",
        "trailer",
        "fire_vehicle",
        "other",
    )
}


#: Every point that was ever on a list. One key means the same on each kind.
LABELS = {
    item.key: item.label
    for versions in LISTS.values()
    for version in versions
    for item in version.points
}


def evaluate(kind: str, body: s.CheckSend) -> tuple[s.Result, list[s.Point]]:
    checklist = next(
        (v for v in LISTS[kind][-2:] if v.version == body.list_version), None
    )
    if checklist is None:
        raise AppValidationError(
            "The check list has changed. Load it again and answer the new points."
        )
    answers = {a.key: a for a in body.answers}
    if len(answers) != len(body.answers) or answers.keys() != {
        p.key for p in checklist.points
    }:
        raise AppValidationError(
            "A point is missing or answered twice. Answer each point once."
        )
    faults = []
    for item in checklist.points:
        answer = answers[item.key]
        if answer.answer == "not_applicable" and not item.may_not_apply:
            raise AppValidationError(
                f"{item.label}: this point always applies. Look at it and answer OK or fault."
            )
        if answer.answer != "ok" and not answer.remark:
            raise AppValidationError(
                f"{item.label}: say what is wrong, or why the point does not apply."
            )
        if answer.answer == "fault":
            faults.append(item)
    if any(p.safety for p in faults):
        return "failed", faults
    return ("faults" if faults else "passed"), faults
