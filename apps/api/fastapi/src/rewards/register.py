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
        # One read key per organisation view (#4346). Owners and admins hold them through
        # the role rule; members through the default bundle ``rewards-member``.
        PermissionDef(
            "rewards.venues.read",
            "List the organisation's check-in venues",
            binding="organisation",
            entitlement="rewards",
        ),
        PermissionDef(
            "rewards.trails.read",
            "List the organisation's trails and their stops",
            binding="organisation",
            entitlement="rewards",
        ),
        PermissionDef(
            "rewards.achievements.read",
            "List the organisation's achievement definitions",
            binding="organisation",
            entitlement="rewards",
        ),
        PermissionDef(
            "rewards.leaderboard.read",
            "Read the organisation's leaderboard",
            binding="organisation",
            entitlement="rewards",
        ),
        PermissionDef(
            "rewards.challenges.read",
            "List the organisation's community challenges",
            binding="organisation",
            entitlement="rewards",
        ),
        PermissionDef(
            "rewards.entries.read",
            "List the organisation's rewards ledger entries",
            binding="organisation",
            entitlement="rewards",
        ),
        PermissionDef(
            "rewards.redemptions.read",
            "List the organisation's rewards redemptions",
            binding="organisation",
            entitlement="rewards",
        ),
        # One write key per area (#4346). Held by owners and admins only (the role rule),
        # exactly who the old admin check admitted; no default bundle carries them.
        PermissionDef(
            "rewards.venues.manage",
            "Organisation admin: create check-in venues and read their check-in codes",
            binding="organisation",
            entitlement="rewards",
        ),
        PermissionDef(
            "rewards.trails.manage",
            "Organisation admin: create and change the organisation's trails and stops",
            binding="organisation",
            entitlement="rewards",
        ),
        PermissionDef(
            "rewards.achievements.manage",
            "Organisation admin: create achievement definitions",
            binding="organisation",
            entitlement="rewards",
        ),
        PermissionDef(
            "rewards.challenges.manage",
            "Organisation admin: create, pause and resume community challenges",
            binding="organisation",
            entitlement="rewards",
        ),
        PermissionDef(
            "rewards.programs.manage",
            "Organisation admin: create, change, pause and resume stamp card programmes",
            binding="organisation",
            entitlement="rewards",
        ),
    ),
)
