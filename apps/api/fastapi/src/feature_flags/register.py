"""What the feature_flags module adds to the app (ADR-0031 manifest).

Routers and permission keys so far (#2873): its models and registrations
are still wired in ``src/database.py``.
Import paths only: ``src.database`` reads this file (see
``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount, PermissionDef

DOMAIN = Domain(
    name="feature_flags",
    mounts=(Mount("feature_flags.feature_flags", "src.feature_flags.router:router"),),
    permissions=(
        # Platform — feature flags (ADR-0020)
        PermissionDef(
            "feature_flags.manage",
            "Umbrella key kept for existing roles; the routes check read, write and delete",
        ),
        PermissionDef(
            "feature_flags.flags.read",
            "List feature flags, see their audience rules, stale list and change history",
        ),
        PermissionDef(
            "feature_flags.flags.write",
            "Create feature flags and change their audience, switch and metadata",
        ),
        PermissionDef(
            "feature_flags.flags.delete",
            "Delete a feature flag",
        ),
    ),
)
