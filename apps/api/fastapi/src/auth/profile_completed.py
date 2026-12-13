"""The ``auth.profile_completed`` event (#3796, #3427; ADR-0078, ADR-0079 decision 6).

Published through the outbox, in the transaction of the profile edit that filled the
last open step of the account app's first-sign-in flow: a name the person gave, a
contact phone, a postal address and a date of birth (a removed date still counts, as
in the flow). The photo and the preferred name are not steps of this check: the photo
has its own route and the preferred name is optional.

The payload holds the account id and nothing else: no name, phone, address, date or
which fields were filled. The occurrence key is the account id, so the event is
published once per account while the outbox keeps the row (dedupe key); consumers
must be idempotent. It means the profile actually became complete: a skip alone never
does, but a completion in a request that also skips, or after an earlier skip, does
publish. Nothing consumes the event yet; a module that does declares ``consumes`` in
its own manifest.
"""

from sqlalchemy.ext.asyncio import AsyncSession

from src import integration_events
from src.auth.models import User
from src.models import BaseModel

PUBLISHER = "auth"
PROFILE_COMPLETED = "auth.profile_completed"


class ProfileCompleted(BaseModel):
    user_id: str


def is_complete(user: User, *, name_given: bool) -> bool:
    """True when every step this event counts is filled (values are not read out)."""
    return bool(
        name_given
        and user.contact_phone
        and user.address_line_1
        and (user.date_of_birth is not None or user.date_of_birth_ever_set)
    )


async def publish(session: AsyncSession, user: User) -> None:
    """Queue the event in the caller's transaction (no commit)."""
    await integration_events.publish(
        session,
        publisher=PUBLISHER,
        event=PROFILE_COMPLETED,
        data=ProfileCompleted(user_id=str(user.id)),
        key=str(user.id),
    )
