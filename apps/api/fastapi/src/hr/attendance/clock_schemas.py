import uuid
from datetime import date
from typing import Literal

from pydantic import Field, RootModel

from src.exceptions import AppException
from src.models import ApiError, BaseModel, UtcDateTime

from .models import ClockPunchKind, ClockPunchStatus
from .schemas import AttendanceShiftPublic

ClockConflictCode = Literal[
    "no_rostered_shift",
    "key_used_at_other_clock_point",
    "clocked_elsewhere_recently",
    "clock_punch_conflict",
]
CLOCK_NO_SHIFT: ClockConflictCode = "no_rostered_shift"
CLOCK_KEY_OTHER_POINT: ClockConflictCode = "key_used_at_other_clock_point"
CLOCK_ELSEWHERE_RECENTLY: ClockConflictCode = "clocked_elsewhere_recently"
CLOCK_PUNCH_CONFLICT: ClockConflictCode = "clock_punch_conflict"


class ClockConflictBody(ApiError):
    """A 409 from the clock route: the readable ``detail`` plus a stable code."""

    code: ClockConflictCode = Field(
        description="Stable reason. Match on this, never on detail."
    )


class ClockConflict(AppException):
    """A refused punch (409) that carries a stable machine code beside ``detail``."""

    def __init__(self, message: str, code: ClockConflictCode) -> None:
        super().__init__(message, 409)
        self.extra["code"] = code


class ClockSiteCreate(BaseModel):
    department_id: str
    name: str = Field(min_length=1, max_length=120)


class ClockSitePublic(BaseModel):
    id: uuid.UUID
    department_id: str
    name: str
    is_active: bool
    created_at: UtcDateTime


class ClockSitesPublic(BaseModel):
    data: list[ClockSitePublic]
    count: int


class ClockSiteIssued(ClockSitePublic):
    """Returned only when a site is created or its token rotated."""

    token: str


class ClockSiteActive(BaseModel):
    is_active: bool


class ClockRequest(BaseModel):
    token: str = Field(min_length=8, max_length=200)
    # Optional offline-outbox fields (#3309). The same key from the same user
    # answers with the original result and ``duplicate=true``, never a second punch.
    idempotency_key: str | None = Field(
        default=None, min_length=8, max_length=100, pattern=r"^[A-Za-z0-9._:-]+$"
    )
    # The phone's clock, stored as evidence only. The punch time is the server's.
    device_time: UtcDateTime | None = None
    # Location accuracy in metres at the punch; never a location.
    location_accuracy_m: float | None = Field(default=None, ge=0, le=100000)


class ClockPunchPublic(BaseModel):
    id: uuid.UUID
    user_id: uuid.UUID
    department_id: str
    roster_assignment_id: uuid.UUID
    kind: ClockPunchKind
    punched_at: UtcDateTime
    status: ClockPunchStatus
    reviewed_by_user_id: uuid.UUID | None = None
    reviewed_at: UtcDateTime | None = None
    review_note: str | None = None


class ClockPunchPendingPublic(ClockPunchPublic):
    # The punch's organisation, for lists that show one organisation at a time.
    organisation_id: str | None = None
    employee_name: str
    site_name: str
    shift_date: date
    shift_code: str


class ClockPunchesPublic(BaseModel):
    data: list[ClockPunchPendingPublic]
    count: int


class ClockPunchApprove(BaseModel):
    note: str | None = Field(default=None, max_length=500)


class ClockPunchReject(BaseModel):
    reason: str = Field(min_length=1, max_length=500)


class ClockResult(BaseModel):
    action: Literal["ARRIVED", "DEPARTED"]
    site_name: str
    # The punch is PENDING until a supervisor approves it; only then is it
    # attendance. ``attendance`` is a provisional, unsaved view of the shift
    # (attendance_id is null) and counts for nothing until approval.
    attendance: AttendanceShiftPublic
    punch: ClockPunchPublic
    # Whole minutes versus the rostered shift; 0 when on time. Not stored and not
    # used for pay, overtime policy or discipline.
    late_minutes: int = 0
    early_departure_minutes: int = 0
    overtime_minutes: int = 0
    # True when this answer repeats an earlier punch with the same idempotency key.
    duplicate: bool = False


class ClockPunchApproveBody(RootModel[ClockPunchApprove | None]):
    """Optional approval note. An absent body and null are both accepted."""
