from typing import Annotated

from fastapi import Depends

from src.auth.models import User
from src.auth.policy import require_permission
from src.dependencies import CurrentUser
from src.organisations.api_key_auth import OrgAccess, org_or_key
from src.organisations.dependencies import (
    OrgContext,
    require_org_app,
    require_org_permission,
)
from src.organisations.models import MembershipRole


async def get_rewards_manager(current_user: CurrentUser) -> User:
    """Superusers and holders of ``rewards.manage``."""
    require_permission(current_user=current_user, permission_key="rewards.manage")
    return current_user


RewardsManager = Annotated[User, Depends(get_rewards_manager)]


# The account app (account.barrels.gd) runs the organisation rewards screens
# (ADR-0057, #2272), so its own session is admitted next to an account token. Every
# other app's token stays 401; membership, role and entitlement checks are unchanged.
ACCOUNT_APP = "account"

# Organisation routes require the "rewards" entitlement (org.organisation_app).
# Reads each need their own key (#4346); owners and admins hold them all, members through
# the default bundle ``rewards-member``. Writes each need a ``.manage`` key that only
# owners and admins hold (the role rule), the same people the old admin check admitted.
VenuesReader = Annotated[
    OrgContext,
    Depends(require_org_permission("rewards.venues.read", session_app=ACCOUNT_APP)),
]
TrailsReader = Annotated[
    OrgContext,
    Depends(require_org_permission("rewards.trails.read", session_app=ACCOUNT_APP)),
]
AchievementsReader = Annotated[
    OrgContext,
    Depends(
        require_org_permission("rewards.achievements.read", session_app=ACCOUNT_APP)
    ),
]
LeaderboardReader = Annotated[
    OrgContext,
    Depends(
        require_org_permission("rewards.leaderboard.read", session_app=ACCOUNT_APP)
    ),
]
ChallengesReader = Annotated[
    OrgContext,
    Depends(require_org_permission("rewards.challenges.read", session_app=ACCOUNT_APP)),
]
EntriesReader = Annotated[
    OrgContext,
    Depends(require_org_permission("rewards.entries.read", session_app=ACCOUNT_APP)),
]
RedemptionsReader = Annotated[
    OrgContext,
    Depends(
        require_org_permission("rewards.redemptions.read", session_app=ACCOUNT_APP)
    ),
]
VenuesManager = Annotated[
    OrgContext,
    Depends(require_org_permission("rewards.venues.manage", session_app=ACCOUNT_APP)),
]
TrailsManager = Annotated[
    OrgContext,
    Depends(require_org_permission("rewards.trails.manage", session_app=ACCOUNT_APP)),
]
AchievementsManager = Annotated[
    OrgContext,
    Depends(
        require_org_permission("rewards.achievements.manage", session_app=ACCOUNT_APP)
    ),
]
ChallengesManager = Annotated[
    OrgContext,
    Depends(
        require_org_permission("rewards.challenges.manage", session_app=ACCOUNT_APP)
    ),
]
ProgramsManager = Annotated[
    OrgContext,
    Depends(require_org_permission("rewards.programs.manage", session_app=ACCOUNT_APP)),
]
# Programme reads and redemption confirmation also accept an API key (PF5,
# ADR-0029) with `rewards.read` / `rewards.write`, e.g. a till or kiosk.
RewardsOrgRead = Annotated[
    OrgAccess, Depends(org_or_key("rewards", "rewards.read", session_app=ACCOUNT_APP))
]
RewardsOrgStaff = Annotated[
    OrgAccess, Depends(org_or_key("rewards", "rewards.write", session_app=ACCOUNT_APP))
]
