"""Change history of car parks, under the organisation's history subject.

Records of how full a car park was are their own history, so they are not tracked."""

from src.audit import registry

from .models import CarPark


def register() -> None:
    registry.track(
        CarPark,
        record_type="car_park",
        entity_type="platform_organisation",
        entity_id_attr="organisation_id",
        label="Car park",
    )
