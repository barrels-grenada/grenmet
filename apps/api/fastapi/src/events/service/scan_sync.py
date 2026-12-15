"""Scan ticket list and offline sync: the server door ledger decides (#4004).

The device keeps a list of ``BS1`` tokens (codes and tags, no personal data) and
checks scans offline. Its answer is provisional: on sync every scan goes through the
ledger below, which refuses an ended job outright, verifies the token again, locks
the ticket row and inserts into ``admissions`` (unique per ticket). The first scan
to reach the ledger wins; any other scan of the same ticket comes back
``duplicate`` with the first admission time, never dropped and never admitted twice.
A device retrying its own upload (same ``client_id``) gets its first answer again.
Each scan commits on its own, so one bad scan cannot undo the others, and the job
row is read ``FOR SHARE`` so an end (``FOR UPDATE``) and a scan cannot interleave.
"""

import uuid

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.utils.datetime import utc_now

from .. import activity, rewards_hook, scan_keys, scan_schemas, tickets
from ..exceptions import (
    EventsConflict,
    EventsForbidden,
    EventsNotFound,
    EventsScanJobEnded,
)
from ..models import Admission, Listing, ScanJob, Ticket
from ..transitions import TicketStatus
from . import scan_jobs


async def _open_job(
    db: AsyncSession, job_id: uuid.UUID, user_id: uuid.UUID, *, lock: bool
) -> ScanJob:
    """The job for a caller who still holds the door key; 410 once it has ended."""
    stmt = select(ScanJob).where(ScanJob.id == job_id)
    if lock:
        stmt = stmt.with_for_update(read=True, of=ScanJob)
    job = await db.scalar(stmt)
    if job is None:
        raise EventsNotFound("Scan job not found")
    if not await scan_jobs.may_open(db, user_id, job.organisation_id):
        raise EventsForbidden("Your account can't use this Scan job")
    if job.state != "open":
        raise EventsScanJobEnded()
    return job


async def ticket_list(
    db: AsyncSession, *, job_id: uuid.UUID, user_id: uuid.UUID
) -> scan_schemas.ScanTicketList:
    """Valid tickets of the job's event only, as code, token and admitted flag."""
    job = await _open_job(db, job_id, user_id, lock=False)
    key = scan_keys.derive_job_key(job.id)
    rows = (
        await db.execute(
            select(Ticket.code, Admission.id)
            .outerjoin(Admission, Admission.ticket_id == Ticket.id)
            .where(
                Ticket.listing_id == job.listing_id,
                Ticket.status == TicketStatus.VALID.value,
            )
            .order_by(Ticket.code)
        )
    ).all()
    return scan_schemas.ScanTicketList(
        job_id=job.id,
        listing_id=job.listing_id,
        generated_at=utc_now(),
        tickets=[
            scan_schemas.ScanListTicket(
                code=code,
                token=scan_keys.job_token(key, code),
                admitted=admission_id is not None,
            )
            for code, admission_id in rows
        ],
    )


def _code(key: bytes, value: str) -> tuple[str, str] | None:
    """(canonical code, method) from a job token, a printed ticket QR or a typed
    code; ``None`` when a token's tag does not verify."""
    text = value.strip()
    if text.startswith(f"{scan_keys.JOB_TOKEN_PREFIX}."):
        code = scan_keys.code_from_job_token(key, text)
        if code is None:
            return None
        try:
            return tickets.normalise_code(code), "qr"
        except EventsConflict:
            return None
    try:
        return tickets.code_from_scan(text), "qr" if text.startswith("BT1.") else "code"
    except EventsConflict:
        return None


def _refused(
    client_id: str, reason: scan_schemas.ScanRefusal
) -> scan_schemas.ScanResult:
    return scan_schemas.ScanResult(
        client_id=client_id, outcome="refused", reason=reason
    )


async def _admit_one(
    db: AsyncSession,
    *,
    job_id: uuid.UUID,
    user_id: uuid.UUID,
    key: bytes,
    scan: scan_schemas.ScanSubmission,
) -> scan_schemas.ScanResult:
    job = await db.scalar(
        select(ScanJob)
        .where(ScanJob.id == job_id)
        .with_for_update(read=True, of=ScanJob)
    )
    if job is None or job.state != "open":
        await db.rollback()
        return _refused(scan.client_id, "job_ended")
    parsed = _code(key, scan.value)
    if parsed is None:
        await db.rollback()
        return _refused(scan.client_id, "invalid_token")
    code, method = parsed
    ticket = await db.scalar(
        select(Ticket).where(Ticket.code == code).with_for_update()
    )
    if ticket is None:
        await db.rollback()
        return _refused(scan.client_id, "unknown_ticket")
    if ticket.listing_id != job.listing_id:
        await db.rollback()
        return _refused(scan.client_id, "wrong_event")
    if ticket.status != TicketStatus.VALID.value:
        await db.rollback()
        return _refused(scan.client_id, "ticket_cancelled")
    existing = await db.scalar(
        select(Admission).where(Admission.ticket_id == ticket.id)
    )
    if existing is not None:
        replay = (
            existing.admitted_by == user_id
            and existing.idempotency_key == scan.client_id
        )
        at = existing.admitted_at
        await db.rollback()
        return scan_schemas.ScanResult(
            client_id=scan.client_id,
            outcome="admitted" if replay else "duplicate",
            repeat=replay,
            admitted_at=at,
        )
    listing = await db.get(Listing, ticket.listing_id)
    assert listing is not None
    admission = Admission(
        ticket_id=ticket.id,
        listing_id=listing.id,
        admitted_by=user_id,
        method=method,
        idempotency_key=scan.client_id,
    )
    db.add(admission)
    try:
        await db.flush()
    except IntegrityError:
        # Lost a race the row lock should prevent; still flagged, never silent.
        await db.rollback()
        return scan_schemas.ScanResult(
            client_id=scan.client_id, outcome="duplicate", admitted_at=None
        )
    await rewards_hook.credit_admission(
        db, admission=admission, ticket=ticket, listing=listing
    )
    await activity.record(
        db,
        actor_id=user_id,
        action="ticket.admitted",
        entity_type="listing",
        entity_id=str(listing.id),
        organiser_id=listing.organiser_id,
        summary={
            "ticket_id": str(ticket.id),
            "method": method,
            "scan_job_id": str(job.id),
        },
    )
    at = admission.admitted_at
    await db.commit()
    return scan_schemas.ScanResult(
        client_id=scan.client_id, outcome="admitted", admitted_at=at
    )


async def sync_scans(
    db: AsyncSession,
    *,
    job_id: uuid.UUID,
    user_id: uuid.UUID,
    body: scan_schemas.ScanSyncRequest,
) -> scan_schemas.ScanSyncResult:
    job = await _open_job(db, job_id, user_id, lock=False)
    key = scan_keys.derive_job_key(job.id)
    await db.rollback()  # release the read; each scan is its own transaction
    results = [
        await _admit_one(db, job_id=job_id, user_id=user_id, key=key, scan=scan)
        for scan in body.scans
    ]
    return scan_schemas.ScanSyncResult(job_id=job_id, results=results)
