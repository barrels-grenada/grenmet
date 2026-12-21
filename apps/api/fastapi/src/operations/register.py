"""What the operations module adds to the app (ADR-0031 manifest).

Health, readiness and the release checks that run before a deploy migrates
(#2999). URL prefix and OpenAPI tag stay ``/utils`` and ``utils``.
Import paths only: ``src.database`` reads this file (see
``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount, PermissionDef

DOMAIN = Domain(
    name="operations",
    mounts=(Mount("operations.utils", "src.operations.router:router"),),
    permissions=(
        # Was superuser-only (#3424 slice 4). A superuser holds every global key; granted
        # to nobody by default.
        PermissionDef(
            "operations.test_email.send",
            "Send the platform's fixed test email to any address, five a minute (needs two-step sign-in)",
            risk="elevated",
        ),
    ),
)
