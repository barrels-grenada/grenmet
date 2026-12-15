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
