"""What the organisations module adds to the app (ADR-0031 manifest).

Import paths only: ``src.database`` reads this file (see
``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount

DOMAIN = Domain(
    name="organisations",
    registrations=("src.organisations.audit",),
    personal_data="src.organisations.personal_data:about",
    mounts=(
        Mount("organisations.organisations", "src.organisations.router:router"),
        Mount(
            "organisations.push_agents",
            "src.organisations.push_agents_router:router",
        ),
        Mount(
            "organisations.join_requests",
            "src.organisations.join_requests_router:router",
        ),
    ),
)
