"""Scan jobs and single-use grant links (ADR-0076 amendment 2, #4002).

A grant token is ``secrets.token_urlsafe(32)``; only its SHA-256 is stored. Redeeming
is one conditional UPDATE (``redeemed_at IS NULL AND expires_at > now``), so two
devices racing for one link cannot both win. An unknown, expired or ended-job token
answers one 410 (``SCAN_GRANT_GONE``) and a used one another (``SCAN_GRANT_USED``);
only the holder of a 256-bit token can reach either, so a guess learns nothing and
unknown stays merged with expired. The caller must hold the door key
in the job's organisation; a refused caller does not burn the link."""

import hashlib
import secrets
import uuid
from datetime import datetime, timedelta

from sqlalchemy import delete, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations import grants
from src.organisations import service as organisations
from src.organisations.models import OrganisationStatus
from src.utils.datetime import utc_now

from .. import activity, scan_keys, scan_schemas
from ..config import events_settings
from ..exceptions import (
    EventsConflict,
    EventsForbidden,
    EventsGrantGone,
    EventsGrantUsed,
    EventsNotFound,
)
from ..models import Listing, Organiser, ScanGrant, ScanJob

DOOR_KEY = "events.door.scan"

# Refusal codes of a redeem (403). The caller is signed in and holds the link, so
# naming the reason reveals nothing they could not already see.
WRONG_ORGANISATION = "SCAN_WRONG_ORGANISATION"
ORGANISATION_UNAVAILABLE = "SCAN_ORGANISATION_UNAVAILABLE"
NO_DOOR_ROLE = "SCAN_NO_DOOR_ROLE"
ACCOUNT_NOT_ELIGIBLE = "SCAN_ACCOUNT_NOT_ELIGIBLE"


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def grant_link(token: str) -> str:
    base = events_settings.SCAN_APP_URL.rstrip("/")
    return f"{base}/open#grant={token}"


#: Scan access (a job or a volunteer's phone) ends this long after the event does.
ACCESS_GRACE_MINUTES = 120


def access_ends_at(listing: Listing) -> datetime:
    return listing.ends_at + timedelta(minutes=ACCESS_GRACE_MINUTES)


def _access_over(listing: Listing, now: datetime) -> bool:
    return access_ends_at(listing) <= now


async def create_job(
    db: AsyncSession,
    *,
    organisation_id: str,
    listing_id: uuid.UUID,
    actor_id: uuid.UUID,
) -> scan_schemas.ScanJobCreated:
    scan_keys.derive_job_key(uuid.UUID(int=0))  # 503 early when not configured
    listing = await db.scalar(
        select(Listing)
        .join(Organiser, Organiser.id == Listing.organiser_id)
        .where(Listing.id == listing_id, Organiser.organisation_id == organisation_id)
    )
    if listing is None:
        raise EventsNotFound("Event not found")
    now = utc_now()
    if access_ends_at(listing) <= now:
        raise EventsConflict("This event has ended", code="SCAN_JOB_ENDED")
    job = ScanJob(
        listing_id=listing.id,
        organisation_id=organisation_id,
        created_by=actor_id,
        state="open",
        created_at=now,
    )
    db.add(job)
    await db.flush()
    token = secrets.token_urlsafe(32)
    expires_at = now + timedelta(minutes=events_settings.SCAN_GRANT_MINUTES)
    db.add(
        ScanGrant(
            job_id=job.id,
            token_hash=hash_token(token),
            expires_at=expires_at,
            created_at=now,
        )
    )
    await activity.record(
        db,
        actor_id=actor_id,
        action="scan_job.created",
        entity_type="scan_job",
        entity_id=str(job.id),
        organiser_id=listing.organiser_id,
        summary={"scan_job_id": str(job.id), "listing_id": str(listing.id)},
    )
    await db.commit()
    return scan_schemas.ScanJobCreated(
        job_id=job.id,
        listing_id=listing.id,
        state="open",
        grant_token=token,
        grant_link=grant_link(token),
        expires_at=expires_at,
    )


async def end_job(
    db: AsyncSession,
    *,
    organisation_id: str,
    listing_id: uuid.UUID,
    job_id: uuid.UUID,
    actor_id: uuid.UUID,
) -> scan_schemas.ScanJobEnded:
    """End a job: its link and key stop working for new redeems. Idempotent; only
    the first call writes the audit row. Tickets already checked stay checked."""
    row = (
        await db.execute(
            select(ScanJob, Listing)
            .join(Listing, Listing.id == ScanJob.listing_id)
            .where(
                ScanJob.id == job_id,
                ScanJob.listing_id == listing_id,
                ScanJob.organisation_id == organisation_id,
            )
            .with_for_update(of=ScanJob)
        )
    ).first()
    if row is None:
        raise EventsNotFound("Scan job not found")
    job, listing = row
    if job.state != "ended":
        job.state = "ended"
        job.ended_at = utc_now()
        await activity.record(
            db,
            actor_id=actor_id,
            action="scan_job.ended",
            entity_type="scan_job",
            entity_id=str(job.id),
            organiser_id=listing.organiser_id,
            summary={"scan_job_id": str(job.id), "listing_id": str(listing.id)},
        )
        await db.commit()
    return scan_schemas.ScanJobEnded(
        job_id=job.id, listing_id=listing.id, state="ended"
    )


