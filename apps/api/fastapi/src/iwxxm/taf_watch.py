"""Does the TAF in force still agree with the newest report? (pure; no I/O, #4102)

ICAO asks for a continuous watch on a TAF and names the limits at which it is amended:
the same ones that justify a change group (Annex 3, Appendix 5, 1.3). Each element of the
report is held against the forecast for its time. It differs when it passes a limit and no
TEMPO, PROB or BECMG group of that time says so either. A group explains what it says and
nothing in between: after ``TEMPO TSRA`` a shower without thunder is still a difference.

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
from .aviation_rules import WEATHER, is_allowed_weather, report_state

WatchElement = Literal["wind", "visibility", "weather", "cloud"]

_TIME = re.compile(r"^\d{6}Z$")
#: Its speed is known and its direction is not: half a wind is not compared.
_UNKNOWN_DIRECTION = re.compile(r"^///P?\d{2}")
_UNKNOWN_WEATHER = "//"
_UNKNOWN_CLOUD = re.compile(r"^(BKN|OVC|VV|///)///")
_CEILING = re.compile(r"^(BKN|OVC|VV)\d{3}")
_TREND = ("NOSIG", "BECMG", "TEMPO", "RMK")


@dataclass(frozen=True)
class Difference:
    element: WatchElement
    #: The prevailing forecast and the report, in words.
    forecast: str
    observed: str


@dataclass(frozen=True)
class Comparison:
    differences: list[Difference]
    #: The report or the TAF does not say enough. Neither a difference nor agreement.
    not_compared: list[WatchElement]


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


def _forbidden_weather(group: taf_reader.Forecast) -> bool:
    """MIRA or VCRA: what such a group means nobody can tell, so its weather is unknown,
    as in the scores. Unknown weather never makes a difference."""
    return not all(map(is_allowed_weather, group.weather))


def _in_full(group: taf_reader.Forecast) -> ChangeState:
    """A base forecast or an FM group: without weather it says there is none."""
    state = _group_state(group)
    weather = None if _forbidden_weather(group) else state.weather or frozenset()
    return replace(state, weather=weather)


def _only_near_by(group: taf_reader.Forecast) -> bool:
    """Only weather in the vicinity. A TEMPO or PROB group of it says nothing about the
    aerodrome, so it does not explain why the prevailing rain is missing. The scores
    have the same rule (``taf_group`` in ``src/forecast_verification/taf``)."""
    return bool(group.weather) and all(w.startswith("VC") for w in group.weather)


def _changed_by(before: ChangeState, group: taf_reader.Forecast) -> ChangeState:
    """A TEMPO, PROB or BECMG group: only what it states changes."""
    state = _group_state(group)
    if group.indicator != "BECOMING" and _only_near_by(group):
        state = replace(state, weather=None)
    after = _merge(before, state)
    return replace(after, weather=None) if _forbidden_weather(group) else after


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
    prevailing = _in_full(taf.base)
    beside: list[taf_reader.Forecast] = []
    for group in taf.changes:
        if group.start > at:
            continue
        if group.indicator == "FROM":
            # It ends every group that is written before it.
            prevailing = _in_full(group)
            beside.clear()
        elif group.indicator == "BECOMING" and group.end <= at:
            prevailing = _changed_by(prevailing, group)
        elif at < group.end:
            beside.append(group)
    return [prevailing, *(_changed_by(prevailing, group) for group in beside)]


def _observed(report: str) -> ChangeState:
    """What the report says. What it leaves out is not known, never fair weather."""
    tokens = report.upper().rstrip("= ").split()
    # A station can be called like a weather group: FZ is the Congo, so FZRA can be one.
    begin = next((i + 1 for i, token in enumerate(tokens) if _TIME.match(token)), 0)
    body = tokens[begin:]
    state, _ = report_state(" ".join(body))
    if state.wind is None and state.visibility_m is None and state.cloud is None:
        return ChangeState()
    if state.cloud is not None:
        state = replace(state, cloud=changes.Cloud(state.cloud.ceiling_ft))
    ceiling = False
    # No weather is said only by a report that goes on to its cloud, as in the scores.
    weather_known = state.cloud is not None
    for token in body:
        if token in _TREND:
            break
        if token == _UNKNOWN_WEATHER or (
            WEATHER.match(token) and not is_allowed_weather(token)
        ):
            state = replace(state, weather=None)
        elif WEATHER.match(token):
            weather_known = True
        elif _UNKNOWN_DIRECTION.match(token):
            state = replace(state, wind=None)
        elif _CEILING.match(token):
            ceiling = True
        elif _UNKNOWN_CLOUD.match(token) and not ceiling:
            # Layers stand from the lowest up: one above a known ceiling changes nothing.
            state = replace(state, cloud=None)
            weather_known = weather_known or state.visibility_m is not None
    return state if weather_known else replace(state, weather=None)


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


def compare(taf: taf_reader.Taf, report: str, at: datetime) -> Comparison:
    """A report made at ``at`` against the TAF, element by element."""
    allowed, seen = forecast_at(taf, at), _observed(report)
    differences: list[Difference] = []
    not_compared: list[WatchElement] = []
    for element, (only, words) in _ELEMENTS.items():
        report_says = only(seen)
        taf_says = [said for s in allowed if (said := only(s)) != ChangeState()]
        if report_says == ChangeState() or not taf_says:
            not_compared.append(element)
        elif not all(changes.taf_criteria(said, report_says) for said in taf_says):
            continue
        elif len(taf_says) < len(allowed):
            # A group whose meaning nobody can tell may be what explains it.
            not_compared.append(element)
        else:
            differences.append(Difference(element, words(allowed[0]), words(seen)))
    return Comparison(differences, not_compared)


__all__ = ["Comparison", "Difference", "WatchElement", "compare", "forecast_at"]
