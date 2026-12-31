"""One-off backfill: erasure's clearing rules for contacts erased before they existed (#2028).

``erase_contact`` used to return at once for a contact that was already erased, so
every clearing rule erasure learned later only reached later erasures. Since #2085,
erasing again re-runs the hooks one contact at a time; this job applies the same
rules in bulk, and also the mail purge matched by the hash tombstone, to the erased
contacts that still hold a copy of the person's details:

* the copies (booking notes and copied names, event notes, cancel reasons, walk-in
  order names and phones) are cleared by ``references.erase_all``, the hooks that
  erasure itself runs. There are no parallel UPDATE statements here.
* the mail (queued rows deleted, sent rows redacted) is cleared by
  ``address_log.clear_contact_mail``, the call erasure makes, once per matched address.

Safety rules:

* Only contacts with ``erased_at`` set are selected. A live contact is never selected.
* Mail is matched to an erased tombstone only: the same organisation and the HMAC
  ``email_hash`` of the logged address. An address that matches no erased contact is
  left alone, and so is mail of a business other than the erasing one.
* A contact is selected while it still holds a copy. A committed batch drops out of
  that set, so a rerun selects nothing it has already done. Each batch locks its
  contacts and re-reads ``erased_at`` under the lock, so a contact revived meanwhile is
  skipped.
* Each batch counts what it holds, runs the hooks, checks that no copy remains and
  only then commits. If the check fails the batch is rolled back and the job stops.

Run once by enqueueing the worker job ``backfill_erased_contact_copies``. Each batch
commits on its own, so a crash leaves whole batches done and the rest for the next run.

The worker gives a job 300 seconds and no retry. The mail pass cost grows with the
number of log pages, so a large mail log cannot be walked in one run. The mail pass
therefore stops on its own at a deadline (``MAIL_DEADLINE_SECONDS``, below the job
limit) after committing a page. The last page key done is ``BackfillResult.mail_cursor``
(organisation, mail row id): no personal data, but still never returned by the job. The
worker job keeps it in Redis (seven days) and the next run resumes after it.
Re-enqueue until a run logs ``mail_complete`` true: ``contacts_remaining`` covers the
copy pass only, never the mail pass. A rerun with no cursor is safe too (idempotent),
it just walks the pages again. On a first run, a "matched no mail" warning points at
the pepper; on a rerun it is expected.

Read ``mail_rows`` for what was purged. ``mail_addresses`` counts matched (organisation,
address) matches per page (an address on two pages counts twice), even when a match had
nothing left to clear.

No audit entry is written, unlike ``erase_contact``. This is a repair, not an erasure
request, and the log lines above are its record.
"""

import logging
import time
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy import (
    ColumnElement,
    Uuid,
    cast,
    exists,
    false,
    func,
    literal,
    or_,
    select,
    tuple_,
    union_all,
)
from sqlalchemy.ext.asyncio import AsyncSession

from src.notifications.address_log import clear_contact_mail
from src.notifications.models import OutboundEmail
from src.notifications.outbox_handlers import EMAIL_SEND
from src.outbox import Outbox
from src.utils.email_hash import hash_email

from . import references
from .models import Contact

logger = logging.getLogger(__name__)

BATCH_SIZE = 100
MAIL_BATCH_SIZE = 500
#: The mail pass stops after the page that crosses this many seconds, well under the
#: worker's 300 s job limit, so the run returns its cursor instead of being cancelled.
MAIL_DEADLINE_SECONDS = 240.0


class ErasureBackfillError(RuntimeError):
    """A batch's hooks left a copy behind. The batch is rolled back and the job stops."""


