"""Does the TAF in force still agree with the newest report? (pure; no I/O, #4102)

ICAO asks for a continuous watch on a TAF and names the limits at which it is amended:
the same ones that justify a change group (Annex 3, Appendix 5, 1.3). Each element of the
report is held against the forecast for its time. It differs when it passes a limit and no
TEMPO, PROB or BECMG group of that time says so either.

Advice only. One report can be a passing shower: whether the difference will last, and so
whether to amend, is for the forecaster. CB or TCU is left out, because the ICAO list names
the thunderstorm and not its cloud.
"""

import re
from collections.abc import Callable
from dataclasses import dataclass, replace
from datetime import datetime
from typing import Literal

from . import aviation_changes as changes
from . import taf as taf_reader
from .aviation_changes import ChangeState
from .aviation_rules import report_state

WatchElement = Literal["wind", "visibility", "weather", "cloud"]

_UNKNOWN_WEATHER = "//"
_UNKNOWN_CLOUD = re.compile(r"^(BKN|OVC|VV|///)///")
_TREND = ("NOSIG", "BECMG", "TEMPO", "RMK")


@dataclass(frozen=True)
class Difference:
    element: WatchElement
    #: The prevailing forecast and the report, in words.
    forecast: str
    observed: str


def _group_state(forecast: taf_reader.Forecast) -> ChangeState:
    """What a base forecast or a change group states; ``None`` for the rest."""
    wind = None
    if forecast.wind_knots is not None:
        wind = changes.Wind(
            None if forecast.wind_variable else forecast.wind_direction,
            forecast.wind_knots,
            forecast.gust_knots,
        )
    if forecast.cavok:
        return ChangeState(
            wind, changes.CAVOK_VISIBILITY_M, frozenset(), changes.Cloud(None)
        )
    bases = [feet for amount, feet, _ in forecast.layers if amount in ("BKN", "OVC")]
    if forecast.vertical_visibility_ft is not None:
        bases.append(forecast.vertical_visibility_ft)
    stated = bool(forecast.layers or bases or forecast.no_significant_cloud)
    weather = None
    if forecast.weather or forecast.no_significant_weather:
        weather = changes.weather_categories(forecast.weather)
    return ChangeState(
        wind,
        forecast.visibility_m,
        weather,
        changes.Cloud(min(bases, default=None)) if stated else None,
    )


def _merge(before: ChangeState, new: ChangeState) -> ChangeState:
    return changes.merge(
        before,
        wind=new.wind,
        visibility_m=new.visibility_m,
        weather=new.weather,
        cloud=new.cloud,
    )


def _complete(state: ChangeState) -> ChangeState:
    """A base forecast or an FM group without weather says there is none."""
    return state if state.weather is not None else replace(state, weather=frozenset())


def _only_near_by(group: taf_reader.Forecast) -> bool:
    """Only weather in the vicinity. A TEMPO or PROB group of it says nothing about the
    aerodrome, so it does not explain why the prevailing rain is missing. The scores
    have the same rule (``taf_group`` in ``src/forecast_verification/taf``)."""
    return bool(group.weather) and all(w.startswith("VC") for w in group.weather)


def forecast_at(taf: taf_reader.Taf, at: datetime) -> list[ChangeState]:
    """The prevailing forecast at ``at``, then what a TEMPO, PROB or unfinished BECMG
    group allows beside it. Empty outside the validity."""
    if (
        taf.base is None
        or taf.valid_from is None
        or taf.valid_to is None
        or not taf.valid_from <= at < taf.valid_to
    ):
        return []
    prevailing = _complete(_group_state(taf.base))
    beside: list[ChangeState] = []
    for group in taf.changes:
        state = _group_state(group)
        if group.start > at:
            continue
        if group.indicator == "FROM":
            prevailing = _complete(state)
        elif group.indicator == "BECOMING" and group.end <= at:
            prevailing = _merge(prevailing, state)
        elif at < group.end:
            if group.indicator != "BECOMING" and _only_near_by(group):
                state = replace(state, weather=None)
            beside.append(state)
    return [prevailing, *(_merge(prevailing, state) for state in beside)]


def _observed(report: str) -> ChangeState:
    """What the report says. What it leaves out is not known, never fair weather."""
    state, _ = report_state(report)
    if state.wind is None and state.visibility_m is None and state.cloud is None:
        return ChangeState()
    if state.cloud is not None:
        state = replace(state, cloud=changes.Cloud(state.cloud.ceiling_ft))
    for token in report.upper().rstrip("= ").split():
        if token in _TREND:
            break
        if token == _UNKNOWN_WEATHER:
            state = replace(state, weather=None)
        elif _UNKNOWN_CLOUD.match(token):
            state = replace(state, cloud=None)
    return state


def _wind_words(state: ChangeState) -> str:
    wind = state.wind
    if wind is None:
        return "not stated"
    direction = (
        "variable" if wind.direction_deg is None else f"{wind.direction_deg:03d}°"
    )
    gust = "" if wind.gust_kt is None else f", gusts {wind.gust_kt:.0f} kt"
    return f"{direction} {wind.speed_kt:.0f} kt{gust}"


def _visibility_words(state: ChangeState) -> str:
    metres = state.visibility_m or 0
    return "10 km or more" if metres >= changes.CAVOK_VISIBILITY_M else f"{metres} m"


def _weather_words(state: ChangeState) -> str:
    return ", ".join(sorted(state.weather or ())) or "no significant weather"


def _cloud_words(state: ChangeState) -> str:
    feet = state.cloud.ceiling_ft if state.cloud else None
    return "no BKN or OVC" if feet is None else f"BKN or OVC at {feet} ft"


_ELEMENTS: dict[
    WatchElement,
    tuple[Callable[[ChangeState], ChangeState], Callable[[ChangeState], str]],
] = {
    "wind": (lambda s: ChangeState(wind=s.wind), _wind_words),
    "visibility": (
        lambda s: ChangeState(visibility_m=s.visibility_m),
        _visibility_words,
    ),
    "weather": (lambda s: ChangeState(weather=s.weather), _weather_words),
    "cloud": (lambda s: ChangeState(cloud=s.cloud), _cloud_words),
}


def differences(taf: taf_reader.Taf, report: str, at: datetime) -> list[Difference]:
    """The elements in which a report made at ``at`` differs from the TAF."""
    allowed = forecast_at(taf, at)
    if not allowed:
        return []
    seen = _observed(report)
    return [
        Difference(element, words(allowed[0]), words(seen))
        for element, (only, words) in _ELEMENTS.items()
        if all(changes.taf_criteria(only(state), only(seen)) for state in allowed)
    ]


__all__ = ["Difference", "WatchElement", "differences", "forecast_at"]
