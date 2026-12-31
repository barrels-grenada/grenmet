"""What an amendment takes over from the forecast of the TAF it amends (#4102).

An amendment begins when it is drafted, often hours into the TAF, and the IWXXM reader
refuses a group that begins before its message does. The copy says the same as the TAF
for the hours that are left: a TEMPO or PROB that is over is left out, a BECMG or FM that
is complete goes into the base forecast (it is the prevailing one by then), and a group
under way begins with the amendment. When one of them cannot be placed, or a group stands
on the wrong side of an FM that has begun, all stay as they were typed, and the coding
check names what is over or out of order.
"""

from datetime import UTC, datetime
from typing import Any

from .schemas_taf import (
    MAX_WEATHER_CODES,
    ChangeIndicator,
    TafChange,
    TafForecast,
    TafGroup,
    hour_of,
)

#: What CAVOK stands for, once a later group changes a part of it.
_CAVOK = {
    "cavok": False,
    "visibility_m": 9999,
    "weather": ["NSC"],
    "clouds": [],
    "vertical_visibility_ft": None,
}


def _after(base: TafGroup, change: TafChange) -> TafGroup | None:
    """The prevailing forecast once a change is complete: an FM replaces it, a BECMG
    changes what it names. ``None`` when a base forecast cannot say it: an FM without
    wind or visibility, or more than three codes."""
    kept: dict[str, Any] = {n: getattr(base, n) for n in TafGroup.model_fields}
    if change.indicator is ChangeIndicator.FM:
        if change.wind_speed_kt is None or not (
            change.cavok or change.visibility_m is not None
        ):
            return None
        kept = {n: getattr(change, n) for n in TafGroup.model_fields}
        kept["weather"] = [code for code in change.weather if code != "NSW"]
        return TafGroup(**kept)
    if change.wind_speed_kt is not None:
        for name in ("wind_direction_deg", "wind_speed_kt", "gust_kt"):
            kept[name] = getattr(change, name)
    # NSC is written with the weather and speaks of the cloud.
    weather = any(code != "NSC" for code in change.weather)
    cloud = (
        bool(change.clouds)
        or change.vertical_visibility_ft is not None
        or "NSC" in change.weather
    )
    if change.cavok:
        kept |= _CAVOK | {"cavok": True, "visibility_m": None, "weather": []}
    elif weather or cloud or change.visibility_m is not None:
        if base.cavok:
            kept |= _CAVOK
        if change.visibility_m is not None:
            kept["visibility_m"] = change.visibility_m
        phenomena = change.weather if weather else kept["weather"]
        sky = change.weather if cloud else kept["weather"]
        if cloud:
            kept["clouds"] = change.clouds
            kept["vertical_visibility_ft"] = change.vertical_visibility_ft
        codes = [code for code in phenomena if code not in {"NSW", "NSC"}]
        kept["weather"] = codes + [code for code in sky if code == "NSC"]
        if len(kept["weather"]) > MAX_WEATHER_CODES:
            return None
    return TafGroup(**kept)


def _begun(forecast: TafForecast, start: datetime) -> list[int]:
    """The places of the FM groups that have begun."""
    return [
        place
        for place, change in enumerate(forecast.changes)
        if change.indicator is ChangeIndicator.FM and change.from_time <= start
    ]


def _misplaced(changes: list[TafChange], begun: list[int]) -> bool:
    """Whether a group begins on the other side of one of these FM groups than it is
    written. Among themselves TEMPO, BECMG and PROB groups say the same in any order."""
    return any(
        change.from_time > changes[fm].from_time
        if place < fm
        else change.from_time < changes[fm].from_time
        for fm in begun
        for place, change in enumerate(changes)
    )


def _left(forecast: TafForecast, start: datetime) -> TafForecast:
    base, changes, hour = forecast.base, forecast.changes, hour_of(start)
    complete: list[TafChange] = []
    if begun := _begun(forecast, start):
        if _misplaced(changes, begun):
            # An FM ends what is written before it, also a group that is still to come.
            return forecast
        # An FM ends every group written before it.
        complete, changes = [changes[begun[-1]]], changes[begun[-1] + 1 :]
    # The text gives hours: what ends in the hour the amendment begins in is over.
    over = [c for c in changes if c.to_time is not None and hour_of(c.to_time) <= hour]
    becoming = [c for c in over if c.indicator is ChangeIndicator.BECMG]
    complete += sorted(becoming, key=lambda change: change.to_time or start)
    for change in complete:
        after = _after(base, change)
        if after is None:
            return forecast
        base = after
    running = [
        change.model_copy(update={"from_time": max(change.from_time, hour)})
        for change in changes
        if change not in over
    ]
    return TafForecast(base=base, changes=running)


def remaining(forecast: dict[str, Any], start: datetime) -> dict[str, Any]:
    """The stored forecast of a TAF as an amendment from ``start`` (UTC, as stored) takes
    it over; the same object when nothing is over or under way."""
    whole = TafForecast.model_validate(forecast)
    left = _left(whole, start.replace(tzinfo=UTC))
    if (left.base, left.changes) == (whole.base, whole.changes):
        return forecast
    return left.model_dump(mode="json")


def reads_differently(forecast: dict[str, Any], start: datetime) -> bool:
    """Whether that amendment says something its author did not type: another base
    forecast, or no longer a group that would still run had an FM not ended it."""
    whole, begins = TafForecast.model_validate(forecast), start.replace(tzinfo=UTC)
    left = _left(whole, begins)
    if left.base != whole.base:
        return True
    begun = _begun(whole, begins)
    return left != whole and any(
        change.to_time is not None and hour_of(change.to_time) > hour_of(begins)
        for change in whole.changes[: begun[-1] if begun else 0]
    )
