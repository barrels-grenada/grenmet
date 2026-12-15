"""Scan ticket list and offline sync: the server door ledger decides (#4004).

The device keeps a list of ``BS1`` tokens (codes and tags, no personal data) and
checks scans offline. Its answer is provisional: on sync every scan goes through the
ledger below, which verifies the token again, locks the listing (shared) and then
the ticket row, and inserts into ``admissions`` (unique per ticket). Once the job
has ended, a scan the device stamped before ``ended_at`` is still taken; later or
unstamped scans are refused and the list is gone (410). The first scan
to reach the ledger wins; any other scan of the same ticket comes back
``duplicate`` with the first admission time, never dropped and never admitted twice.
A device retrying its own upload (same ``client_id``) gets its first answer again.
Each scan commits on its own, so one bad scan cannot undo the others, and the job
row is read ``FOR SHARE`` so an end (``FOR UPDATE``) and a scan cannot interleave.
"""

import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.pagination import PaginatedResponse
from src.utils.datetime import utc_now

from .. import activity, rewards_hook, scan_keys, scan_schemas, tickets
from ..exceptions import (
    EventsConflict,
    EventsForbidden,
    EventsNotFound,
    EventsScanJobEnded,
)
from ..models import (
    Admission,
    Listing,
    Organiser,
    ScanJob,
    ScanVolunteerInvite,
    Ticket,
)
from ..transitions import TicketStatus
from . import scan_jobs


async def _job_for(db: AsyncSession, job_id: uuid.UUID, user_id: uuid.UUID) -> ScanJob:
    """The job for a caller who still holds the door key, ended or not."""
    job = await db.scalar(select(ScanJob).where(ScanJob.id == job_id))
    if job is None:
        raise EventsNotFound("Scan job not found")
    if not await scan_jobs.may_open(db, user_id, job.organisation_id):
        raise EventsForbidden("Your account can't use this Scan job")
    return job


async def _open_job(db: AsyncSession, job_id: uuid.UUID, user_id: uuid.UUID) -> ScanJob:
    """As ``_job_for``, but 410 once it has ended (the list is never served late)."""
    job = await _job_for(db, job_id, user_id)
    if job.state != "open":
        raise EventsScanJobEnded()
    return job


async def ticket_list(
    db: AsyncSession, *, job_id: uuid.UUID, user_id: uuid.UUID
) -> scan_schemas.ScanTicketList:
    """Valid tickets of the job's event only, as code, token and admitted flag."""
    job = await _open_job(db, job_id, user_id)
    return await ticket_list_for(db, job, scan_keys.derive_job_key(job.id))


async def ticket_list_for(
    db: AsyncSession, job: ScanJob, key: bytes
) -> scan_schemas.ScanTicketList:
    """The job's list with every token signed under ``key`` (the job key, or a
    volunteer invite's own key)."""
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


def _naive_utc(value: datetime | None) -> datetime | None:
    """A device time as naive UTC, the way the database stores times."""
    if value is None:
        return None
    if value.tzinfo is not None:
        return value.astimezone(UTC).replace(tzinfo=None)
    return value


CLOCK_SKEW = timedelta(minutes=2)


def _clamp_to_now(value: datetime | None) -> datetime | None:
    """A device time later than the server clock plus a small skew is taken as now,
    so a fast or forged device clock cannot claim a time after the job ended."""
    if value is None:
        return None
    now = utc_now()
    return now if value > now + CLOCK_SKEW else value


def _refused(
    client_id: str, reason: scan_schemas.ScanRefusal
) -> scan_schemas.ScanResult:
    return scan_schemas.ScanResult(
        client_id=client_id, outcome="refused", reason=reason
    )


