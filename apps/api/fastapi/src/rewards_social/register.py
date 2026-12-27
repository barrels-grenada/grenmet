"""What the rewards_social module adds to the app (ADR-0031 manifest).

Opt-in leaderboards, community challenges and stamp gifting (PF10, ADR-0030),
each behind its own feature flag. Import paths only: ``src.database`` reads this
file (see ``src/domain_manifest.py``). The tables stay in the ``rewards`` schema
and the permission keys stay declared in ``src/rewards/register.py``.
"""

from src.domain_manifest import Domain, Mount

DOMAIN = Domain(
    name="rewards_social",
    personal_data="src.rewards_social.personal_data:about",
    mounts=(Mount("rewards_social.social", "src.rewards_social.router:router"),),
    schemas=("rewards",),
    model_modules=("src.rewards_social.models",),
    # Account deletion step (src/auth/account_deletion.py): the leaderboard alias is public, so the opt-in rows go.
    account_deletion=("src.rewards_social.account_deletion:on_account_deleted",),
)
