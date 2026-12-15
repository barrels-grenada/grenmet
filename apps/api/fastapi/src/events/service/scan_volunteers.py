"""Volunteer invite links for one Scan job and one device (#4003, ADR-0076 amendment 2).

Access tier 2: a volunteer without a Barrels account opens a link bound to one event.
The link secret is ``secrets.token_urlsafe(32)``; only its SHA-256 is stored, and it
travels in the fragment of the link, then in a request header, never in a URL path or
query. The first device to open it is bound by one conditional UPDATE (a hash of a
random id the phone made); any other device is refused. Access ends at the event's end
plus a short grace, or when an organiser revokes the link: every call re-reads the row,
so a revoke is effective on the device's next sync. Unknown, expired, revoked and
ended-job links all answer the same 410. The volunteer credential is accepted by the
one route in ``scan_volunteer_router`` and nowhere else, so export, messaging and event
editing stay refused."""

import hashlib
import secrets
import uuid
from datetime import datetime, timedelta

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations import service as organisations
from src.organisations.models import OrganisationStatus, PlatformOrganisation
from src.utils.datetime import utc_now

from .. import activity, scan_keys, scan_schemas
from ..config import events_settings
from ..exceptions import (
    EventsConflict,
    EventsForbidden,
    EventsGrantGone,
    EventsNotFound,
)
from ..models import Listing, Organiser, ScanJob, ScanVolunteerInvite
from .scan_jobs import access_ends_at

#: A link must be opened within this long of being made (or the event's end).
INVITE_OPEN_HOURS = 24


