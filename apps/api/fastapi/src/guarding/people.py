"""Rights of the signed-in person, and names beside account ids."""

import uuid
from collections.abc import Iterable

from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import shown_names
from src.organisations import grants
from src.organisations.dependencies import OrgContext

from . import schemas as s


async def rights(session: AsyncSession, org: OrgContext) -> frozenset[str]:
    keys = await grants.effective_keys(session, membership=org.membership)
    return frozenset(key for key in keys if key.startswith("guarding."))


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


async def guards(session: AsyncSession, organisation_id: str) -> list[s.GuardPerson]:
    """Active members who may stand at a post, by name."""
    held = await grants.holders(
        session,
        organisation_id=organisation_id,
        permission_keys=("guarding.duties.write",),
    )
    named = await names(session, held)
    return sorted(
        (named.of(user_id) for user_id in held),
        key=lambda p: (p.name is None, (p.name or "").casefold(), str(p.user_id)),
    )