@dataclass
class BackfillResult:
    """What one run touched. Every count is logged, so a run that did nothing reads as
    zeros, not as silence."""

    #: Erased contacts whose copies were cleared.
    contacts: int = 0
    #: Rows that held a copy, per registered ``references.CopyCheck`` (Bookings:
    #: ``booking_rows``, ``booking_event_rows``, ``deposit_audit_rows``; Events:
    #: ``order_rows``).
    copy_rows: dict[str, int] = field(default_factory=dict)
    #: Erased (organisation, address) matches whose mail was purged.
    mail_addresses: int = 0
    #: Queued mail rows deleted plus sent rows redacted.
    mail_rows: int = 0
    #: Erased contacts still holding a copy when the run ended (a locked contact is
    #: skipped and counted here; a rerun clears it).
    contacts_remaining: int = 0
    #: Key of the last mail page committed, ``(organisation, row id)``; pass it back as
    #: ``mail_cursor`` to resume. None until a page is done. It holds no address;
    #: ``as_dict`` still leaves it out.
    mail_cursor: tuple[str, str] | None = None
    #: True when the mail pass reached the end of the log; False when the deadline
    #: stopped it first (re-enqueue with ``mail_cursor``).
    mail_complete: bool = False

    def as_dict(self) -> dict[str, Any]:
        """Flat counts for logs and the job result: every registered copy check, zero
        when untouched. Never the mail cursor."""
        copies = {
            check.name: self.copy_rows.get(check.name, 0)
            for check in references.copy_checks()
        }
        return {
            "contacts": self.contacts,
            **copies,
            "mail_addresses": self.mail_addresses,
            "mail_rows": self.mail_rows,
            "contacts_remaining": self.contacts_remaining,
            "mail_complete": self.mail_complete,
        }


def _holds_copy() -> ColumnElement[bool]:
    """SQL, on an ``org.contact`` row: a copy of its details is still stored somewhere
    the erase hooks reach (the registered copy checks)."""
    checks = references.copy_checks()
    if not checks:
        return false()
    return or_(*(check.holds(Contact.id.expression) for check in checks))


async def _copy_counts(session: AsyncSession, ids: list[str]) -> dict[str, int]:
    """Rows per copy check that hold a copy for these contacts, counted before the hooks run."""
    return {
        check.name: await check.count(session, ids)
        for check in references.copy_checks()
    }


async def _clear_contact_batch(
    session: AsyncSession, *, batch_size: int, result: BackfillResult
) -> bool:
    """Clear one batch of erased contacts that still hold a copy. False when none is left."""
    ids = list(
        await session.scalars(
            select(Contact.id)
            .where(Contact.erased_at.is_not(None), _holds_copy())
            .order_by(Contact.id)
            .limit(batch_size)
            .with_for_update(of=Contact, skip_locked=True)
        )
    )
    if not ids:
        return False
    counts = await _copy_counts(session, ids)
    for contact_id in ids:
        await references.erase_all(session, contact_id=contact_id)
    leftover = list(
        await session.scalars(
            select(Contact.id).where(Contact.id.in_(ids), _holds_copy())
        )
    )
    if leftover:
        await session.rollback()
        raise ErasureBackfillError(
            f"{len(leftover)} erased contact(s) still hold a copy after the erase hooks"
        )
    await session.commit()
    result.contacts += len(ids)
    for name, rows in counts.items():
        result.copy_rows[name] = result.copy_rows.get(name, 0) + rows
    return True


def _mail_pairs(after: tuple[str, str] | None, batch_size: int) -> Any:
    """Logged and queued mail rows as (organisation, row id, address), keyset-paged by
    (organisation, row id) so the resume point holds no personal data, for organisations
    that hold an erased contact with a tombstone."""
    erased_orgs = (
        select(Contact.organisation_id)
        .where(Contact.erased_at.is_not(None), Contact.email_hash.is_not(None))
        .distinct()
    )
    logged = select(
        OutboundEmail.organisation_id.label("org"),
        OutboundEmail.id.label("row_id"),
        OutboundEmail.to_email.label("address"),
    ).where(OutboundEmail.organisation_id.is_not(None))
    queued = select(
        Outbox.organisation_id.label("org"),
        Outbox.id.label("row_id"),
        Outbox.payload["to_email"].astext.label("address"),
    ).where(Outbox.topic == EMAIL_SEND, Outbox.organisation_id.is_not(None))
    pairs = union_all(logged, queued).subquery("pairs")
    query = select(pairs.c.org, pairs.c.row_id, pairs.c.address).where(
        pairs.c.org.in_(erased_orgs), pairs.c.address.is_not(None)
    )
    if after is not None:
        after_org, after_id = after
        query = query.where(
            tuple_(pairs.c.org, pairs.c.row_id)
            > tuple_(literal(after_org), cast(literal(after_id), Uuid))
        )
    return query.order_by(pairs.c.org, pairs.c.row_id).limit(batch_size)


