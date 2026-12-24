"""What the stores module adds to the app (ADR-0031 manifest).

Import paths only: ``src.database`` reads this file (see
``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount, PermissionDef

DOMAIN = Domain(
    name="stores",
    registrations=("src.stores.audit", "src.stores.notifications"),
    account_deletion=("src.stores.account_deletion:on_account_deleted",),
    schemas=("stores",),
    model_modules=("src.stores.models",),
    mounts=(Mount("stores.stores", "src.stores.router:router"),),
    permissions=(
        # Stores — internal supplies requisition
        PermissionDef(
            "stores.view",
            "View the stores catalogue, stock levels and own or department requisitions",
        ),
        PermissionDef("stores.request", "Raise stores requisitions for own department"),
        PermissionDef(
            "stores.approve",
            "Approve or reject submitted requisitions of departments in scope (never own)",
        ),
        PermissionDef(
            "stores.manage",
            "Keep the catalogue, store locations and stock; deliver approved requisitions",
        ),
    ),
)
