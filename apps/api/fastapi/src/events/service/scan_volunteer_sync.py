"""A volunteer's ticket list, guest search and scan sync (#4003, ADR-0076 amendment 2).

The volunteer has no account: the invite secret and device id (headers) are re-checked
on every call (``scan_volunteers.authenticate``), so a revoke bites on the next sync.
Tokens are signed under the invite's own key, never the job key. The same door ledger
as staff devices decides each scan (``scan_sync.admit_one``), and checks the invite is
still live under a share lock before it accepts one. The admitting actor on an
admission is the invite id, so the log never names a volunteer."""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import buyer_contacts, scan_keys, scan_schemas
from ..exceptions import EventsScanJobEnded
from ..models import Admission, Order, Ticket
from ..transitions import TicketStatus
from . import admission, scan_sync, scan_volunteers

MIN_QUERY = 3
MAX_RESULTS = 10
MIN_NAME_PARTS = 2
#: Tickets read for one search; an event bigger than this is searched in part and the
#: answer says ``truncated`` so the volunteer types more of the name or scans.
MAX_SEARCHED = 5000


async def ticket_list(
    db: AsyncSession, *, token: str, device_id: str
) -> scan_schemas.ScanTicketList:
    invite, job, _ = await scan_volunteers.authenticate(
        db, token=token, device_id=device_id
    )
    if job.state != "open":
        raise EventsScanJobEnded()
    key = scan_keys.derive_invite_key(job.id, invite.id)
    return await scan_sync.ticket_list_for(db, job, key)


async def sync_scans(
    db: AsyncSession,
    *,
    token: str,
    device_id: str,
    body: scan_schemas.ScanSyncRequest,
) -> scan_schemas.ScanSyncResult:
    invite, job, _ = await scan_volunteers.authenticate(
        db, token=token, device_id=device_id
    )
    key = scan_keys.derive_invite_key(job.id, invite.id)
    job_id, invite_id = job.id, invite.id
    await db.rollback()  # release the read; each scan is its own transaction
    results = [
        await scan_sync.admit_one(
            db,
            job_id=job_id,
            user_id=invite_id,
            key=key,
            scan=scan,
            invite_id=invite_id,
        )
        for scan in body.scans
    ]
    return scan_schemas.ScanSyncResult(job_id=job_id, results=results)


def _short_name(full: str) -> str:
    """'Ann Bryan' becomes 'Ann B.'; a single word stays as it is."""
    parts = full.split()
    if len(parts) < MIN_NAME_PARTS:
        return parts[0] if parts else ""
    return f"{parts[0]} {parts[-1][0]}."


async def search_guests(
    db: AsyncSession, *, token: str, device_id: str, query: str
) -> scan_schemas.GuestSearchResponse:
    """Valid tickets of the volunteer's event whose holder name contains ``query``.

    Names follow the door's rules (erased buyers show nothing, so never match).
    Only a short name, code, token and the admitted flag leave the server."""
    invite, job, _ = await scan_volunteers.authenticate(
        db, token=token, device_id=device_id
    )
    if job.state != "open":
        raise EventsScanJobEnded()
    needle = query.strip().casefold()
    if len(needle) < MIN_QUERY:
        return scan_schemas.GuestSearchResponse(results=[], truncated=False)
    key = scan_keys.derive_invite_key(job.id, invite.id)
    rows = (
        await db.execute(
            select(Ticket, Order, Admission.id)
            .join(Order, Order.id == Ticket.order_id)
            .outerjoin(Admission, Admission.ticket_id == Ticket.id)
            .where(
                Ticket.listing_id == job.listing_id,
                Ticket.status == TicketStatus.VALID.value,
            )
            .order_by(Ticket.code)
            .limit(MAX_SEARCHED)
        )
    ).all()
    organisation_id = invite.organisation_id
    orders = [order for _, order, _ in rows]
    contacts = await buyer_contacts.load_buyer_contacts(db, organisation_id, orders)
    erased = await buyer_contacts.erased_accounts(
        db,
        organisation_id,
        [ticket.user_id for ticket, _, _ in rows] + [order.user_id for order in orders],
    )
    names = await admission.profile_names(db, {ticket.user_id for ticket, _, _ in rows})
    found: list[scan_schemas.GuestSearchResult] = []
    more = len(rows) == MAX_SEARCHED
    for ticket, order, admission_id in rows:
        view = buyer_contacts.buyer_view(order, contacts, erased)
        holder = admission.holder_name(ticket, view, names, erased)
        if holder is None or needle not in holder.casefold():
            continue
        if len(found) == MAX_RESULTS:
            more = True
            break
        found.append(
            scan_schemas.GuestSearchResult(
                name=_short_name(holder),
                code=ticket.code,
                token=scan_keys.job_token(key, ticket.code),
                admitted=admission_id is not None,
            )
        )
    return scan_schemas.GuestSearchResponse(results=found, truncated=more)
