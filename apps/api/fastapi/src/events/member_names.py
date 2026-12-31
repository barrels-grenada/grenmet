"""The name and page address other people see for a member.

A profile saves both when it is created, from the account's name under the shared rule
(``src/auth/shown_names.py``). An account with no name to show gives ``NO_NAME`` and a
random address. Older profiles were saved before the rule, so both are checked each
time they are read: a name the rule leaves out is not shown, and an address made from
one is replaced by a neutral one. Nothing stored is changed, and the saved address
keeps working (``people._profile_by_handle`` accepts both).

What a member chooses is shown as chosen; ``people.update_profile`` refuses a name or
address that would not be. The check follows the account as it is now, so a chosen
address is replaced by the neutral one when the email address later starts the same
way, unless it is the member's own name. A name added to the account later is not
published here.
"""

import base64
import re
import secrets
import unicodedata
from collections.abc import Collection
from dataclasses import dataclass
from uuid import UUID

from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from sqlalchemy import ColumnElement, Select, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from src.auth import shown_names
from src.auth.closure_models import AccountClosure
from src.auth.config import auth_settings
from src.auth.models import User
from src.utils import signed_token

from . import schemas
from .models import MemberProfile

#: Shown to other members when a person has no name to show.
NO_NAME = "Member"
NAME_LENGTH = 80
_MADE_LENGTH = 20

_SEPARATORS = re.compile(r"[^a-z0-9]+")
_TAKEN_SUFFIX = re.compile(r"-[0-9a-f]{4}$")
_NEUTRAL_HANDLE = re.compile(r"m-([a-z2-7]{26})")
_KEY_BYTES, _BLOCK_BYTES = 32, 16


def _in_address_form(text: str) -> str:
    return _SEPARATORS.sub("-", text.lower()).strip("-")


def handle_base(text: str) -> str:
    """The page address made from a name, before a suffix keeps it unique."""
    base = _in_address_form(text)[:_MADE_LENGTH] or "member"
    return base if len(base) > 1 else f"{base}-member"


def random_handle() -> str:
    """The page address saved for a new profile with no name."""
    return f"member-{secrets.token_hex(4)}"


def _cipher() -> Cipher[modes.CBC]:
    """Turns a user id into another 16 bytes and back. It is always exactly one block,
    so the fixed starting block repeats nothing."""
    key = signed_token.derive_key(
        auth_settings.SECRET_KEY.get_secret_value(),
        info=b"events-member-address-v1",
        length=_KEY_BYTES + _BLOCK_BYTES,
    )
    return Cipher(algorithms.AES(key[:_KEY_BYTES]), modes.CBC(key[_KEY_BYTES:]))


def neutral_handle(user_id: UUID) -> str:
    """The page address shown for an older profile whose saved one is not. It is
    worked out each time, never saved, and does not give the user id away. A new
    ``SECRET_KEY`` changes it; the saved address still works then."""
    encryptor = _cipher().encryptor()
    block = encryptor.update(user_id.bytes) + encryptor.finalize()
    return "m-" + base64.b32encode(block).decode().rstrip("=").lower()


def neutral_handle_owner(handle: str) -> UUID | None:
    """The user id a neutral address was made from. Any text of that shape gives an
    id, so the caller checks that the address is the one shown for that member."""
    match = _NEUTRAL_HANDLE.fullmatch(handle)
    if match is None:
        return None
    decryptor = _cipher().decryptor()
    block = base64.b32decode(match.group(1).upper() + "======")
    return UUID(bytes=decryptor.update(block) + decryptor.finalize())


def is_reserved_handle(handle: str) -> bool:
    """Whether only this module gives out addresses of this form."""
    return handle.startswith("member-") or _NEUTRAL_HANDLE.fullmatch(handle) is not None


@dataclass(frozen=True)
class ShownMember:
    handle: str
    #: None when there is no name to show; organiser screens have their own wording.
    name: str | None

    @property
    def chip(self) -> schemas.PersonChip:
        return schemas.PersonChip(handle=self.handle, display_name=self.name or NO_NAME)


def _letters(text: str) -> str:
    """Only the letters and digits, so a hyphen, dot or accent makes no other text."""
    return _SEPARATORS.sub("", unicodedata.normalize("NFKD", text.lower()))


