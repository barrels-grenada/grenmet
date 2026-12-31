from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, Field, StringConstraints, field_validator

from src.janitorial.ids import RowId
from src.models import BaseModel, UtcDateTime


def _zoned(value: datetime | None) -> datetime | None:
    if value is not None and value.tzinfo is None:
        raise ValueError("scannedAt needs a time zone offset")
    return value


class CleanerArea(BaseModel):
    id: int
    code: str
    name: str
    buildingId: int
    # When this shift's next round is due, from the area's plan; null without one.
    dueAt: UtcDateTime | None = None


class CleanerShift(BaseModel):
    id: UUID
    workDate: date
    shiftName: str
    # HH:MM; a shift ending before it starts runs past midnight.
    startsAt: str
    endsAt: str
    zoneId: int
    zoneName: str
    note: str | None
    areas: list[CleanerArea]


class VisitStart(BaseModel):
    # The signed value printed on the area's QR label. Time is never accepted
    # from the client: the server clock is the record.
    qrToken: Annotated[str, Field(max_length=100)]
    # A retry with the same key and the same label answers with the first visit
    # (the phone's outbox sends a start once, even when the reply is lost).
    idempotencyKey: Annotated[
        str | None,
        Field(
            default=None, min_length=8, max_length=100, pattern=r"^[A-Za-z0-9._:-]+$"
        ),
    ]
    # Send only for a scan that waited for signal: when the label was read. It
    # chooses the shift; the visit's times are still the server's.
    scannedAt: Annotated[UtcDateTime | None, AfterValidator(_zoned)] = None


class ProofPhoto(BaseModel):
    id: UUID
    # The storage upload. A cleaner sees this id, not the image. The contractor's
    # organisation reads it with GET /storage/files/{fileId} (janitorial.photos.read);
    # a building supervisor uses the problem's photo link route (a short-lived
    # signed link, never a public URL).
    fileId: UUID
    organisationId: str
    createdAt: UtcDateTime


class CleanerVisit(BaseModel):
    id: UUID
    areaId: int
    areaCode: str
    areaName: str
    shiftAssignmentId: UUID
    startedAt: UtcDateTime
    completedAt: UtcDateTime | None


class ClockInRequest(BaseModel):
    # A retry with the same key answers with the original record. The phone's
    # clock is stored as evidence only; the clock-in time is the server's.
    idempotencyKey: Annotated[
        str | None,
        Field(
            default=None, min_length=8, max_length=100, pattern=r"^[A-Za-z0-9._:-]+$"
        ),
    ]
    deviceTime: UtcDateTime | None = None

    @field_validator("deviceTime")
    @classmethod
    def _device_time_near_now(cls, value: datetime | None) -> datetime | None:
        # Evidence only, but a year-1 or year-9999 value must be a 422, not a 503,
        # and a value with no offset must be a 422, not a 500.
        if value is not None and value.tzinfo is None:
            raise ValueError("deviceTime needs a time zone offset")
        if value is not None and abs(value - datetime.now(UTC)) > timedelta(days=1):
            raise ValueError("deviceTime must be within a day of the server's time")
        return value


class CleanerClockIn(BaseModel):
    id: UUID
    shiftAssignmentId: UUID
    clockedInAt: UtcDateTime
    # True when this call returned an earlier clock-in instead of making one.
    duplicate: bool


class AreaQr(BaseModel):
    areaId: int
    areaCode: str
    # Signed value for the label; the path is what the QR code opens.
    token: str
    path: str


ProblemCategory = Literal[
    "spill",
    "broken_fixture",
    "supplies_empty",
    "odour",
    "pests",
    "safety_hazard",
    "other",
]
ProblemStatus = Literal["open", "resolved"]


def _no_nul(value: str) -> str:
    # PostgreSQL text cannot hold NUL; refuse it here instead of failing at insert.
    if "\x00" in value:
        raise ValueError("Must not contain NUL characters")
    return value


# Stripped before the length rules apply, so a blank text is a 422, never a database
# check failure.
Description = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=1000),
    AfterValidator(_no_nul),
]
# May be left out: the category already says what is wrong.
OptionalDescription = Annotated[
    str,
    StringConstraints(strip_whitespace=True, max_length=1000),
    AfterValidator(_no_nul),
]
Note = Annotated[
    str,
    StringConstraints(strip_whitespace=True, max_length=500),
    AfterValidator(_no_nul),
]


class ProblemCreate(BaseModel):
    areaId: RowId
    category: ProblemCategory
    description: OptionalDescription = ""
    # Send only for a report that waited for signal: when it was made, as for a visit.
    scannedAt: Annotated[UtcDateTime | None, AfterValidator(_zoned)] = None
    # A retry with the same key answers with the original report (the phone's
    # outbox sends a report once, even when the reply is lost).
    idempotencyKey: Annotated[
        str | None,
        Field(
            default=None, min_length=8, max_length=100, pattern=r"^[A-Za-z0-9._:-]+$"
        ),
    ]


class PublicProblemCreate(BaseModel):
    # The signed value on the area's QR label identifies the area; no name,
    # phone or email is asked for.
    qrToken: Annotated[str, Field(max_length=100)]
    category: ProblemCategory
    description: Description
    turnstileToken: Annotated[str | None, Field(max_length=2048)] = None


class PublicProblemAccepted(BaseModel):
    received: bool


class ProblemResolve(BaseModel):
    note: Note | None = None


class PhotoLink(BaseModel):
    url: str
    expiresIn: int


class PhotoAttach(BaseModel):
    fileId: UUID


class PhotoUploadSetup(BaseModel):
    ready: bool
    # Send as X-Organisation when uploading with purpose janitorial-photo.
    organisationId: str | None


class CleanerProblem(BaseModel):
    id: UUID
    areaId: int
    areaCode: str
    areaName: str
    category: ProblemCategory
    description: str
    status: ProblemStatus
    reportedAt: UtcDateTime
    resolvedAt: UtcDateTime | None
    # The supervisor who took the report on, and since when; both null until one does.
    handledBy: str | None = None
    handledSince: UtcDateTime | None = None
    # Who sorted it (resolvedAt says when).
    resolvedBy: str | None = None
    # Set when the report waited for signal: when it was made. reportedAt is when
    # the server got it.
    scannedAt: UtcDateTime | None = None
    photos: list[ProofPhoto]


class SupervisorProblem(CleanerProblem):
    # For supervisors only: the cleaner's view never carries it.
    resolutionNote: str | None
    # Compared with the requesting supervisor's account instead of a display name.
    handledByMe: bool | None = None
    buildingId: int
    source: Literal["cleaner", "public"]
    reporterStaffId: UUID | None
