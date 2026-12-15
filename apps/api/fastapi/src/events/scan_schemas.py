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
