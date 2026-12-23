from collections.abc import Collection
from datetime import datetime
from typing import Any
from uuid import UUID

from src.cap.leading import is_all_clear, parts_in_effect
from src.cap.schemas import CapAlertPublic, CapAreaPublic, CapInfoPublic


def circle_values(
    circle: dict[str, float],
) -> tuple[float | None, float | None, float | None]:
    """(lat, lon, radius in km) of a stored circle, under either field name."""
    lat, lon = circle.get("lat"), circle.get("lon")
    radius = circle.get("radius")
    if lat is None:
        lat = circle.get("latitude")
    if lon is None:
        lon = circle.get("longitude")
    if radius is None:
        radius = circle.get("radius_km")
    return lat, lon, radius


def alerts_to_feature_collection(
    alerts: list[CapAlertPublic],
    *,
    now: datetime,
    standing_in: Collection[UUID] = frozenset(),
) -> dict[str, Any]:
    """Every area under a warning at ``now``, with the text and level of its own part.

    A part that is over or has not started colours nothing, and neither does an All
    Clear: its area is no longer under a warning. ``standing_in`` holds the parts that
    show before their own start (``public_queries.parts_standing_in``).
    """
    features: list[dict[str, Any]] = []
    for alert in alerts:
        for info in parts_in_effect(alert.info, now, standing_in):
            if is_all_clear(info):
                continue
            for area in info.areas:
                features.extend(_area_features(alert, info, area))
    return {"type": "FeatureCollection", "features": features}


def _area_features(
    alert: CapAlertPublic, info: CapInfoPublic, area: CapAreaPublic
) -> list[dict[str, Any]]:
    properties = {
        "id": str(alert.id),
        "identifier": alert.identifier,
        "headline": info.headline,
        "event": info.event,
        "severity": info.severity.value,
        "urgency": info.urgency.value,
        "certainty": info.certainty.value,
        "areaDesc": area.area_desc,
        "xmlUrl": alert.xml_url,
    }
    features: list[dict[str, Any]] = []

    if area.geometry:
        features.append(_feature(area.geometry, properties))
    for polygon in area.polygons:
        features.append(
            _feature({"type": "Polygon", "coordinates": [polygon]}, properties)
        )
    for multipolygon in area.multipolygons:
        features.append(
            _feature({"type": "MultiPolygon", "coordinates": multipolygon}, properties)
        )
    for circle in area.circles:
        lat, lon, radius = circle_values(circle)
        lat, lon, radius = lat or 0, lon or 0, radius or 0
        circle_properties = {**properties, "radiusKm": radius}
        features.append(
            _feature(
                {"type": "Point", "coordinates": [lon, lat]},
                circle_properties,
            )
        )
    if not features:
        features.append(_feature(None, properties))
    return features


def _feature(
    geometry: dict[str, Any] | None, properties: dict[str, Any]
) -> dict[str, Any]:
    return {"type": "Feature", "geometry": geometry, "properties": properties}
