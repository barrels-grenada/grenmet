"""Rights of the signed-in person, and names beside account ids."""

import uuid
from collections.abc import Collection, Iterable

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import shown_names
from src.auth.models import User
from src.exceptions import AuthorizationError
from src.organisations import grants
from src.organisations.dependencies import OrgContext

from . import schemas as s


async def rights(session: AsyncSession, org: OrgContext) -> frozenset[str]:
    keys = await grants.effective_keys(session, membership=org.membership)
    return frozenset(key for key in keys if key.startswith("guarding."))


async def hold(session: AsyncSession, org: OrgContext, *others: uuid.UUID) -> None:
    """First step of a write that locks a record. A deletion takes the account before the
    records, so this does too; an account that is deleted meanwhile writes nothing."""
    await grants.hold_accounts(session, org.user.id, *others)
    await grants.refuse_deleted_account(session, org.user.id)
    if not await active(session, [org.user.id]):
        raise AuthorizationError("An active account is required")


async def active(session: AsyncSession, ids: Collection[uuid.UUID]) -> set[uuid.UUID]:
    """Those whose account is not switched off. A membership can outlast that."""
    return set(
        await session.scalars(
            select(User.id).where(User.id.in_(ids), User.is_active.is_(True))
        )
    )


class Names:
    """The names of the people in one answer, read with one query."""

    def __init__(self, names: dict[uuid.UUID, str | None]) -> None:
        self._names = names

    def of(self, user_id: uuid.UUID) -> s.GuardPerson:
        return s.GuardPerson(user_id=user_id, name=self._names.get(user_id))

    def maybe(self, user_id: uuid.UUID | None) -> s.GuardPerson | None:
        return None if user_id is None else self.of(user_id)


async def names(session: AsyncSession, ids: Iterable[uuid.UUID | None]) -> Names:
    wanted = {user_id for user_id in ids if user_id is not None}
    return Names(await shown_names.names_of(session, wanted))


async def sorted_by_name(
    session: AsyncSession, ids: Collection[uuid.UUID]
) -> list[s.GuardPerson]:
    named = await names(session, ids)
    return sorted(
        (named.of(user_id) for user_id in ids),
        key=lambda p: (p.name is None, (p.name or "").casefold(), str(p.user_id)),
    )