def _spells(handle: str, text: str) -> bool:
    """Whether an address says this text: all of it, or what an address made here keeps
    of it. A part says it only when the text is longer than such an address, and then at
    least as much as one holds, with an accented letter as its plain letter or left out."""
    typed, whole = _letters(handle), _letters(text)
    if not whole:
        return False
    if typed in (whole, _letters(handle_base(text))):
        return True
    form = _in_address_form(text)
    return (
        len(form) > _MADE_LENGTH
        and len(typed) >= len(_letters(form[:_MADE_LENGTH]))
        and (whole.startswith(typed) or _letters(form).startswith(typed))
    )


def _made_from(handle: str, text: str) -> bool:
    whole = _in_address_form(handle)
    return _spells(whole, text) or _spells(_TAKEN_SUFFIX.sub("", whole), text)


def _made_from_own_name(handle: str, name: str, email_starts: list[str]) -> bool:
    """Whether an address was made from the account's own name, which is fine when the
    email address starts with that name too."""
    return _spells(handle, name) or (
        _made_from(handle, name)
        and not any(_spells(handle, start) for start in email_starts)
    )


def _with_and_without_tag(text: str) -> list[str]:
    """Mail for "asha+events@" also reaches "asha@", so both are left out."""
    return [text, text.split("+", 1)[0]]


def _plain(text: str) -> str:
    return " ".join(text.split()).lower()


def _first_name(first: str | None, last: str | None, email: str) -> str:
    """The account's first name, or "" when the shared rule leaves it out."""
    first = (first or "").strip()
    whole = f"{first} {(last or '').strip()}".strip()
    return first if shown_names.shown_name(first, last, email) == whole else ""


def new_names(user: User) -> tuple[str | None, str]:
    """For a new profile: the name its page address is made from (None for a random
    address) and the name to save."""
    name = shown_names.stored_name(shown_names.name_of(user) or "")
    first = _first_name(user.first_name, user.last_name, user.email)
    if name is None:
        return None, NO_NAME
    # A last name left on its own may also be what the email address starts with, so
    # only what would be shown is saved.
    seed = first or name
    shown = shown_member(
        user.id,
        handle_base(seed),
        name,
        first=user.first_name,
        last=user.last_name,
        email=user.email,
    )
    return (
        seed if shown.handle == handle_base(seed) else None,
        (shown.name or NO_NAME)[:NAME_LENGTH],
    )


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
    own_first = _first_name(first, last, email)
    own_names = [own_first, f"{own_first} {last or ''}"] if own_first else []
    email_starts = _with_and_without_tag(email.split("@", 1)[0])
    name = shown_names.stored_name(saved)
    not_names = list(email_starts)
    if not own_first:
        not_names += _with_and_without_tag(first or "")
    if name is None:
        not_names += [saved, *_with_and_without_tag(saved.split(" ", 1)[0])]
    # A profile saved with no name keeps its neutral address, whatever the account's
    # name is now.
    readable = name is not None and any(
        _made_from_own_name(handle, own, email_starts) for own in own_names
    )
    if not readable and any(_made_from(handle, text) for text in not_names):
        handle = neutral_handle(user_id)
    if name != own_first and _plain(name or "") in {
        _plain(text) for text in (NO_NAME, *email_starts)
    }:
        name = None
    return ShownMember(handle, name)


def _closed() -> Select[tuple[UUID]]:
    """The accounts that their owner closed and can still restore (#5140)."""
    return select(AccountClosure.user_id).where(AccountClosure.ended_at.is_(None))


def is_shown(user_id: InstrumentedAttribute[UUID]) -> ColumnElement[bool]:
    """SQL condition: other members may see this person. A closed account can come back,
    so its rows stay; it is left out where people are listed."""
    return user_id.not_in(_closed())


async def hidden_among(db: AsyncSession, user_ids: Collection[UUID]) -> set[UUID]:
    """The people among these whose account is closed."""
    if not user_ids:
        return set()
    rows = await db.scalars(_closed().where(AccountClosure.user_id.in_(set(user_ids))))
    return set(rows.all())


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
        row.user_id: shown_member(
            row.user_id,
            row.handle,
            row.display_name,
            first=row.first_name,
            last=row.last_name,
            email=row.email or "",
        )
        for row in rows
    }


async def names(db: AsyncSession, user_ids: Collection[UUID]) -> dict[UUID, str | None]:
    """The names alone, for organiser screens and history."""
    shown = await shown_members(db, user_ids)
    return {user_id: member.name for user_id, member in shown.items()}
