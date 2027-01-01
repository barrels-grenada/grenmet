"""Which part of a warning a public text shows.

A warning can hold several parts (CAP ``info`` blocks): other languages, or other
areas with their own level and times. Three questions, three answers:

* :func:`part_in_effect`: what is in effect now? For levels, counts and maps. A part
  that starts later is not in effect; a page shows it too, with its start.
* :func:`part_to_tell`: what must a message say that is sent once? For email, browser
  alerts, staff notices, events and saved copies. The strongest part that is not over,
  also when it starts later.
* :func:`part_withdrawn`: what did a Cancel end? What was in effect at that moment.

An All Clear for one place never stands in front of a part that still warns, and alone
it is no warning in effect. The web apps ask the same questions in
``packages/gms/src/warning-parts.ts``; both are tested with the table
``packages/gms/src/warning-parts.cases.json``. Every ``instant`` is naive
UTC.
"""

from collections.abc import Iterable, Sequence
from datetime import datetime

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

OTHER_PARTS = "Other parts have their own area, level or time. Read the full warning."
ALL_AREAS_CANCELLED = "The warning is cancelled for all its areas."


def has_started(info: CapInfo | CapInfoPublic, instant: datetime) -> bool:
    return info.effective is None or _as_naive(info.effective) <= instant


def has_ended(info: CapInfo | CapInfoPublic, instant: datetime) -> bool:
    return info.expires is not None and _as_naive(info.expires) <= instant


def is_all_clear(info: CapInfo | CapInfoPublic) -> bool:
    # The column can be null in old rows.
    return "AllClear" in (info.response_types or ())


def expected_from(info: CapInfo | CapInfoPublic, sent: datetime) -> datetime | None:
    """A hazard beginning after both issue and validity start, to the displayed minute."""
    if info.onset is None or is_all_clear(info):
        return None
    onset = _as_naive(info.onset)
    start = max(_as_naive(sent), _as_naive(info.effective or sent))
    if onset.replace(second=0, microsecond=0) <= start.replace(second=0, microsecond=0):
        return None
    return onset


def strongest_first[Info: (CapInfo, CapInfoPublic)](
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
    infos: Iterable[Info], instant: datetime
) -> list[Info]:
    """The parts that have started and are not over, the strongest first."""
    return strongest_first(
        info
        for info in infos
        if has_started(info, instant) and not has_ended(info, instant)
    )


def part_in_effect[Info: (CapInfo, CapInfoPublic)](
    infos: Iterable[Info], instant: datetime
) -> Info | None:
    """The strongest part in effect; None when there is none."""
    return next(iter(parts_in_effect(infos, instant)), None)


def part_to_tell[Info: (CapInfo, CapInfoPublic)](
    infos: Sequence[Info], instant: datetime
) -> Info | None:
    """The strongest part that is not over, started or not; of a warning that is over,
    the strongest of all."""
    left = [info for info in infos if not has_ended(info, instant)]
    return next(iter(strongest_first(left or infos)), None)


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
    language with the areas, level and times of a part that is there already. When the
    names of the areas differ it may be another warning, so both are told."""
    known = [shown] if shown else []
    others: list[Info] = []
    left = [i for i in infos if i is not shown and not has_ended(i, instant)]
    for info in strongest_first(left):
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
    return ALL_AREAS_CANCELLED if cancelled else OTHER_PARTS


def main_language(info: CapInfo | CapInfoPublic) -> str:
    """``en`` for ``en-US`` too: two kinds of English are not each other's translation."""
    return info.language[:2].lower()


def _translates(info: CapInfo | CapInfoPublic, other: CapInfo | CapInfoPublic) -> bool:
    return (
        main_language(info) != main_language(other)
        and info.severity == other.severity
        and info.effective == other.effective
        and info.expires == other.expires
        and _areas(info) == _areas(other)
    )


def _areas(info: CapInfo | CapInfoPublic) -> set[str]:
    return {area.area_desc.strip().casefold() for area in info.areas}
