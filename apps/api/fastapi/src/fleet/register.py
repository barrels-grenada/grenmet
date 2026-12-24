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
            "Can see keys and who has them",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.keys.write",
            "Can add and change keys",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.keys.sign_out",
            "Can sign out keys",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.keys.hand_over",
            "Can pass on a key they hold",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.keys.take_back",
            "Can take keys back",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.keys.report_lost",
            "Can record lost and found keys",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.keys.retire",
            "Can retire keys",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.key_places.read",
            "Can see what keys open",
            grant_only=True,
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.vehicles.read",
            "Can see vehicles and their checks",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.vehicles.write",
            "Can add and change vehicles",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.vehicles.check",
            "Can record a vehicle check",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.vehicles.block",
            "Can block a vehicle",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.vehicles.release",
            "Can release a vehicle",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.vehicles.retire",
            "Can retire vehicles",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.defects.read",
            "Can see vehicle faults",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.defects.report",
            "Can record a vehicle fault",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.defects.repair",
            "Can record a repair",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.defects.order",
            "Can ask for a work order",
            binding="organisation",
            entitlement="fleet",
        ),
        PermissionDef(
            "fleet.team.manage",
            "Can give the roles of this app",
            binding="organisation",
            entitlement="fleet",
        ),
    ),
)
