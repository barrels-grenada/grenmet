"""The small types and helpers of "Download your data" (#2921, ADR-0072 section 6).

Every domain that holds values about a person adds ``personal_data.py`` with
``async def about(session, person) -> list[Section]`` and names it in its manifest
(``Domain.personal_data``). ``src/auth/personal_export.py`` asks each one in manifest
order and builds the file.

Rules for a domain's ``about``:

- name the columns it exports (never "all columns"), so a new column is not exported by
  accident (the guard in ``tests/personal_data/map.py`` asks for each one);
- filter by the account id, or by the contact linked to it, in SQL, and read through
  ``read_pages`` so no query is unbounded;
- never put in a secret, a token (not even its hash) or anything about another person:
  the other side of a connection, a gift or a thread has a date and the person's own
  words, never a name, a handle or an id;
- write times with ``utc_text`` and money with ``money``, and give the name of a thing
  (event, business, service) next to its id, so that a person can read the file.
"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import Select
from sqlalchemy.ext.asyncio import AsyncSession

#: Rows read from the database in one query. A section that can be long is read in
#: pages of this size, never in one query without a limit.
PAGE_SIZE = 1000

Value = str | int | float | bool | None | list[Any] | dict[str, Any]
Row = dict[str, Value]


@dataclass(frozen=True)
class Person:
    """Whose data it is: the account id and the address the person has proved.

    ``verified_email`` is the address when ``email_verified_at`` is set, else ``None``.
    Rows found only by an address (mailing lists) are exported only for a
    verified one."""

    user_id: uuid.UUID
    verified_email: str | None = None
    #: What the parts of one download read once and share (never compared or shown).
    shared: dict[str, Any] = field(default_factory=dict, compare=False, repr=False)


@dataclass(frozen=True)
class Section:
    """One part of the file: a key, a title in plain words, and rows of plain values."""

    key: str
    title: str
    rows: Sequence[Row] = field(default_factory=list)
    #: One plain sentence to read above the rows, where the reader needs it.
    note: str = ""


def utc_text(value: datetime | date | None) -> str | None:
    """A time as UTC text (``2027-01-31T14:05:00Z``); a naive time is already UTC."""
    if value is None:
        return None
    if isinstance(value, datetime):
        return value.replace(microsecond=0, tzinfo=None).isoformat() + "Z"
    return value.isoformat()


def money(minor: int | None, currency: str | None) -> str | None:
    """Minor units with their currency: ``12.50 XCD``."""
    if minor is None:
        return None
    return f"{Decimal(minor) / 100:.2f} {currency or ''}".strip()


async def read_pages(
    session: AsyncSession, statement: Select[Any], *, page_size: int | None = None
) -> list[Any]:
    """All rows of ``statement``, fetched ``PAGE_SIZE`` rows at a time.

    One statement runs once and its rows are fetched from a cursor, so every row comes
    from the same snapshot: a row removed while the pages are fetched is neither
    skipped nor repeated, as it could be when each page was a new query with an
    offset. Only the rows are held, never the connection's other work: no other
    statement runs on the session until the rows are read."""
    size = page_size or PAGE_SIZE
    rows: list[Any] = []
    result = await session.stream(statement)
    async for page in result.partitions(size):
        rows.extend(page)
    return rows
