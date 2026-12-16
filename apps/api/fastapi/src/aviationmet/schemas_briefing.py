"""Bodies of the briefing record and the SIGMET coordination log (#4103)."""

import uuid

from pydantic import Field, field_validator

from src.models import BaseModel, UtcDateTime

from .models import BriefingChannel, BriefingRecipient, CoordinationDirection
from .schemas import _ICAO


def _icao(value: str | None) -> str | None:
    if value is None:
        return None
    value = value.upper()
    if not _ICAO.match(value):
        raise ValueError("Use a four-letter ICAO location indicator")
    return value


class BriefingCreate(BaseModel):
    recipient_type: BriefingRecipient
    recipient_name: str = Field(min_length=1, max_length=120)
    aerodrome: str | None = Field(default=None, min_length=4, max_length=4)
    channel: BriefingChannel
    briefed_at: UtcDateTime = Field(
        description="When the briefing was given; not in the future"
    )
    summary: str = Field(min_length=1, max_length=4000)

    _aerodrome = field_validator("aerodrome")(_icao)


class BriefingPublic(BaseModel):
    id: str
    recipient_type: BriefingRecipient
    recipient_name: str
    aerodrome: str | None
    channel: BriefingChannel
    briefed_at: UtcDateTime
    summary: str
    briefed_by: uuid.UUID
    retain_until: UtcDateTime
    created_at: UtcDateTime


class BriefingPage(BaseModel):
    data: list[BriefingPublic]
    count: int
    page: int
    size: int
    total_pages: int


class CoordinationCreate(BaseModel):
    fir: str = Field(
        min_length=4, max_length=4, description="ICAO indicator of the FIR"
    )
    sigmet_ref: str = Field(min_length=1, max_length=40)
    counterpart: str = Field(min_length=1, max_length=120)
    direction: CoordinationDirection
    channel: BriefingChannel
    coordinated_at: UtcDateTime = Field(description="Not in the future")
    note: str = Field(min_length=1, max_length=4000)

    @field_validator("fir")
    @classmethod
    def _fir(cls, value: str) -> str:
        found = _icao(value)
        assert found is not None
        return found


class CoordinationPublic(BaseModel):
    id: str
    fir: str
    sigmet_ref: str
    counterpart: str
    direction: CoordinationDirection
    channel: BriefingChannel
    coordinated_at: UtcDateTime
    note: str
    logged_by: uuid.UUID
    retain_until: UtcDateTime
    created_at: UtcDateTime


class CoordinationPage(BaseModel):
    data: list[CoordinationPublic]
    count: int
    page: int
    size: int
    total_pages: int
