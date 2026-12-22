"""One rule for showing a person's name beside something they wrote.

A byline, log entry, note or report shows a first and last name, never an email
address or any part of one. A sign-up with no name stores the start of its email
address as the first name, in lower case, and keeps it when the address changes or a
last name is added. So a first name with no capital letter is left out, and so is any
name holding an "@".

Each caller decides what to show when no name is left: nothing, or its office. Account
lists, HR records, requests and the audit log do not use this rule, because they have
to say which account it is.
"""

from collections.abc import Collection
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import placeholders
from src.auth.models import User

FORMER_STAFF = "Former staff member"


def starts_email(first: str, email: str) -> bool:
    """Whether a first name is the start of the email address, as
    ``app_service._create_member`` stores it for a sign-up with no name."""
    return first.lower() == email.split("@", 1)[0][:100].lower()


def shown_name(first: str | None, last: str | None, email: str) -> str | None:
    """The name to show for an account, or None when it has none to show.

    An anonymised account (placeholder email) reads as former staff.
    """
    if placeholders.is_placeholder_email(email):
        return FORMER_STAFF
    first, last = (first or "").strip(), (last or "").strip()
    if first == first.lower() or (not last and starts_email(first, email)):
        first = ""
    name = f"{first} {last}".strip()
    return None if "@" in name else name or None


def name_of(user: User) -> str | None:
    return shown_name(user.first_name, user.last_name, user.email)


async def names_of(
    session: AsyncSession, user_ids: Collection[UUID]
) -> dict[UUID, str | None]:
    """Names for user ids, reading only the columns the rule needs. An id with no
    account is left out."""
    if not user_ids:
        return {}
    rows = await session.execute(
        select(User.id, User.first_name, User.last_name, User.email).where(
            User.id.in_(user_ids)
        )
    )
    return {r.id: shown_name(r.first_name, r.last_name, r.email) for r in rows}


def stored_name(name: str) -> str | None:
    """A name that was saved as text beside older work, or None when it may be part of
    an email address. There is no account to compare it with, so a name that starts
    with a lower-case word is left out whole."""
    clean = name.strip()
    first = clean.split(" ", 1)[0]
    return None if "@" in clean or first == first.lower() else clean
