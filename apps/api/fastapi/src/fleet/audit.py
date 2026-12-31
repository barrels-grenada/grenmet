"""Keep only operational identifiers, times, dates and state."""

from src.audit import registry

from . import models as m


def register() -> None:
    private = (
        "holder_name",
        "holder_company",
        "opens",
        "number",
        "note",
        "request_hash",
        "client_key",
        "reason",
        "name",
        "registration",
        "home_place",
        "asset_code",
        "old_text",
        "new_text",
        "blocked_reason",
        "answers",
        "repair_note",
        "work_order_number",
        "work_order_reason",
        "work_order_status",
        "work_order_id",
        "work_order_assigned_to",
    )
    for model in (
        m.Key,
        m.KeyEvent,
        m.Vehicle,
        m.VehicleEvent,
        m.VehicleCheck,
        m.Defect,
    ):
        registry.track(
            model,
            record_type="fleet_" + model.__tablename__,
            entity_type="platform_organisation",
            entity_id_attr="organisation_id",
            exclude=private,
        )
