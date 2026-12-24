"""Keep ids and workflow changes. Free text must never enter history."""

from src.audit import registry

from . import models


def register() -> None:
    for model, record, exclude in (
        (
            models.WorkOrder,
            "work_order",
            (
                "title",
                "description",
                "place",
                "team",
                "category",
                "place_kind",
                "place_id",
                "source_kind",
                "waiting_reason",
                "cancel_reason",
                "latitude",
                "longitude",
            ),
        ),
        (
            models.WorkOrderAsset,
            "work_order_asset",
            ("name", "code", "kind", "note", "place"),
        ),
        (
            models.WorkOrderTemplate,
            "work_order_template",
            ("title", "description", "category", "checks"),
        ),
        (models.WorkOrderSchedule, "work_order_schedule", ("place",)),
        (models.WorkOrderLine, "work_order_line", ("text", "part", "hidden_reason")),
        (models.WorkOrderCheck, "work_order_check", ("label",)),
    ):
        registry.track(
            model,
            record_type=record,
            entity_type="platform_organisation",
            entity_id_attr="organisation_id",
            exclude=exclude,
        )
