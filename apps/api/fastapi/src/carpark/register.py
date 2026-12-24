"""What the carpark module adds to the app (ADR-0031 manifest).

Import paths only: ``src.database`` reads this file (see ``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount, PermissionDef

DOMAIN = Domain(
    name="carpark",
    mounts=(
        Mount("carpark.me", "src.carpark.router:me_router"),
        Mount("carpark.org", "src.carpark.router:org_router"),
    ),
    schemas=("carpark",),
    # The first table comes with models.py: model_modules=("src.carpark.models",).
    permissions=(
        # Sign-in to apps/pwa/carpark; held through carpark-member.
        PermissionDef("app.carpark.access", "Sign in to the Barrels Parking app"),
        PermissionDef(
            "carpark.records.read",
            "Barrels Parking: read the organisation's records",
            binding="organisation",
            entitlement="carpark",
        ),
    ),
)