async def redeem_grant(
    db: AsyncSession,
    *,
    token: str,
    user_id: uuid.UUID,
    registration_pending: bool = False,
    app_scoped: bool = False,
) -> scan_schemas.ScanJobOpened:
    """Lead decision (#4002): only an active, approved account signed in with an
    ordinary account token (not an app-scoped session) and holding the door role may
    open a job."""
    row = (
        await db.execute(
            select(ScanGrant, ScanJob, Listing)
            .join(ScanJob, ScanJob.id == ScanGrant.job_id)
            .join(Listing, Listing.id == ScanJob.listing_id)
            .where(ScanGrant.token_hash == hash_token(token))
        )
    ).first()
    now = utc_now()
    if row is None:
        raise EventsGrantGone()
    grant, job, listing = row
    if grant.redeemed_at is not None:
        raise EventsGrantUsed()
    if grant.expires_at <= now or job.state != "open" or _access_over(listing, now):
        raise EventsGrantGone()
    if registration_pending or app_scoped:
        raise EventsForbidden(
            "This account cannot open a Scan job",
            code=ACCOUNT_NOT_ELIGIBLE,
        )
    refusal = await open_refusal(db, user_id, job.organisation_id)
    if refusal == WRONG_ORGANISATION:
        raise EventsForbidden(
            "Your account is not a member of this organisation",
            code=WRONG_ORGANISATION,
        )
    if refusal == ORGANISATION_UNAVAILABLE:
        raise EventsForbidden(
            "Scan is not available for this organisation right now",
            code=ORGANISATION_UNAVAILABLE,
        )
    if refusal == NO_DOOR_ROLE:
        raise EventsForbidden(
            "Your account has no door-scanning role in this organisation",
            code=NO_DOOR_ROLE,
        )
    consumed = await _consume(db, grant.id, user_id, now)
    if not consumed:
        # Lost the race: decide from the row now whether another device took it
        # (used) or it expired or the job ended meanwhile (gone).
        # A column read, not a refresh: the purge job may have deleted the row
        # inside the window, which must answer gone, not 500.
        taken = await db.scalar(
            select(ScanGrant.redeemed_at)
            .where(ScanGrant.id == grant.id)
            .execution_options(populate_existing=True)
        )
        if taken is not None:
            raise EventsGrantUsed()
        raise EventsGrantGone()
    await activity.record(
        db,
        actor_id=user_id,
        action="scan_job.opened",
        entity_type="scan_job",
        entity_id=str(job.id),
        organiser_id=listing.organiser_id,
        summary={"scan_job_id": str(job.id), "listing_id": str(listing.id)},
    )
    key = scan_keys.derive_job_key(job.id)
    await db.commit()
    return scan_schemas.ScanJobOpened(
        job_id=job.id,
        listing_id=listing.id,
        organisation_id=job.organisation_id,
        state="open",
        event_title=listing.title,
        verification_key=scan_keys.encode_key(key),
        token_format=scan_schemas.ScanTokenFormat(
            prefix=scan_keys.JOB_TOKEN_PREFIX,
            purpose=scan_keys.JOB_TOKEN_PURPOSE,
            tag_bytes=scan_keys.JOB_TAG_BYTES,
        ),
    )


async def _consume(
    db: AsyncSession,
    grant_id: uuid.UUID,
    user_id: uuid.UUID,
    now: datetime,
) -> bool:
    """One conditional UPDATE: only one caller can win a link, and only while the
    job is open and the event's access window (``access_ends_at``) has not closed
    (the end-vs-redeem race, #4036 review)."""
    window_start = now - timedelta(minutes=ACCESS_GRACE_MINUTES)
    still_open = (
        select(ScanJob.id)
        .join(Listing, Listing.id == ScanJob.listing_id)
        .where(
            ScanJob.state == "open",
            Listing.ends_at > window_start,
        )
    )
    won = await db.scalar(
        update(ScanGrant)
        .where(
            ScanGrant.id == grant_id,
            ScanGrant.redeemed_at.is_(None),
            ScanGrant.expires_at > now,
            # An end that commits between the read and this UPDATE still wins.
            ScanGrant.job_id.in_(still_open),
        )
        .values(redeemed_at=now, redeemed_by=user_id)
        .returning(ScanGrant.id)
    )
    return won is not None


async def open_refusal(
    db: AsyncSession, user_id: uuid.UUID, organisation_id: str
) -> str | None:
    """Why this account may not open a job of the organisation, or None when it may.
    Same gate as create: active organisation, Events switched on, door key."""
    found = await organisations.find_membership(
        db, user_id=user_id, organisation_id=organisation_id
    )
    if found is None:
        return WRONG_ORGANISATION
    if found.organisation.status != OrganisationStatus.ACTIVE.value:
        return ORGANISATION_UNAVAILABLE
    if not await organisations.is_app_enabled(
        db, organisation_id=organisation_id, app_key="events"
    ):
        return ORGANISATION_UNAVAILABLE
    if not await grants.has_org_permission(
        db, membership=found.membership, permission_key=DOOR_KEY
    ):
        return NO_DOOR_ROLE
    return None


async def may_open(db: AsyncSession, user_id: uuid.UUID, organisation_id: str) -> bool:
    return await open_refusal(db, user_id, organisation_id) is None


async def purge_grants(db: AsyncSession, *, now: datetime | None = None) -> int:
    """Delete grants that are redeemed or expired (daily job, #4002). A deleted link
    answers the same 410 as a used one. Jobs stay: the device key derives from the
    job id. Idempotent; commits per batch of 500."""
    now = now or utc_now()
    total = 0
    while True:
        ids = (
            select(ScanGrant.id)
            .where(or_(ScanGrant.redeemed_at.is_not(None), ScanGrant.expires_at < now))
            .limit(500)
        )
        result = await db.execute(delete(ScanGrant).where(ScanGrant.id.in_(ids)))
        await db.commit()
        count = int(getattr(result, "rowcount", 0) or 0)
        total += count
        if count < 500:
            return total