async def _purge_mail_batch(
    session: AsyncSession,
    *,
    after: tuple[str, str] | None,
    batch_size: int,
    result: BackfillResult,
) -> tuple[str, str] | None:
    """Purge the mail of one keyset page. Returns the page's last key, None when no page is left."""
    rows = (await session.execute(_mail_pairs(after, batch_size))).all()
    if not rows:
        return None
    wanted: dict[tuple[str, str], str] = {}
    for org, _row_id, address in rows:
        if address and address.strip():
            wanted.setdefault((org, hash_email(address)), address)
    if wanted:
        matched = (
            await session.execute(
                select(Contact.organisation_id, Contact.email_hash).where(
                    Contact.erased_at.is_not(None),
                    tuple_(Contact.organisation_id, Contact.email_hash).in_(
                        list(wanted)
                    ),
                )
            )
        ).all()
        for org, digest in matched:
            address = wanted[(org, digest)]
            result.mail_addresses += 1
            result.mail_rows += await clear_contact_mail(
                session, organisation_id=org, email=address
            )
    await session.commit()
    last = rows[-1]
    return (last.org, str(last.row_id))


async def backfill_erased_copies(
    session: AsyncSession,
    *,
    batch_size: int = BATCH_SIZE,
    mail_batch_size: int = MAIL_BATCH_SIZE,
    mail_cursor: Sequence[str] | None = None,
    mail_deadline_seconds: float = MAIL_DEADLINE_SECONDS,
    clock: Callable[[], float] = time.monotonic,
) -> BackfillResult:
    """Apply erasure's clearing rules to every erased contact still holding a copy, then
    purge the mail of erased addresses. Commits per batch; a rerun changes nothing it
    has already done. Raises ``ErasureBackfillError`` if a batch's hooks leave a copy,
    or if no copy check is registered: the product models were not imported (callers
    import ``src.database`` first), so the job would find nothing and report success."""
    if not references.copy_checks():
        raise ErasureBackfillError(
            "no copy check is registered: import src.database before running the backfill"
        )
    if mail_cursor is not None and len(mail_cursor) != 2:
        raise ValueError("mail_cursor is [organisation_id, mail_row_id]")
    started = clock()
    result = BackfillResult()
    while await _clear_contact_batch(session, batch_size=batch_size, result=result):
        pass
    result.contacts_remaining = int(
        await session.scalar(
            select(func.count(Contact.id)).where(
                Contact.erased_at.is_not(None), _holds_copy()
            )
        )
        or 0
    )
    after: tuple[str, str] | None = (
        (mail_cursor[0], mail_cursor[1]) if mail_cursor else None
    )
    result.mail_cursor = after
    while True:
        last = await _purge_mail_batch(
            session, after=after, batch_size=mail_batch_size, result=result
        )
        if last is None:
            result.mail_complete = True
            break
        after = last
        result.mail_cursor = last
        if clock() - started >= mail_deadline_seconds:
            break
    if not result.mail_complete:
        logger.warning(
            "Erased-contact backfill mail pass stopped at its deadline: re-enqueue the job to resume",
            extra=result.as_dict(),
        )
    if result.contacts_remaining:
        logger.warning(
            "Erased-contact backfill left contacts with copies (locked; rerun)",
            extra=result.as_dict(),
        )
    if (
        result.mail_complete
        and result.mail_addresses == 0
        and await _has_mail_tombstones(session)
    ):
        # Zeros look like success. A rotated pepper, or a mail log that no longer holds
        # the addresses, matches nothing, so say so: this is the failure to look for.
        logger.warning(
            "Erased-contact backfill matched no mail for erased contacts: expected on a rerun "
            "once the first run has completed; on a first run this points at EMAIL_HASH_PEPPER",
            extra=result.as_dict(),
        )
    logger.info("Erased-contact backfill finished", extra=result.as_dict())
    return result


async def _has_mail_tombstones(session: AsyncSession) -> bool:
    """True when some erased contact keeps a mail tombstone (an ``email_hash``)."""
    return bool(
        await session.scalar(
            select(
                exists().where(
                    Contact.erased_at.is_not(None), Contact.email_hash.is_not(None)
                )
            )
        )
    )
