"""Which part of a warning a public text shows.

A warning can hold several parts (CAP ``info`` blocks): other languages, or other
areas with their own level and times. Three questions, three answers:

* :func:`part_in_effect`: what is in effect now? For lists, levels, counts and maps. A
  part that starts later is not in effect. The one exception is
  :func:`parts_standing_in`: an Update may not leave a place without its warning.
* :func:`part_to_tell`: what must a message say that is sent once? For email, browser
  alerts, staff notices, events and saved copies. The strongest part that is not over,
  also when it starts later.
* :func:`part_withdrawn`: what did a Cancel end? What was in effect at that moment.

An All Clear for one place never stands in front of a part that still warns. The web
apps ask the same questions in ``packages/gms/src/warning-parts.ts``; both are tested
with the table ``packages/gms/src/warning-parts.cases.json``. Every ``instant`` is naive
UTC.
"""

import re
from collections.abc import Collection, Iterable, Sequence
from datetime import datetime
from uuid import UUID

from src.cap.common import _as_naive
from src.cap.models import CapInfo
from src.cap.schemas import CapInfoPublic
from src.hazard_library.cap_codes import CapSeverity

SEVERITY_ORDER = {
    CapSeverity.EXTREME: 0,
    CapSeverity.SEVERE: 1,
    CapSeverity.MODERATE: 2,
    CapSeverity.MINOR: 3,
    CapSeverity.UNKNOWN: 4,
}

OTHER_AREAS = "Other areas have their own level. Read the full warning."
ALL_AREAS_CANCELLED = "The warning is cancelled for all its areas."

_BETWEEN_PLACES = re.compile(r"\s*(?:[,;&]|\band\b)\s*", re.IGNORECASE)


def has_started(info: CapInfo | CapInfoPublic, instant: datetime) -> bool:
    return info.effective is None or _as_naive(info.effective) <= instant


def has_ended(info: CapInfo | CapInfoPublic, instant: datetime) -> bool:
    return info.expires is not None and _as_naive(info.expires) <= instant


def is_all_clear(info: CapInfo | CapInfoPublic) -> bool:
    # The column can be null in old rows.
    return "AllClear" in (info.response_types or ())


def _strongest_first[Info: (CapInfo, CapInfoPublic)](
    infos: Iterable[Info],
) -> list[Info]:
    """Parts that warn before an All Clear, then English, then the most severe."""
    return sorted(
        infos,
        key=lambda info: (
            is_all_clear(info),
            not info.language.lower().startswith("en"),
            SEVERITY_ORDER[CapSeverity(info.severity)],
            info.sequence,
            str(info.id),
        ),
    )


def parts_in_effect[Info: (CapInfo, CapInfoPublic)](
    infos: Iterable[Info], instant: datetime, standing_in: Collection[UUID] = ()
) -> list[Info]:
    """The parts that have started and are not over, the strongest first.

    ``standing_in`` holds the ids of the parts that show before their start
    (:func:`parts_standing_in`).
    """
    return _strongest_first(
        info
        for info in infos
        if (has_started(info, instant) or info.id in standing_in)
        and not has_ended(info, instant)
    )


def part_in_effect[Info: (CapInfo, CapInfoPublic)](
    infos: Iterable[Info], instant: datetime, standing_in: Collection[UUID] = ()
) -> Info | None:
    """The strongest part in effect; None when there is none."""
    return next(iter(parts_in_effect(infos, instant, standing_in)), None)


def part_to_tell[Info: (CapInfo, CapInfoPublic)](
    infos: Sequence[Info], instant: datetime
) -> Info | None:
    """The strongest part that is not over, started or not; of a warning that is over,
    the strongest of all."""
    left = [info for info in infos if not has_ended(info, instant)]
    return next(iter(_strongest_first(left or infos)), None)


def part_withdrawn[Info: (CapInfo, CapInfoPublic)](
    infos: Sequence[Info], instant: datetime
) -> Info | None:
    """The strongest part that warned at ``instant``, the moment of the Cancel; of a
    warning cancelled before its start, the part it would have started with."""
    warned = [i for i in parts_in_effect(infos, instant) if not is_all_clear(i)]
    return warned[0] if warned else part_to_tell(infos, instant)


def other_parts[Info: (CapInfo, CapInfoPublic)](
    infos: Iterable[Info], shown: Info | None, instant: datetime
) -> list[Info]:
    """The parts beside ``shown`` that are not over. A translation is not one: another
    language with the level and times of a part that is there already."""
    known = [shown] if shown else []
    others: list[Info] = []
    left = [i for i in infos if i is not shown and not has_ended(i, instant)]
    for info in _strongest_first(left):
        if not any(_translates(info, part) for part in known):
            known.append(info)
            others.append(info)
    return others


def note_on_other_parts[Info: (CapInfo, CapInfoPublic)](
    infos: Iterable[Info],
    shown: Info | None,
    instant: datetime,
    *,
    cancelled: bool = False,
) -> str | None:
    """What a text with room for one part says about the others, if there are any."""
    if not other_parts(infos, shown, instant):
        return None
    return ALL_AREAS_CANCELLED if cancelled else OTHER_AREAS


def _translates(info: CapInfo | CapInfoPublic, other: CapInfo | CapInfoPublic) -> bool:
    return (
        info.language[:2].lower() != other.language[:2].lower()
        and info.severity == other.severity
        and info.effective == other.effective
        and info.expires == other.expires
    )


def _places(infos: Iterable[CapInfo | CapInfoPublic]) -> set[str]:
    """The names of the areas, one by one: "North, South" names two places."""
    names: set[str] = set()
    for info in infos:
        text = ",".join(area.area_desc for area in info.areas).casefold()
        # A part without an area is about one place without a name.
        names.update([name for name in _BETWEEN_PLACES.split(text) if name] or [""])
    return names


def parts_standing_in[Info: (CapInfo, CapInfoPublic)](
    infos: Iterable[Info],
    replaced: Sequence[CapInfo | CapInfoPublic],
    instant: datetime,
) -> list[Info]:
    """The parts of an Update that show before their own start.

    ``replaced`` are the parts that people saw at ``instant``, the moment at which the
    Update replaced their warning. A later part shows from then on when a place of it
    had that warning and no part of the Update is or was there sooner. So no place loses
    its warning at the change, and none gets it back between two periods.
    """
    warned = [info for info in replaced if not is_all_clear(info)]
    if not warned:
        return []
    left = [info for info in infos if not has_ended(info, instant)]
    running: list[Info] = [i for i in left if has_started(i, instant)]
    waiting = [
        (_as_naive(info.effective), info)
        for info in left
        if info.effective and not has_started(info, instant)
    ]
    found: list[Info] = []
    for start, info in waiting:
        sooner: list[Info] = [other for begins, other in waiting if begins < start]
        places = _places([info]) - _places([*running, *sooner])
        # Nothing of the Update is in effect: its first parts take over, also when
        # their places have other names.
        if places and (not running or places & _places(warned)):
            found.append(info)
    return found