def hash_secret(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def invite_link(token: str) -> str:
    base = events_settings.SCAN_APP_URL.rstrip("/")
    return f"{base}/volunteer#invite={token}"


async def create_invite(
    db: AsyncSession,
    *,
    organisation_id: str,
    listing_id: uuid.UUID,
    job_id: uuid.UUID,
    actor_id: uuid.UUID,
) -> scan_schemas.VolunteerInviteCreated:
    scan_keys.derive_job_key(uuid.UUID(int=0))  # 503 early when not configured
    row = (
        await db.execute(
            select(ScanJob, Listing)
            .join(Listing, Listing.id == ScanJob.listing_id)
            .where(
                ScanJob.id == job_id,
                ScanJob.listing_id == listing_id,
                ScanJob.organisation_id == organisation_id,
            )
        )
    ).first()
    if row is None:
        raise EventsNotFound("Scan job not found")
    job, listing = row
    now = utc_now()
    access_until = access_ends_at(listing)
    if job.state != "open" or access_until <= now:
        raise EventsConflict("This event has ended", code="SCAN_JOB_ENDED")
    open_by = min(now + timedelta(hours=INVITE_OPEN_HOURS), access_until)
    token = secrets.token_urlsafe(32)
    invite = ScanVolunteerInvite(
        job_id=job.id,
        organisation_id=organisation_id,
        token_hash=hash_secret(token),
        invite_expires_at=open_by,
        access_expires_at=access_until,
        created_by=actor_id,
        created_at=now,
    )
    db.add(invite)
    await db.flush()
    await _audit(db, "scan_volunteer.invited", actor_id, invite, listing, job)
    await db.commit()
    return scan_schemas.VolunteerInviteCreated(
        invite_id=invite.id,
        job_id=job.id,
        listing_id=listing.id,
        invite_link=invite_link(token),
        invite_token=token,
        open_by=open_by,
        access_until=access_until,
    )


LIST_LIMIT = 100


async def list_invites(
    db: AsyncSession, *, organisation_id: str, listing_id: uuid.UUID
) -> scan_schemas.VolunteerInviteList:
    """Every volunteer link of one event (newest first) and its open job, if any."""
    listing = await db.scalar(
        select(Listing)
        .join(Organiser, Organiser.id == Listing.organiser_id)
        .where(Listing.id == listing_id, Organiser.organisation_id == organisation_id)
    )
    if listing is None:
        raise EventsNotFound("Event not found")
    # Only a job a new invite can still go on: create_invite refuses once the
    # event's end plus the grace has passed, so a stale job is not offered.
    usable = access_ends_at(listing) > utc_now()
    open_job = (
        None
        if not usable
        else await db.scalar(
            select(ScanJob.id)
            .where(
                ScanJob.listing_id == listing_id,
                ScanJob.organisation_id == organisation_id,
                ScanJob.state == "open",
            )
            .order_by(ScanJob.created_at.desc())
            .limit(1)
        )
    )
    rows = (
        await db.scalars(
            select(ScanVolunteerInvite)
            .join(ScanJob, ScanJob.id == ScanVolunteerInvite.job_id)
            .where(
                ScanJob.listing_id == listing_id,
                ScanVolunteerInvite.organisation_id == organisation_id,
            )
            .order_by(ScanVolunteerInvite.created_at.desc())
            .limit(LIST_LIMIT)
        )
    ).all()
    return scan_schemas.VolunteerInviteList(
        open_job_id=open_job,
        can_invite=usable,
        invites=[
            scan_schemas.VolunteerInviteSummary(
                invite_id=row.id,
                job_id=row.job_id,
                created_at=row.created_at,
                bound=row.device_hash is not None,
                open_by=row.invite_expires_at,
                access_until=row.access_expires_at,
                revoked=row.revoked_at is not None,
            )
            for row in rows
        ],
    )


async def revoke_invite(
    db: AsyncSession,
    *,
    organisation_id: str,
    listing_id: uuid.UUID,
    invite_id: uuid.UUID,
    actor_id: uuid.UUID,
) -> scan_schemas.VolunteerInviteRevoked:
    row = (
        await db.execute(
            select(ScanVolunteerInvite, ScanJob, Listing)
            .join(ScanJob, ScanJob.id == ScanVolunteerInvite.job_id)
            .join(Listing, Listing.id == ScanJob.listing_id)
            .where(
                ScanVolunteerInvite.id == invite_id,
                ScanVolunteerInvite.organisation_id == organisation_id,
                ScanJob.listing_id == listing_id,
            )
            .with_for_update(of=ScanVolunteerInvite)
        )
    ).first()
    if row is None:
        raise EventsNotFound("Invite not found")
    invite, job, listing = row
    if invite.revoked_at is None:  # revoking twice is harmless and writes nothing
        invite.revoked_at = utc_now()
        invite.revoked_by = actor_id
        await _audit(db, "scan_volunteer.revoked", actor_id, invite, listing, job)
        await db.commit()
    return scan_schemas.VolunteerInviteRevoked(invite_id=invite.id, revoked=True)


async def _live_row(
    db: AsyncSession, token: str
) -> tuple[ScanVolunteerInvite, ScanJob, Listing]:
    """The invite behind a secret, 410 when unknown, revoked or past its access time."""
    row = (
        await db.execute(
            select(ScanVolunteerInvite, ScanJob, Listing)
            .join(ScanJob, ScanJob.id == ScanVolunteerInvite.job_id)
            .join(Listing, Listing.id == ScanJob.listing_id)
            .where(ScanVolunteerInvite.token_hash == hash_secret(token))
        )
    ).first()
    if row is None:
        raise EventsGrantGone()
    invite, job, listing = row
    if invite.revoked_at is not None or invite.access_expires_at <= utc_now():
        raise EventsGrantGone()
    # As staff (`scan_jobs.may_open`): the organisation must still be active with
    # Events switched on, else the same 410 and the phone clears.
    organisation = await db.get(PlatformOrganisation, invite.organisation_id)
    if (
        organisation is None
        or organisation.status != OrganisationStatus.ACTIVE.value
        or not await organisations.is_app_enabled(
            db, organisation_id=invite.organisation_id, app_key="events"
        )
    ):
        raise EventsGrantGone()
    return invite, job, listing


async def authenticate(
    db: AsyncSession, *, token: str, device_id: str
) -> tuple[ScanVolunteerInvite, ScanJob, Listing]:
    """The volunteer on a call after the link was opened: live invite and the device
    that bound it. Revoked, expired and unknown answer 410; an unbound link or another
    device answers 403. The job may have ended (late sync of earlier scans is judged
    by the ledger)."""
    invite, job, listing = await _live_row(db, token)
    if invite.device_hash is None or invite.device_hash != hash_secret(device_id):
        raise EventsForbidden(
            "This link is not open on this device", code="SCAN_DEVICE_MISMATCH"
        )
    return invite, job, listing


async def open_session(
    db: AsyncSession, *, token: str, device_id: str
) -> scan_schemas.VolunteerSession:
    """Open or re-open the volunteer's job. The first device binds; others are refused."""
    invite, job, listing = await _live_row(db, token)
    now = utc_now()
    if job.state != "open":
        raise EventsGrantGone()
    device_hash = hash_secret(device_id)
    if invite.device_hash is None:
        if invite.invite_expires_at <= now:
            raise EventsGrantGone()
        bound = await _bind(db, invite.id, device_hash, now)
        if bound:
            await _audit(db, "scan_volunteer.bound", None, invite, listing, job)
            await db.commit()
            return _session(job, listing, invite)
        await db.refresh(invite)
    if invite.revoked_at is not None:
        raise EventsGrantGone()
    if invite.device_hash != device_hash:
        raise EventsForbidden(
            "This link is already open on another device", code="SCAN_DEVICE_MISMATCH"
        )
    return _session(job, listing, invite)


async def _bind(
    db: AsyncSession, invite_id: uuid.UUID, device_hash: str, now: datetime
) -> bool:
    """One conditional UPDATE: only one device can win a link."""
    won = await db.scalar(
        update(ScanVolunteerInvite)
        .where(
            ScanVolunteerInvite.id == invite_id,
            ScanVolunteerInvite.device_hash.is_(None),
            ScanVolunteerInvite.revoked_at.is_(None),
            ScanVolunteerInvite.invite_expires_at > now,
        )
        .values(device_hash=device_hash, bound_at=now)
        .returning(ScanVolunteerInvite.id)
    )
    return won is not None


def _session(
    job: ScanJob, listing: Listing, invite: ScanVolunteerInvite
) -> scan_schemas.VolunteerSession:
    key = scan_keys.derive_invite_key(job.id, invite.id)
    return scan_schemas.VolunteerSession(
        job_id=job.id,
        listing_id=listing.id,
        event_title=listing.title,
        access_until=invite.access_expires_at,
        verification_key=scan_keys.encode_key(key),
        token_format=scan_schemas.ScanTokenFormat(
            prefix=scan_keys.JOB_TOKEN_PREFIX,
            purpose=scan_keys.JOB_TOKEN_PURPOSE,
            tag_bytes=scan_keys.JOB_TAG_BYTES,
        ),
    )


async def _audit(
    db: AsyncSession,
    action: str,
    actor_id: uuid.UUID | None,
    invite: ScanVolunteerInvite,
    listing: Listing,
    job: ScanJob,
) -> None:
    """Ids only. The volunteer has no account, so ``bound`` has no human actor (system):
    the row's subject is the invite, never the volunteer or the device."""
    organiser = await db.get(Organiser, listing.organiser_id)
    await activity.record(
        db,
        actor_id=actor_id,
        action=action,
        entity_type="scan_volunteer",
        entity_id=str(invite.id),
        organiser_id=organiser.id if organiser else None,
        summary={
            "invite_id": str(invite.id),
            "scan_job_id": str(job.id),
            "listing_id": str(listing.id),
        },
    )
