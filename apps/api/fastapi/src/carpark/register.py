"""What the carpark module adds to the app (ADR-0031 manifest).

Import paths only: ``src.database`` reads this file (see ``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount, PermissionDef, WorkerJob


def _key(key: str, what: str) -> PermissionDef:
    return PermissionDef(
        key, f"Barrels Parking: {what}", binding="organisation", entitlement="carpark"
    )


DOMAIN = Domain(
    name="carpark",
    mounts=(
        Mount("carpark.me", "src.carpark.router:me_router"),
        Mount("carpark.org", "src.carpark.router:org_router"),
        Mount("carpark.public", "src.carpark.router:public_router"),
        Mount("carpark.admin", "src.carpark.admin_router:router"),
    ),
    schemas=("carpark",),
    model_modules=("src.carpark.models",),
    registrations=("src.carpark.audit",),
    jobs=(
        WorkerJob(
            "src.carpark.jobs:forget_car_park_recorders",
            cron={"hour": {4}, "minute": {35}},
        ),
    ),
    permissions=(
        # Sign-in to apps/pwa/carpark; held through carpark-member.
        PermissionDef("app.carpark.access", "Sign in to the Barrels Parking app"),
        _key("carpark.car_parks.read", "see the car parks and how full they are"),
        _key("carpark.car_parks.create", "add a car park"),
        _key("carpark.car_parks.update", "change a car park or show it to the public"),
        _key("carpark.fullness.record", "record how full a car park is"),
        _key("carpark.team.manage", "give members parking roles you hold yourself"),
    ),
)
