"""What an amendment takes over from the forecast of the TAF it amends (#4102).

An amendment begins when it is drafted, often hours into the TAF, and the IWXXM reader
refuses a group that begins before its message does. The copy says the same as the TAF
for the hours that are left: a TEMPO or PROB that is over is left out, a BECMG or FM that
is complete goes into the base forecast (it is the prevailing one by then), and a group
under way begins with the amendment.
"""

from datetime import UTC, datetime
from typing import Any

from .schemas_taf import ChangeIndicator, TafChange, TafForecast, TafGroup, hour_of

#: What CAVOK stands for, once a later group changes a part of it.
_CAVOK = {"cavok": False, "visibility_m": 9999, "weather": ["NSC"], "clouds": []}


def _after(base: TafGroup, change: TafChange) -> TafGroup:
    """The prevailing forecast once a change is complete. A BECMG changes what it names;
    an FM names everything, and a wind or visibility it lacks stays as it was."""
    kept: dict[str, Any] = {n: getattr(base, n) for n in TafGroup.model_fields}
    if change.wind_speed_kt is not None:
        for name in ("wind_direction_deg", "wind_speed_kt", "gust_kt"):
            kept[name] = getattr(change, name)
    whole = change.indicator is ChangeIndicator.FM
    # NSC is written with the weather and speaks of the cloud.
    weather = whole or any(code != "NSC" for code in change.weather)
    cloud = whole or bool(change.clouds) or "NSC" in change.weather
    if change.cavok:
        kept |= {"cavok": True, "visibility_m": None, "weather": [], "clouds": []}
    elif weather or cloud or change.visibility_m is not None:
        if base.cavok:
            kept |= _CAVOK
        if change.visibility_m is not None:
            kept["visibility_m"] = change.visibility_m
        phenomena = change.weather if weather else kept["weather"]
        sky = change.weather if cloud else kept["weather"]
        if cloud:
            kept["clouds"] = change.clouds
        codes = [code for code in phenomena if code not in {"NSW", "NSC"}]
        codes += [code for code in sky if code == "NSC"]
        # A group holds three codes; the weather goes before a clear sky.
        kept["weather"] = codes[:3]
    return TafGroup(**kept)


def _left(forecast: TafForecast, start: datetime) -> TafForecast:
    base, changes, hour = forecast.base, forecast.changes, hour_of(start)
    begun = [
        place
        for place, change in enumerate(changes)
        if change.indicator is ChangeIndicator.FM and change.from_time <= start
    ]
    if begun:
        # An FM ends every group written before it.
        base, changes = _after(base, changes[begun[-1]]), changes[begun[-1] + 1 :]
    # The text gives hours: what ends in the hour the amendment begins in is over.
    over = [c for c in changes if c.to_time is not None and hour_of(c.to_time) <= hour]
    for change in sorted(over, key=lambda change: change.to_time or start):
        if change.indicator is ChangeIndicator.BECMG:
            base = _after(base, change)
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
