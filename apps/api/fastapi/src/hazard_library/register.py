"""What the hazard_library module adds to the app (ADR-0031 manifest).

Import paths only: ``src.database`` reads this file (see ``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount

DOMAIN = Domain(
    name="hazard_library",
    mounts=(Mount("hazard_library.profiles", "src.hazard_library.router:router"),),
)
