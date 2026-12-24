"""What the rewards_gamification module adds to the app (ADR-0031 manifest).

Venues, trails, QR check-ins and achievements (PF9, ADR-0030). Import paths
only: ``src.database`` reads this file (see ``src/domain_manifest.py``). The
tables stay in the ``rewards`` schema and the permission keys stay declared in
``src/rewards/register.py``.
"""

from src.domain_manifest import Domain, Mount

DOMAIN = Domain(
    name="rewards_gamification",
    personal_data="src.rewards_gamification.personal_data:about",
    mounts=(
        Mount(
            "rewards_gamification.gamification",
            "src.rewards_gamification.router:router",
        ),
    ),
    schemas=("rewards",),
    model_modules=("src.rewards_gamification.models",),
    # Its reward source (rewards imports no gamification code).
    registrations=("src.rewards_gamification.rewards_source",),
)
