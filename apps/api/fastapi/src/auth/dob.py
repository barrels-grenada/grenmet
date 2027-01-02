"""Optional date of birth and the kid-safe defaults (ADR-0085 section 5, #3425).

Rules, all enforced here and nowhere else:

* Never asked at sign-up; set only through the profile routes.
* No date, or under 13 today in Grenada time, means the kid-safe defaults.
* ``date_of_birth_ever_set`` records that a date was once set. It holds no date and
  the person cannot clear it.
* Once set, the person may only move the date later (younger), or remove it. An
  earlier date, or a re-add after removal, is refused for the person; holders of
  ``user.date_of_birth.override`` can do both.
* Every change and every staff view is audited without the date.

Parent link, parent approval and "Points off" are not built (ADR-0085 open point 2).
"""

from __future__ import annotations

import uuid
from datetime import UTC, date, datetime

from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit
from src.auth.models import User
from src.exceptions import AuthorizationError
from src.utils.timezones import GRENADA

ADULT_AGE = 13

REFUSE_EARLIER = (
    "A date of birth can only be moved later once it has been set. "
    "Contact Barrels support to correct it."
)
REFUSE_READD = (
    "A date of birth cannot be added again after it was removed. "
    "Contact Barrels support to add it."
)


#: The stable ``code`` of the later-only refusal, so a client can tell it from a
#: step-up or two-step 403 without reading the sentence.
LATER_ONLY_CODE = "date_of_birth_later_only"


class LaterOnlyError(AuthorizationError):
    """403 for an earlier date or a re-add; carries ``code="date_of_birth_later_only"``."""

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.extra = {"code": LATER_ONLY_CODE}


def today_in_grenada(now: datetime | None = None) -> date:
    """Today's date in Grenada (UTC-4); ``now`` is a UTC-aware or naive-UTC time."""
    if now is None:
        return datetime.now(GRENADA).date()
    if now.tzinfo is None:
        now = now.replace(tzinfo=UTC)
    return now.astimezone(GRENADA).date()


def age_on(born: date, today: date) -> int:
    return today.year - born.year - ((today.month, today.day) < (born.month, born.day))


def kid_safe_defaults(user: User, *, today: date | None = None) -> bool:
    """True for an account with no date of birth, or under 13 today (Grenada time).

    The one answer apps read; nobody recomputes age from the date."""
    if user.date_of_birth is None:
        return True
    return age_on(user.date_of_birth, today or today_in_grenada()) < ADULT_AGE


def recorded_under_13(user: User, *, today: date | None = None) -> bool:
    """True only when a date of birth is on record and says under 13.

    Analytics alone reads this: a missing date does not count as under 13 there
    (owner, 2 Jan 2027). Everything else keeps ``kid_safe_defaults``."""
    if user.date_of_birth is None:
        return False
    return age_on(user.date_of_birth, today or today_in_grenada()) < ADULT_AGE


async def _audit(
    session: AsyncSession,
    *,
    actor_id: uuid.UUID,
    target_id: uuid.UUID,
    action: str,
    reason: str | None = None,
) -> None:
    """One audit row; the date itself is never in the payload."""
    audit.set_actor(session, actor_id)
    changes: dict[str, tuple[object, object]] = {"date_of_birth": (None, action)}
    if reason is not None:
        changes["reason"] = (None, reason)
    await audit.record_change(
        session,
        entity_type="account",
        entity_id=str(target_id),
        record_type="date_of_birth",
        record_id=str(target_id),
        action=action,
        changes=changes,
        sensitive=frozenset({"date_of_birth", "reason"}),
    )


async def apply_own(*, session: AsyncSession, user: User, new: date | None) -> None:
    """The person's own change; stages the row and audit, the caller commits."""
    current = user.date_of_birth
    if new is None:
        if current is None:
            return
        user.date_of_birth = None
        await _audit(session, actor_id=user.id, target_id=user.id, action="removed")
        return
    if current is None:
        if user.date_of_birth_ever_set:
            raise LaterOnlyError(REFUSE_READD)
        action = "added"
    elif new < current:
        raise LaterOnlyError(REFUSE_EARLIER)
    elif new == current:
        return
    else:
        action = "moved_later"
    user.date_of_birth = new
    user.date_of_birth_ever_set = True
    await _audit(session, actor_id=user.id, target_id=user.id, action=action)


async def staff_set(
    *, session: AsyncSession, actor: User, target: User, new: date, reason: str
) -> None:
    """Staff set any date, including an earlier one or a re-add; audited, caller commits."""
    if target.date_of_birth is not None:
        action = "staff_set"
    elif target.date_of_birth_ever_set:
        action = "staff_readded"
    else:
        action = "staff_added"
    target.date_of_birth = new
    target.date_of_birth_ever_set = True
    await _audit(
        session, actor_id=actor.id, target_id=target.id, action=action, reason=reason
    )


async def staff_viewed(*, session: AsyncSession, actor: User, target: User) -> None:
    await _audit(session, actor_id=actor.id, target_id=target.id, action="viewed")
