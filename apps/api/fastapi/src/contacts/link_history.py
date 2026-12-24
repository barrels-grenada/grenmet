"""When each business contact of an account was linked to it, from the audit trail.

"Download your data" gives rows that belong to a contact only from the time the contact
was linked to the account (a signed-in booking, a claim or a merge), so the file never
reaches back before that. The time comes from the value-free ``link_account``,
``unlink_account`` and ``merge`` rows that ``service`` writes in the transaction that
makes the change. A contact with no such row has no time, and the file leaves its
bookings, waiting lists and consents out. A claim (``via: claim``) that is the first of
those rows of the contact gives every row; a claim after any other row counts from the
claim.
"""

from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import ColumnElement, SQLColumnExpression, and_, false, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.personal_data import Person, read_pages
from src.contacts.audit import SUBJECT
from src.contacts.models import Contact

LINK = "link_account"
UNLINK = "unlink_account"
MERGE = "merge"
CLAIM = "claim"
_KEY = "linked_contacts"


@dataclass(frozen=True)
class Linked:
    """One contact of the account: when the latest link or merge was made (``None`` for
    no date). Its rows may be given out from that time on, or all of them after a claim
    that is the contact's first row."""

    linked_at: datetime | None
    claimed: bool = False


def _by_claim(changes: object) -> bool:
    if not isinstance(changes, list):
        return False
    return any(
        isinstance(change, dict)
        and change.get("field") == "via"
        and change.get("new") == CLAIM
        for change in changes
    )


async def linked_contacts(session: AsyncSession, person: Person) -> dict[str, Linked]:
    """Contact id -> ``Linked`` for every live contact held by ``user_id``.

    The contacts are locked (shared) in id order, the order ``merge_contacts`` locks
    them in, and stay locked until the transaction ends. A merge that starts after
    this read waits for the file to be made, so the history read here still describes
    the rows read next. The answer is kept on ``person`` for the rest of the download, so
    the contacts are read and locked once."""
    kept: dict[str, Linked] | None = person.shared.get(_KEY)
    if kept is not None:
        return kept
    user_id = person.user_id
    held = (
        await session.execute(
            select(Contact.id, Contact.organisation_id)
            .where(Contact.user_id == user_id, Contact.erased_at.is_(None))
            .order_by(Contact.id)
            .with_for_update(read=True)
        )
    ).all()
    if not held:
        person.shared[_KEY] = {}
        return {}
    ids = [r.id for r in held]
    rows = await read_pages(
        session,
        select(
            AuditEntry.record_id,
            AuditEntry.action,
            AuditEntry.changes,
            AuditEntry.created_at,
        )
        .where(
            AuditEntry.entity_type == SUBJECT,
            AuditEntry.entity_id.in_({r.organisation_id for r in held}),
            AuditEntry.record_type == "contact",
            AuditEntry.action.in_((LINK, UNLINK, MERGE)),
            AuditEntry.record_id.in_(ids),
        )
        .order_by(AuditEntry.created_at, AuditEntry.id),
    )
    #: The rows run oldest first: the last one of a contact is its latest.
    history: dict[str, list[tuple[str, object, datetime]]] = {}
    for r in rows:
        history.setdefault(r.record_id, []).append((r.action, r.changes, r.created_at))
    found: dict[str, Linked] = {}
    for contact_id in ids:
        rows_of = history.get(contact_id)
        if not rows_of or rows_of[-1][0] == UNLINK:
            found[contact_id] = Linked(None)
            continue
        action, changes, made_at = rows_of[-1]
        everything = len(rows_of) == 1 and action == LINK and _by_claim(changes)
        found[contact_id] = Linked(made_at, everything)
    person.shared[_KEY] = found
    return found


def made_since_link(
    linked: dict[str, Linked],
    contact_id: SQLColumnExpression[str],
    made_at: SQLColumnExpression[datetime],
) -> ColumnElement[bool]:
    """A filter for rows of the contacts in ``linked``: made at or after the latest link
    of the contact, or any row after a claim. A contact with no link row gives none."""
    covered: list[ColumnElement[bool]] = []
    for cid, link in linked.items():
        if link.claimed:
            covered.append(contact_id == cid)
        elif link.linked_at is not None:
            covered.append(and_(contact_id == cid, made_at >= link.linked_at))
    return or_(*covered) if covered else false()
