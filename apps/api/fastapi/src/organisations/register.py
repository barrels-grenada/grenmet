"""What the organisations module adds to the app (ADR-0031 manifest).

Routers only so far (#2873): any models and registrations are still
wired in ``src/database.py``.
Import paths only: ``src.database`` reads this file (see
``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount

DOMAIN = Domain(
    name="organisations",
    mounts=(
        Mount("organisations.organisations", "src.organisations.router:router"),
        Mount(
            "organisations.push_agents",
            "src.organisations.push_agents_router:router",
        ),
    ),
)
