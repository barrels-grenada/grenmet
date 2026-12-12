"""What the commerce domain adds to the app (ADR-0031 manifest).

Import paths only: ``src.database`` reads this file (see ``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount, PermissionDef

DOMAIN = Domain(
    name="commerce",
    mounts=(
        Mount("commerce.org", "src.commerce.router:router"),
        Mount("commerce.me", "src.commerce.me_router:router"),
    ),
    schemas=("commerce",),
    model_modules=("src.commerce.models",),
    permissions=(
        # Barrels Commerce (ADR-0063, slice 0): organisation-bound, held by owners and
        # admins through the implicit bundle; no role bundle grants them yet.
        PermissionDef(
            "commerce.sell",
            "Read the organisation's products and prices and record sales at the till (organisation-bound, ADR-0063)",
            binding="organisation",
            entitlement="commerce",
        ),
        PermissionDef(
            "commerce.catalogue.manage",
            "Create products and set their prices for the organisation (organisation-bound, ADR-0063)",
            binding="organisation",
            entitlement="commerce",
        ),
        PermissionDef(
            "commerce.catalogue.read",
            "Read the organisation's products, prices and units without selling (organisation-bound, ADR-0063)",
            binding="organisation",
            entitlement="commerce",
        ),
        PermissionDef(
            "commerce.vans.manage",
            "Salesbus office: set up van routes and read every run, visit and end-of-day summary of the organisation (organisation-bound, ADR-0063)",
            binding="organisation",
            entitlement="commerce",
        ),
        PermissionDef(
            "commerce.vans.drive",
            "Salesbus driver: start and work the runs assigned to you, record stop visits and read that run's summary (organisation-bound, ADR-0063)",
            binding="organisation",
            entitlement="commerce",
        ),
        PermissionDef(
            "commerce.team.manage",
            "Give organisation members Commerce roles you hold yourself",
            binding="organisation",
            entitlement="commerce",
        ),
        PermissionDef(
            "commerce.settings.manage",
            "Change the organisation's commerce settings, such as VAT registration and rate (organisation-bound, ADR-0063)",
            binding="organisation",
            entitlement="commerce",
        ),
        PermissionDef(
            "commerce.sales.void",
            "Void a sale at the till by recording its reversal (organisation-bound, ADR-0063)",
            binding="organisation",
            entitlement="commerce",
        ),
        PermissionDef("app.shopkeeper.access", "Sign in to Shop Keeper"),
        PermissionDef("app.salesbus.access", "Sign in to Salesbus"),
    ),
)
