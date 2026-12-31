"""The text form of a TAF (Annex 3 Appendix 5), written from the stored data.

Times are UTC. ``issued_at`` is the origin time of an issued message; a draft
shows the time it is rendered.
"""

from datetime import datetime, timedelta

from .models import Taf, TafMessageType
from .schemas_taf import CloudLayer, TafChange, TafForecast, TafGroup


def _day_hour(moment: datetime) -> str:
    return f"{moment:%d%H}"


def _end_day_hour(moment: datetime) -> str:
    """A period that ends at midnight ends at hour 24 of the day before."""
    if moment.hour == 0:
        return f"{moment - timedelta(days=1):%d}24"
    return _day_hour(moment)


def _speed(knots: int) -> str:
    """100 kt or more is written P99: more than 99."""
    return "P99" if knots > 99 else f"{knots:02d}"


def _wind(group: TafGroup, *, legacy_calm: bool) -> str | None:
    if group.wind_speed_kt is None:
        return None
    if group.wind_speed_kt == 0 and not legacy_calm:
        return "00000KT"
    direction = (
        "VRB" if group.wind_direction_deg is None else f"{group.wind_direction_deg:03d}"
    )
    gust = f"G{_speed(group.gust_kt)}" if group.gust_kt is not None else ""
    return f"{direction}{_speed(group.wind_speed_kt)}{gust}KT"


def _cloud(layer: CloudLayer) -> str:
    kind = layer.cloud_type.value if layer.cloud_type else ""
    return f"{layer.amount.value}{layer.height_ft // 100:03d}{kind}"


def _group(group: TafGroup, *, legacy_calm: bool) -> list[str]:
    parts = [_wind(group, legacy_calm=legacy_calm)]
    if group.cavok:
        parts.append("CAVOK")
    elif group.visibility_m is not None:
        parts.append(f"{group.visibility_m:04d}")
    # NSC is entered with the weather and speaks of the cloud, so it goes last.
    parts.extend(sorted(group.weather, key=lambda code: code == "NSC"))
    if group.vertical_visibility_ft is not None:
        parts.append(f"VV{group.vertical_visibility_ft // 100:03d}")
    parts.extend(_cloud(layer) for layer in group.clouds)
    return [part for part in parts if part]


def _change(change: TafChange, *, legacy_calm: bool) -> list[str]:
    start = _day_hour(change.from_time)
    if change.indicator.value == "FM":
        lead = f"FM{change.from_time:%d%H%M}"
    else:
        end = _end_day_hour(change.to_time) if change.to_time else start
        lead = f"{change.indicator.value} {start}/{end}"
    return [lead, *_group(change, legacy_calm=legacy_calm)]


def render_forecast(forecast: TafForecast, *, legacy_calm: bool = False) -> list[str]:
    parts = _group(forecast.base, legacy_calm=legacy_calm)
    for change in forecast.changes:
        parts.extend(_change(change, legacy_calm=legacy_calm))
    return parts


def render_taf(taf: Taf, *, now: datetime, legacy_calm: bool = False) -> str:
    origin = taf.issued_at or now
    period = f"{_day_hour(taf.valid_from)}/{_end_day_hour(taf.valid_to)}"
    head = ["TAF"]
    # A cancellation is an amendment too: ``TAF AMD <icao> <time> <period> CNL``.
    if taf.message_type != TafMessageType.ORIGINAL.value:
        head.append(TafMessageType.AMENDMENT.value)
    head += [taf.aerodrome, f"{origin:%d%H%M}Z", period]
    if taf.message_type == TafMessageType.CANCELLATION.value:
        return " ".join([*head, "CNL"]) + "="
    forecast = TafForecast.model_validate(taf.forecast)
    return " ".join([*head, *render_forecast(forecast, legacy_calm=legacy_calm)]) + "="
