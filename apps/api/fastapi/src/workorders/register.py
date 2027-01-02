"""Organisation maintenance (ADR-0067). Keep imports safe for the worker probe."""

from src.domain_manifest import (
    Domain,
    EventConsumer,
    EventDef,
    Mount,
    PermissionDef,
    WorkerJob,
)

PUBLISHER = "workorders"
ORDER_CHANGED = f"{PUBLISHER}.order_changed"


def _key(action: str, description: str) -> PermissionDef:
    return PermissionDef(
        f"workorders.{action}",
        description,
        binding="organisation",
        entitlement="workorders",
    )


DOMAIN = Domain(
    name="workorders",
    mounts=(Mount("workorders.org", "src.workorders.router:router"),),
    events=(EventDef(ORDER_CHANGED, "src.workorders.messages:WorkOrderChanged"),),
    consumes=(
        EventConsumer(
            "inspections.finding_solved",
            "src.workorders.event_handlers:finding_solved",
        ),
        EventConsumer(
            "inspections.finding_changed",
            "src.workorders.event_handlers:finding_changed",
        ),
        EventConsumer(
            "inspections.finding_accepted",
            "src.workorders.event_handlers:finding_accepted",
        ),
    ),
    schemas=("workorders",),
    model_modules=("src.workorders.models",),
    registrations=(
        "src.workorders.audit",
        "src.workorders.holds",
        "src.workorders.notifications",
        "src.workorders.settlement",
    ),
    account_deletion=("src.workorders.account_deletion:on_account_deleted",),
    upload_references=(
        "src.workorders.models:WorkOrderLine.file_id",
        "src.workorders.models:WorkOrderLine.source_file_id",
        "src.workorders.models:WorkOrderLine.hidden_file_id",
    ),
    worker_modules=("src.workorders.outbox_handlers", "src.workorders.photos"),
    jobs=(WorkerJob("src.workorders.jobs:generate_work_orders", cron={"minute": {5}}),),
    permissions=(
        PermissionDef(
            "workorders.team.manage",
            "Grant maintenance roles to other members",
            binding="organisation",
            entitlement="workorders",
        ),
        _key("orders.report", "Report a maintenance need"),
        _key("orders.read", "Read work orders"),
        _key("orders.assign", "Assign a work order"),
        _key("orders.edit", "Correct a work order and add checks"),
        _key("orders.start", "Take an open order, start or resume work"),
        _key("orders.pause", "Put work on hold"),
        _key("orders.complete", "Mark work done"),
        _key("orders.close", "Close completed work or send it back"),
        _key("orders.reopen", "Reopen closed work"),
        _key("orders.cancel", "Cancel outstanding work"),
        _key("checks.tick", "Mark checklist items"),
        _key("comments.create", "Comment on work orders"),
        _key("lines.create", "Record time or parts"),
        _key("lines.hide", "Hide a line and detach its photo"),
        _key("photos.attach", "Attach maintenance photos"),
        _key("assets.read", "Read the asset register"),
        _key("assets.create", "Register assets"),
        _key("assets.update", "Update or retire assets"),
        _key("templates.read", "Read maintenance templates"),
        _key("templates.create", "Create maintenance templates"),
        _key("schedules.read", "Read preventive schedules"),
        _key("schedules.create", "Create preventive schedules"),
        _key("schedules.update", "Edit, pause or resume preventive schedules"),
        _key("schedules.end", "End preventive schedules"),
    ),
)
