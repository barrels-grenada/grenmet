"""What the hazard_library module adds to the app (ADR-0031 manifest).

Import paths only: ``src.database`` reads this file (see ``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount, PermissionDef

DOMAIN = Domain(
    name="hazard_library",
    mounts=(Mount("hazard_library.profiles", "src.hazard_library.router:router"),),
    # The keys keep their ``cap.`` names: they are in role grants and the
    # permission catalogue (#3002).
    permissions=(
        PermissionDef(
            "cap.library.manage",
            "Edit the hazard library and impact-based matrix (impacts, responses, thresholds); approval is cap.library.approve",
            risk="elevated",
        ),
        PermissionDef(
            "cap.library.approve",
            "Approve a hazard library version written by someone else",
            risk="elevated",
        ),
    ),
)
