"""Automatic checks on station values (#1310, ADR-0056 item 4).

Four checks in the manner of WMO-No. 488 (GOS Guide) and WMO-No. 1131 basic quality
control: plausible range, time consistency (step), persistence (stuck sensor) and a
statistical spike. The ideas follow ``core/qc/validators.py`` in
https://github.com/wmo-raf/adl (MIT); no upstream code is copied.

The functions are pure. A check whose parameter is ``None`` is off, so an element
with no limits is never flagged. A check that does not suit the element is off too
(``fitted``), whatever its stored limit says. Flags only warn: they are stored with the value and
never block storage or sending. Thresholds live in ``observations.qc_limits``
(migration ``eregister_0011``) and are read by ``store``.
"""

import statistics
from collections.abc import Sequence
from dataclasses import dataclass, replace
from datetime import datetime
from typing import Final

OUT_OF_RANGE: Final = "out_of_range"
STEP: Final = "step"
STUCK: Final = "stuck"
SPIKE: Final = "spike"

# The least number of earlier values a spike check needs for a usable deviation.
MIN_SPIKE_SAMPLES: Final = 3
SECONDS_PER_MINUTE: Final = 60
DEGREES_PER_CIRCLE: Final = 360

# Which checks suit which element; the range check suits all of them. Step, stuck and
# spike assume a value that moves smoothly along a straight line, as temperature and
# pressure do. Wind direction is a circle and holds still in a steady wind, so it takes
# the step only, measured round the circle. Rain stays at zero and then jumps. The
# maximum and minimum temperatures hold still for hours by design and jump when a new
# period starts. Any element not named here gets the range check alone until it is
# shown to suit more.
SMOOTH_ELEMENTS: Final = frozenset(
    {
        "air_temperature",
        "wet_bulb_temperature",
        "dew_point",
        "station_pressure",
        "mean_sea_level_pressure",
    }
)
CIRCULAR_ELEMENTS: Final = frozenset({"wind_direction"})
STEP_ELEMENTS: Final = SMOOTH_ELEMENTS | CIRCULAR_ELEMENTS
STUCK_ELEMENTS: Final = SMOOTH_ELEMENTS
SPIKE_ELEMENTS: Final = SMOOTH_ELEMENTS


@dataclass(frozen=True)
class Limits:
    """Thresholds for one element (and station). ``None`` switches a check off."""

    range_min: float | None = None
    range_max: float | None = None
    max_step: float | None = None
    step_window_minutes: int | None = None
    stuck_count: int | None = None
    spike_window: int | None = None
    spike_sigma: float | None = None
    circular: bool = False

    def history_needed(self) -> int:
        """How many earlier values the checks read."""
        need = 0
        if self.max_step is not None:
            need = max(need, 1)
        if self.stuck_count is not None:
            need = max(need, self.stuck_count - 1)
        if self.spike_window is not None and self.spike_sigma is not None:
            need = max(need, self.spike_window)
        return need


def unsuited_checks(element: str, *, step: bool, stuck: bool, spike: bool) -> list[str]:
    """Of the checks asked for, the names of those that do not suit ``element``."""
    asked = (
        (STEP, step, STEP_ELEMENTS),
        (STUCK, stuck, STUCK_ELEMENTS),
        (SPIKE, spike, SPIKE_ELEMENTS),
    )
    return [name for name, wanted, suits in asked if wanted and element not in suits]


def fitted(element: str, limits: Limits) -> Limits:
    """``limits`` as they apply to ``element``: unsuited checks are switched off."""
    step = element in STEP_ELEMENTS
    spike = element in SPIKE_ELEMENTS
    return replace(
        limits,
        max_step=limits.max_step if step else None,
        step_window_minutes=limits.step_window_minutes if step else None,
        stuck_count=limits.stuck_count if element in STUCK_ELEMENTS else None,
        spike_window=limits.spike_window if spike else None,
        spike_sigma=limits.spike_sigma if spike else None,
        circular=element in CIRCULAR_ELEMENTS,
    )


@dataclass(frozen=True)
class Reading:
    time: datetime
    value: float


def check_value(
    time: datetime,
    value: float | None,
    previous: Sequence[Reading],
    limits: Limits | None,
) -> list[str]:
    """Flags for ``value`` given earlier readings (newest first) of the same series."""
    if value is None or limits is None:
        return []
    flags: list[str] = []
    if (limits.range_min is not None and value < limits.range_min) or (
        limits.range_max is not None and value > limits.range_max
    ):
        flags.append(OUT_OF_RANGE)
    if _step(time, value, previous, limits):
        flags.append(STEP)
    if _stuck(value, previous, limits):
        flags.append(STUCK)
    if _spike(value, previous, limits):
        flags.append(SPIKE)
    return flags


def _step(
    time: datetime, value: float, previous: Sequence[Reading], limits: Limits
) -> bool:
    if limits.max_step is None or limits.step_window_minutes is None or not previous:
        return False
    last = previous[0]
    gap = (time - last.time).total_seconds() / SECONDS_PER_MINUTE
    if gap <= 0 or gap > limits.step_window_minutes:
        return False
    change = abs(value - last.value)
    if limits.circular:  # 350 to 010 is 20 degrees, not 340
        change %= DEGREES_PER_CIRCLE
        change = min(change, DEGREES_PER_CIRCLE - change)
    return change > limits.max_step


def _stuck(value: float, previous: Sequence[Reading], limits: Limits) -> bool:
    if limits.stuck_count is None:
        return False
    needed = limits.stuck_count - 1
    recent = previous[:needed]
    return len(recent) == needed and all(r.value == value for r in recent)


def _spike(value: float, previous: Sequence[Reading], limits: Limits) -> bool:
    if limits.spike_window is None or limits.spike_sigma is None:
        return False
    window = [r.value for r in previous[: limits.spike_window]]
    if len(window) < MIN_SPIKE_SAMPLES:
        return False
    spread = statistics.pstdev(window)
    if spread == 0:  # a flat window is the stuck check's business
        return False
    return abs(value - statistics.fmean(window)) > limits.spike_sigma * spread
