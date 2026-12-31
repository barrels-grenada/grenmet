"""Product steps of account deletion (#2873).

``auth.service.delete_user`` owns the deletion. Products that keep their own data
about a person add a step through their manifest (``Domain.account_deletion``),
so auth imports no product. A step is
``async (session, deletion) -> AfterAccessEnds | None``:

- its body runs after the account's sessions, devices and access links end and
  before its organisation memberships and grants end (an owner check still sees
  the account);
- the coroutine function it returns, if any, runs after the memberships and
  grants have ended (to release what the account no longer holds, or to clear
  the product's personal fields).

Steps run in ``DOMAINS`` order, inside the deletion's transaction; they flush and
never commit. A step that raises stops the deletion, which rolls back.

An account its owner closed can be restored for a time first (``closures.py``, #5140),
and nothing may be destroyed then. A product that must stop something meanwhile gives
two functions (``Domain.account_closure``): ``pause(session, user_id) -> dict | None``
switches it off and returns what ``resume(session, user_id, paused) -> None`` needs to
switch the same things on again. The account's memberships still exist in both.
"""

import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .models import User
from .utils import ANONYMISED_PASSWORD_MARKER


async def account_exists(session: AsyncSession, user_id: uuid.UUID) -> bool:
    """Whether a current reference can still name the account. For writes, callers
    hold the account lock before this read and before locking their own rows."""
    return (
        await session.scalar(
            select(User.id).where(
                User.id == user_id, User.hashed_password != ANONYMISED_PASSWORD_MARKER
            )
        )
        is not None
    )


@dataclass(frozen=True)
class AccountDeletion:
    """What a product step needs to know about the account being deleted."""

    user_id: uuid.UUID
    now: datetime
    # Organisations whose rosters the deletion locked, in id order: every
    # organisation the account is in or has issued a live grant in.
    organisations: tuple[str, ...]


AfterAccessEnds = Callable[[], Awaitable[None]]
DeletionStep = Callable[
    [AsyncSession, AccountDeletion], Awaitable[AfterAccessEnds | None]
]
