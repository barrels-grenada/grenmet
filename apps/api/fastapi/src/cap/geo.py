from typing import Any

from src.cap.schemas import CapAlertPublic, CapAreaPublic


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


def alerts_to_feature_collection(alerts: list[CapAlertPublic]) -> dict[str, Any]:
    features: list[dict[str, Any]] = []
    for alert in alerts:
        for info in alert.info:
            for area in info.areas:
                features.extend(_area_features(alert, area))
    return {"type": "FeatureCollection", "features": features}


def _area_features(alert: CapAlertPublic, area: CapAreaPublic) -> list[dict[str, Any]]:
    properties = {
        "id": str(alert.id),
        "identifier": alert.identifier,
        "headline": alert.info[0].headline if alert.info else alert.identifier,
        "event": alert.info[0].event if alert.info else None,
        "severity": alert.info[0].severity.value if alert.info else None,
        "urgency": alert.info[0].urgency.value if alert.info else None,
        "certainty": alert.info[0].certainty.value if alert.info else None,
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
