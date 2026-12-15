"""Request and response shapes for Scan jobs (#4002). Ids and times only."""

import uuid
from typing import Literal

from pydantic import Field

from src.models import BaseModel, UtcDateTime

ScanJobState = Literal["open", "ended"]


class ScanJobCreated(BaseModel):
    job_id: uuid.UUID
    listing_id: uuid.UUID
    state: ScanJobState
    grant_token: str = Field(
        description="Single-use token, shown once and kept only as a hash."
    )
    grant_link: str = Field(
        description="Opens Scan for this job; the token is in the fragment, "
        "so it never reaches a server log."
    )
    expires_at: UtcDateTime


class ScanJobEnded(BaseModel):
    job_id: uuid.UUID
    listing_id: uuid.UUID
    state: ScanJobState


class ScanGrantRedeem(BaseModel):
    token: str = Field(min_length=20, max_length=200)


class ScanTokenFormat(BaseModel):
    """How the device checks a job token (matches pwa-kit ``ScanTokenFormat``)."""

    prefix: str
    purpose: str
    tag_bytes: int


class ScanJobOpened(BaseModel):
    job_id: uuid.UUID
    listing_id: uuid.UUID
    organisation_id: str
    state: ScanJobState
    event_title: str
    verification_key: str = Field(
        description="This job's own HMAC key, unpadded URL-safe base64. Derived "
        "per job; never the application secret."
    )
    token_format: ScanTokenFormat


class ScanListTicket(BaseModel):
    """One ticket on a job's list: its code and signed token, nothing about the
    holder. Guest search by name is a later slice and needs its own decision."""

    code: str
    token: str
    admitted: bool


class ScanTicketList(BaseModel):
    job_id: uuid.UUID
    listing_id: uuid.UUID
    generated_at: UtcDateTime
    tickets: list[ScanListTicket]


MAX_SYNC_SCANS = 500


class ScanSubmission(BaseModel):
    client_id: str = Field(
        min_length=1,
        max_length=64,
        description="Chosen by the device, one per scan; a retry reuses it.",
    )
    value: str = Field(min_length=1, max_length=200)
    scanned_at: UtcDateTime | None = Field(
        default=None,
        description="When the device scanned it. After the job ends only scans "
        "stamped before the end are accepted; one without a time is refused.",
    )


class ScanSyncRequest(BaseModel):
    scans: list[ScanSubmission] = Field(max_length=MAX_SYNC_SCANS)


ScanOutcome = Literal["admitted", "duplicate", "refused"]
ScanRefusal = Literal[
    "invalid_token",
    "unknown_ticket",
    "wrong_event",
    "ticket_cancelled",
    "job_ended",
    "scanned_after_end",
    "access_ended",
]


class ScanResult(BaseModel):
    client_id: str
    outcome: ScanOutcome
    reason: ScanRefusal | None = None
    repeat: bool = False
    admitted_at: UtcDateTime | None = Field(
        default=None, description="When the ledger first admitted the ticket."
    )


class ScanSyncResult(BaseModel):
    job_id: uuid.UUID
    results: list[ScanResult]


class ScanLogEntry(BaseModel):
    """One admission in an event's scan log: ids, codes and times, no personal data."""

    admission_id: uuid.UUID
    ticket_code: str
    admitted_at: UtcDateTime
    scanned_at: UtcDateTime | None = None
    method: str
    admitted_by: uuid.UUID
    scan_job_id: uuid.UUID | None = None


class VolunteerInviteCreated(BaseModel):
    """A volunteer link for one job. Ids, times and the link only; no volunteer data."""

    invite_id: uuid.UUID
    job_id: uuid.UUID
    listing_id: uuid.UUID
    invite_link: str = Field(
        description="Opens Scan on the volunteer's phone; the secret is in the "
        "fragment, so it never reaches a server log. Shown once."
    )
    invite_token: str = Field(
        description="The link secret, shown once and kept only as a hash."
    )
    open_by: UtcDateTime = Field(description="The link must be opened by this time.")
    access_until: UtcDateTime = Field(
        description="The bound device stops working at this time (event end plus "
        "a short grace), or sooner if the link is revoked."
    )


class VolunteerInviteSummary(BaseModel):
    """One volunteer link, as the organiser lists it. Never the secret or its hash."""

    invite_id: uuid.UUID
    job_id: uuid.UUID
    created_at: UtcDateTime
    bound: bool = Field(description="True once a phone has opened the link.")
    open_by: UtcDateTime = Field(description="An unopened link ends at this time.")
    access_until: UtcDateTime
    revoked: bool


class VolunteerInviteList(BaseModel):
    open_job_id: uuid.UUID | None = Field(
        description="The event's current open Scan job, if any: new links go on it."
    )
    can_invite: bool = Field(
        description="False once the event is over (its end plus the grace): no new "
        "link or job can be made."
    )
    invites: list[VolunteerInviteSummary]


class VolunteerInviteRevoked(BaseModel):
    invite_id: uuid.UUID
    revoked: bool


class VolunteerSession(BaseModel):
    """What a volunteer's phone needs to scan: the job, its key and the end time."""

    job_id: uuid.UUID
    listing_id: uuid.UUID
    event_title: str
    access_until: UtcDateTime
    verification_key: str = Field(
        description="This job's own HMAC key, unpadded URL-safe base64."
    )
    token_format: ScanTokenFormat


class GuestSearchRequest(BaseModel):
    query: str = Field(min_length=1, max_length=80)


class GuestSearchResult(BaseModel):
    """One guest a volunteer found by name: a short name, the ticket code and its
    signed token (under the volunteer's own key), and whether it is admitted. No
    phone, email, tier or order."""

    name: str = Field(description="First name and last initial, e.g. 'Ann B.'")
    code: str
    token: str
    admitted: bool


class GuestSearchResponse(BaseModel):
    results: list[GuestSearchResult]
    truncated: bool = Field(
        description="More guests matched than are shown; type more of the name."
    )
