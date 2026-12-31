"""What the subscriptions module adds to the app (ADR-0031 manifest).

Routers and permission keys so far (#2873): its models and registrations
are still wired in ``src/database.py``.
Import paths only: ``src.database`` reads this file (see
``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount, PermissionDef

DOMAIN = Domain(
    name="subscriptions",
    personal_data="src.subscriptions.personal_data:about",
    mounts=(Mount("subscriptions.subscriptions", "src.subscriptions.router:router"),),
    permissions=(
        # Platform — mailing lists
        PermissionDef(
            "subscriptions.read",
            "See who signed up to each mailing list and Notify me list in the admin console (email, status and times; every read is logged)",
        ),
        PermissionDef(
            "newsletter.send_test",
            "Send a test copy of the GMS Weather Brief to one confirmed address",
        ),
    ),
)
