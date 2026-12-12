"""What the rewards module adds to the app (ADR-0031 manifest).

Routers and permission keys so far (#2873): its models and registrations
are still wired in ``src/database.py``.
Import paths only: ``src.database`` reads this file (see
``src/domain_manifest.py``).
"""

from src.domain_manifest import Domain, Mount, PermissionDef

DOMAIN = Domain(
    name="rewards",
    mounts=(
        Mount("rewards.rewards", "src.rewards.router:router"),
        Mount("rewards.programs", "src.rewards.router:programs_router"),
    ),
    permissions=(
        # Platform — Barrels rewards
        PermissionDef(
            "rewards.manage",
            "Manage Barrels rewards: view all programmes, audited stamp adjustments, review flags",
        ),
        # Organisation API-key scopes (ADR-0029): the key is the scope.
        PermissionDef(
            "rewards.read",
            "API key: read Barrels Rewards data",
            binding="organisation",
            entitlement="rewards",
        ),
        PermissionDef(
            "rewards.write",
            "API key: change Barrels Rewards data",
            binding="organisation",
            entitlement="rewards",
        ),
    ),
)