async def admit_one(
    db: AsyncSession,
    *,
    job_id: uuid.UUID,
    user_id: uuid.UUID,
    key: bytes,
    scan: scan_schemas.ScanSubmission,
    invite_id: uuid.UUID | None = None,
) -> scan_schemas.ScanResult:
    """``user_id`` is the admitting actor: the account, or for a volunteer the invite
    id (no account). A volunteer scan also needs its invite live, read under a share
    lock (revoke takes it ``FOR UPDATE``), so a revoke cannot interleave."""
    if invite_id is not None:
        invite = await db.scalar(
            select(ScanVolunteerInvite)
            .where(ScanVolunteerInvite.id == invite_id)
            .with_for_update(read=True, of=ScanVolunteerInvite)
        )
        if (
            invite is None
            or invite.revoked_at is not None
            or invite.access_expires_at <= utc_now()
        ):
            await db.rollback()
            return _refused(scan.client_id, "access_ended")
    job = await db.scalar(
        select(ScanJob)
        .where(ScanJob.id == job_id)
        .with_for_update(read=True, of=ScanJob)
    )
    if job is None:
        await db.rollback()
        return _refused(scan.client_id, "job_ended")
    scanned_at = _clamp_to_now(_naive_utc(scan.scanned_at))
    if job.state != "open":
        prior = await db.scalar(
            select(Admission).where(
                Admission.listing_id == job.listing_id,
                Admission.idempotency_key == scan.client_id,
                Admission.admitted_by == user_id,
            )
        )
        if prior is not None:
            # A retry of a scan already admitted gets its first answer, not a refusal.
            at = prior.admitted_at
            await db.rollback()
            return scan_schemas.ScanResult(
                client_id=scan.client_id,
                outcome="admitted",
                repeat=True,
                admitted_at=at,
            )
        # An offline scan made before the end still counts when it syncs late;
        # one stamped after the end, or with no time at all, does not (#4004).
        if scanned_at is None or job.ended_at is None:
            await db.rollback()
            return _refused(scan.client_id, "job_ended")
        if scanned_at > job.ended_at:
            await db.rollback()
            return _refused(scan.client_id, "scanned_after_end")
    parsed = _code(key, scan.value)
    if parsed is None:
        await db.rollback()
        return _refused(scan.client_id, "invalid_token")
    code, method = parsed
    # Lock order: listing, then ticket (src/events/AGENTS.md). Shared, so scans of
    # one event run side by side while an event cancel (FOR UPDATE) waits for them
    # and no scan holds a ticket while waiting on the listing (#4040 review).
    await db.scalar(
        select(Listing.id)
        .where(Listing.id == job.listing_id)
        .with_for_update(read=True, of=Listing)
    )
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
        scan_job_id=job.id,
        scanned_at=scanned_at,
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
        actor_id=None if invite_id is not None else user_id,
        action="ticket.admitted",
        entity_type="listing",
        entity_id=str(listing.id),
        organiser_id=listing.organiser_id,
        summary={
            "ticket_id": str(ticket.id),
            "method": method,
            "scan_job_id": str(job.id),
            **({"invite_id": str(invite_id)} if invite_id is not None else {}),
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
    job = await _job_for(db, job_id, user_id)
    key = scan_keys.derive_job_key(job.id)
    await db.rollback()  # release the read; each scan is its own transaction
    results = [
        await admit_one(db, job_id=job_id, user_id=user_id, key=key, scan=scan)
        for scan in body.scans
    ]
    return scan_schemas.ScanSyncResult(job_id=job_id, results=results)


async def scan_log(
    db: AsyncSession,
    *,
    organisation_id: str,
    listing_id: uuid.UUID,
    page: int,
    size: int,
) -> PaginatedResponse[scan_schemas.ScanLogEntry]:
    """Every admission of one event, oldest first, for an organiser's audit (#4004).
    Another organisation's event is 404."""
    listing = await db.scalar(
        select(Listing)
        .join(Organiser, Organiser.id == Listing.organiser_id)
        .where(Listing.id == listing_id, Organiser.organisation_id == organisation_id)
    )
    if listing is None:
        raise EventsNotFound("Event not found")
    total = int(
        await db.scalar(
            select(func.count())
            .select_from(Admission)
            .where(Admission.listing_id == listing.id)
        )
        or 0
    )
    rows = (
        await db.execute(
            select(Admission, Ticket.code)
            .join(Ticket, Ticket.id == Admission.ticket_id)
            .where(Admission.listing_id == listing.id)
            .order_by(Admission.admitted_at, Admission.id)
            .limit(size)
            .offset((page - 1) * size)
        )
    ).all()
    return PaginatedResponse(
        data=[
            scan_schemas.ScanLogEntry(
                admission_id=admission.id,
                ticket_code=code,
                admitted_at=admission.admitted_at,
                scanned_at=admission.scanned_at,
                method=admission.method,
                admitted_by=admission.admitted_by,
                scan_job_id=admission.scan_job_id,
            )
            for admission, code in rows
        ],
        count=total,
        page=page,
        size=size,
        total_pages=max(1, -(-total // size)),
    )
