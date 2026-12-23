"""Keys and vehicles for members of one organisation."""

from src.domain_manifest import Domain, Mount, PermissionDef, WorkerJob

DOMAIN = Domain(
    name="fleet",
    mounts=(Mount("fleet.org", "src.fleet.router:router"),),
    schemas=("fleet",),
    model_modules=("src.fleet.models",),
    registrations=("src.fleet.audit", "src.fleet.notifications"),
    account_deletion=("src.fleet.account_deletion:on_account_deleted",),
    jobs=(
        WorkerJob("src.fleet.jobs:remind_fleet", cron={"hour": {11}, "minute": {40}}),
        WorkerJob(
            "src.fleet.jobs:remove_fleet_holders", cron={"hour": {12}, "minute": {10}}
        ),
    ),
    # Enable each consumer when its publisher declares the event.
    # consumes=(
    #     EventConsumer("tenancies.key_handed_out", "src.fleet.tenant_keys:receive"),
    #     EventConsumer("tenancies.key_taken_back", "src.fleet.tenant_keys:receive"),
    #     EventConsumer("workorders.order_changed", "src.fleet.work_orders:receive"),
    # ),
    permissions=(
        PermissionDef(
            "fleet.keys.read",
            "Read keys and their history",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.keys.write",
            "Register and update keys",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.keys.sign_out",
            "Sign keys out",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.keys.hand_over",
            "Hand over a key you hold",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.keys.take_back",
            "Take keys back",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.keys.report_lost",
            "Record lost and found keys",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.keys.retire",
            "Retire keys",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.key_places.read",
            "See what keys open",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.vehicles.read",
            "Read vehicles and their checks",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.vehicles.write",
            "Register vehicles and update dates",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.vehicles.check",
            "Record a vehicle check",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.vehicles.block",
            "Block a vehicle",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.vehicles.release",
            "Release a vehicle",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.vehicles.retire",
            "Retire vehicles",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.defects.read",
            "Read defects",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.defects.report",
            "Report defects",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.defects.repair",
            "Record repairs",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.defects.order",
            "Request a work order",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.team.manage",
            "Manage key and vehicle roles",
            binding="organisation",
            entitlement="fleet",
        ),
    ),
)
