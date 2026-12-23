"""What the billing module adds to the app (ADR-0031 manifest).

Import paths only: ``src.database`` reads this file (see
``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount, PermissionDef

DOMAIN = Domain(
    name="billing",
    registrations=("src.billing.audit",),
    mounts=(
        Mount("billing.billing", "src.billing.router:router"),
        Mount("billing.invoices", "src.billing.invoice_router:router"),
    ),
    permissions=(
        # Platform — Barrels invoicing (customers, invoices, payments, receivables)
        PermissionDef(
            "billing.manage",
            "Manage Barrels invoicing: customers, invoices, manual payments and receivables",
        ),
        PermissionDef(
            "billing.subscriptions.manage",
            "Start Barrels app subscription checkouts and see subscription status for an organisation (ADR-0065)",
        ),
    ),
)
