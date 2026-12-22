"""The name and page address other people see for a member.

A profile saves both when it is created, from the account. The account's name follows
the shared rule (``src/auth/shown_names.py``), so a sign-up with no name gets
``NO_NAME`` and a neutral address made from the user id. Profiles created before the
rule can hold the start of an email address. Nothing stored is changed: what was copied
from the account is checked again each time it is read, and the address saved first
keeps working (``people._profile_by_handle`` accepts both).

A name copied from the account also follows the account, so a member who adds a name
there is shown by it. A name or address that was not copied is shown as saved.
"""

import re
from collections.abc import Collection
from dataclasses import dataclass
from uuid import UUID

from sqlalchemy import ColumnElement, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import shown_names
from src.auth.models import User

from . import schemas
from .models import MemberProfile

#: Shown to other members when a person has no name to show.
NO_NAME = "Member"
NAME_LENGTH = 80

_SEPARATORS = re.compile(r"[^a-z0-9]+")
_TAKEN_SUFFIX = re.compile(r"-[0-9a-f]{4}$")
_ID_DIGITS = 12
_NEUTRAL_HANDLE = re.compile(rf"member-([0-9a-f]{{{_ID_DIGITS}}})")


def handle_base(text: str) -> str:
    """The page address made from a name, before a suffix keeps it unique."""
    base = _SEPARATORS.sub("-", text.lower()).strip("-")[:20] or "member"
    return base if len(base) > 1 else f"{base}-member"


def neutral_handle(user_id: UUID) -> str:
    """A page address that says nothing about the member. It is found again from the
    start of the user id, so it is not saved for older profiles."""
    return f"member-{user_id.hex[:_ID_DIGITS]}"


def is_neutral_handle(handle: str) -> bool:
    return _NEUTRAL_HANDLE.fullmatch(handle) is not None


def has_neutral_handle(handle: str) -> ColumnElement[bool] | None:
    """The condition that finds the profile a neutral address belongs to."""
    match = _NEUTRAL_HANDLE.fullmatch(handle)
    if match is None:
        return None
    start, rest = match.group(1), 32 - _ID_DIGITS
    return MemberProfile.user_id.between(
        UUID(start + "0" * rest), UUID(start + "f" * rest)
    )


@dataclass(frozen=True)
class ShownMember:
    handle: str
    #: None when there is no name to show; organiser screens have their own wording.
    name: str | None

    @property
    def chip(self) -> schemas.PersonChip:
        return schemas.PersonChip(handle=self.handle, display_name=self.name or NO_NAME)


def _made_from(handle: str, text: str) -> bool:
    base = handle_base(text)
    return handle == base or _TAKEN_SUFFIX.sub("", handle) == base


def _plain(text: str) -> str:
    return " ".join(text.split()).lower()


def _first_shown(first: str, name: str | None) -> bool:
    return bool(first and name and name.startswith(first))


def new_names(user: User) -> tuple[str | None, str]:
    """For a new profile: the name its page address is made from (None for a neutral
    address) and the name to save."""
    name = shown_names.name_of(user)
    first = (user.first_name or "").strip()
    seed = first if _first_shown(first, name) else name
    return seed, (name or NO_NAME)[:NAME_LENGTH]


def shown_member(
    user_id: UUID,
    handle: str,
    saved: str,
    *,
    first: str | None,
    last: str | None,
    email: str,
) -> ShownMember:
    """What to show for one profile, given its account's name and email address."""
    name = shown_names.shown_name(first, last, email)
    first, start_of_email = (first or "").strip(), email.split("@", 1)[0]
    copied = {
        _plain(text[:NAME_LENGTH])
        for text in (NO_NAME, first, f"{first} {last or ''}".strip(), start_of_email)
    }
    own_name = _first_shown(first, name) and _made_from(handle, first)
    if not own_name and any(
        _made_from(handle, text) for text in (first, start_of_email) if text
    ):
        handle = neutral_handle(user_id)
    return ShownMember(handle, name if _plain(saved) in copied else saved)


async def shown_members(
    db: AsyncSession, user_ids: Collection[UUID]
) -> dict[UUID, ShownMember]:
    """What to show for each of these people. Someone with no profile is left out; a
    profile whose account is gone has only its saved name to go by."""
    if not user_ids:
        return {}
    rows = await db.execute(
        select(
            MemberProfile.user_id,
            MemberProfile.handle,
            MemberProfile.display_name,
            User.first_name,
            User.last_name,
            User.email,
        )
        .outerjoin(User, User.id == MemberProfile.user_id)
        .where(MemberProfile.user_id.in_(set(user_ids)))
    )
    return {
        row.user_id: ShownMember(row.handle, shown_names.stored_name(row.display_name))
        if row.email is None
        else shown_member(
            row.user_id,
            row.handle,
            row.display_name,
            first=row.first_name,
            last=row.last_name,
            email=row.email,
        )
        for row in rows
    }


async def names(db: AsyncSession, user_ids: Collection[UUID]) -> dict[UUID, str | None]:
    """The names alone, for organiser screens and history."""
    shown = await shown_members(db, user_ids)
    return {user_id: member.name for user_id, member in shown.items()}
