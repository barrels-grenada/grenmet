"""What the hazard_profiles module adds to the app (ADR-0031 manifest).

Import paths only: ``src.database`` reads this file (see ``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount

DOMAIN = Domain(
    name="hazard_profiles",
    mounts=(Mount("hazard_profiles.profiles", "src.hazard_profiles.router:router"),),
)
