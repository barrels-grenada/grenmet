"""The hazard profile lifecycle as a table (moved from ``cap/transitions.py``, #3002).

A profile version (``CapHazardProfile.state``) is created DRAFT and is never
edited or returned to draft; a change is a new version. ``profiles.approve``
writes through ``approve_profile``. Permissions, the independent-reviewer rule
and the completeness check are enforced by ``profiles.approve``. No DB access.
"""

from typing import Literal, NamedTuple

from src.hazard_library.models import CapHazardProfile, CapProfileState
from src.hazard_profiles.exceptions import ProfileStateError

CapProfileAction = Literal["approve"]


class ProfileTransition(NamedTuple):
    allowed_from: frozenset[CapProfileState]
    target: CapProfileState


PROFILE_TRANSITIONS: dict[CapProfileAction, ProfileTransition] = {
    "approve": ProfileTransition(
        frozenset({CapProfileState.DRAFT}), CapProfileState.APPROVED
    ),
}

# Profile versions an alert draft may be started from, and that the impact
# matrix suggestion reads.
PROFILE_USABLE_STATES: frozenset[CapProfileState] = frozenset(
    {CapProfileState.APPROVED}
)

#: What a reviewer is told when the version is not a draft.
PROFILE_NOT_DRAFT = "Only draft profiles can be approved."


def profile_is_usable(state: str) -> bool:
    """Compares stored values, so a plain string from the database is safe to pass."""
    return state in {member.value for member in PROFILE_USABLE_STATES}


def can_move_profile(state: str, action: CapProfileAction) -> bool:
    """False for a move the table refuses and for a stored value it does not know."""
    try:
        return CapProfileState(state) in PROFILE_TRANSITIONS[action].allowed_from
    except ValueError:
        return False


def require_profile_move(state: str, action: CapProfileAction) -> None:
    """Raise the 409 the caller raised before the table existed."""
    if not can_move_profile(state, action):
        raise ProfileStateError(PROFILE_NOT_DRAFT)


def approve_profile(profile: CapHazardProfile) -> None:
    """Set ``profile.state`` to APPROVED after checking the table."""
    require_profile_move(profile.state, "approve")
    profile.state = PROFILE_TRANSITIONS["approve"].target.value
