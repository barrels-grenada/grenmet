"""Printix API shapes. Every name carries the ``Printix`` prefix (unique in OpenAPI).

Barcode values are never returned to administrators: a ticket's barcode is the
credential that admits it, so it leaves the server only in an import upload.
"""

import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Literal, Self

from pydantic import AwareDatetime, EmailStr, Field, field_validator, model_validator

from src.auth.constants import SCANNER_APP_NAME
from src.auth.onboarding_schemas import AdminReasonText
from src.models import ApiError, BaseModel, UtcDateTime
from src.organisations.models import MembershipRole

from . import constants
from .onboarding import TicketingAccess

EventName = Field(min_length=1, max_length=constants.EVENT_NAME_MAX_LENGTH)
Gate = Field(min_length=1, max_length=constants.GATE_MAX_LENGTH)


class TicketingEventCreate(BaseModel):
    name: str = EventName
    event_date: date
    closes_at: AwareDatetime = Field(
        description="When the event closes at the gate. Sent with a timezone."
    )

    organisation_id: str | None = Field(
        default=None,
        max_length=100,
        description=(
            "The organisation that owns the event. Omit it for an event only "
            "administrators see; organisers see an event once it has their organisation."
        ),
    )

    @model_validator(mode="after")
    def _closes_on_or_after_the_event_date(self) -> TicketingEventCreate:
        if self.closes_at.date() < self.event_date:
            raise ValueError("closes_at must not be before the event date")
        return self


class TicketingOrgEventCreate(BaseModel):
    """An organiser's new event. The organisation is the caller's, never sent."""

    name: str = EventName
    event_date: date
    closes_at: AwareDatetime = Field(
        description="When the event closes at the gate. Sent with a timezone."
    )

    @model_validator(mode="after")
    def _within_organiser_bounds(self) -> TicketingOrgEventCreate:
        # Dates are compared as the admin schema compares them: the date of closes_at
        # as sent, against the event date.
        if self.closes_at.date() < self.event_date:
            raise ValueError("closes_at must not be before the event date")
        latest_event = datetime.now(UTC).date() + timedelta(
            days=constants.ORGANISER_EVENT_MAX_AHEAD_DAYS
        )
        if self.event_date > latest_event:
            raise ValueError("event_date must be no more than a year ahead")
        latest_close = self.event_date + timedelta(
            days=constants.ORGANISER_CLOSE_MAX_AFTER_DATE_DAYS
        )
        if self.closes_at.date() > latest_close:
            raise ValueError(
                "closes_at must be no more than 7 days after the event date"
            )
        return self


class TicketingEventOrganisationUpdate(BaseModel):
    organisation_id: str | None = Field(
        max_length=100,
        description="The owning organisation, or null to take the event away from every organisation.",
    )


class TicketingEventPublic(BaseModel):
    id: uuid.UUID
    name: str
    event_date: date
    closes_at: UtcDateTime
    status: constants.TicketingEventStatus
    created_at: UtcDateTime
    organisation_id: str | None = None


class TicketingOrganiserOrganisation(BaseModel):
    """An organisation the signed-in person may run Scanner organiser routes for."""

    id: str
    name: str
    can_manage_events: bool = Field(
        description="Holds ticketing.events.manage: may set up events and read them."
    )
    can_manage_gates: bool = Field(
        description="Holds ticketing.gates.manage: may make gate codes and read the summary."
    )


class TicketingEventPage(BaseModel):
    items: list[TicketingEventPublic]
    total: int
    page: int
    size: int


class TicketingTicketPublic(BaseModel):
    id: uuid.UUID
    printed_number: str
    status: constants.TicketingTicketStatus
    admitted_at: UtcDateTime | None = None
    admitted_gate: str | None = None


class TicketingTicketPage(BaseModel):
    items: list[TicketingTicketPublic]
    total: int
    page: int
    size: int


class TicketingImportIssue(BaseModel):
    line: int = Field(description="Line of the uploaded file (the header is line 1).")
    message: str


class TicketingImportReport(BaseModel):
    dry_run: bool
    applied: bool = Field(
        description="True only when every row was written. A file with any error writes nothing."
    )
    rows: int = Field(description="Data rows read from the file, blank lines excluded.")
    to_add: int = Field(description="Rows that a clean apply would write.")
    errors: list[TicketingImportIssue]
    errors_truncated: bool = Field(
        description=f"True when more than {constants.MAX_REPORTED_ERRORS} problems were found."
    )
    warnings: list[str] = Field(
        description="Checks that do not block the import but need the operator's attention."
    )
    short_barcodes: int = Field(
        default=0,
        description=(
            "Tickets on the event once this file is in (tickets already there plus this "
            "file's rows) whose barcode is shorter than "
            f"{constants.OFFLINE_MIN_BARCODE_LENGTH} characters. Offline scanning stays off "
            "for the event while this is above zero."
        ),
    )
    barcode_equals_number: int = Field(
        default=0,
        description=(
            "Tickets on the event once this file is in (tickets already there plus this "
            "file's rows) whose barcode equals their printed number, including barcodes "
            "defaulted from the number. Offline scanning stays off for the event while "
            "this is above zero."
        ),
    )


class TicketingPairingCreate(BaseModel):
    gate: str = Gate
    expires_at: AwareDatetime | None = Field(
        default=None,
        description="Defaults to six hours after the event closes. At most a day after close.",
    )
    allow_typed_numbers: bool = Field(
        default=False,
        description=(
            "Off by default: only an exact barcode admits. On, a typed printed number "
            "admits too, under a lower cap (20 a minute)."
        ),
    )


class TicketingPairingPublic(BaseModel):
    id: uuid.UUID
    gate: str
    created_at: UtcDateTime
    expires_at: UtcDateTime
    revoked_at: UtcDateTime | None = None
    allow_typed_numbers: bool = False


class TicketingPairingCreated(TicketingPairingPublic):
    secret: str = Field(
        description="Shown once. Put it in the pairing QR code; it is never returned again."
    )


class TicketingGateCount(BaseModel):
    gate: str
    admitted: int


class TicketingEventSummary(BaseModel):
    event: TicketingEventPublic
    issued: int = Field(description="Valid and void tickets imported.")
    void: int
    admitted: int
    not_yet_in: int = Field(description="Valid tickets not yet admitted.")
    duplicates_refused: int = Field(
        description="Live scans of an already admitted ticket, refused."
    )
    offline_conflicts: int = Field(
        default=0,
        description=(
            "Offline admissions that the server could not record when the phone "
            "synced: the ticket was already admitted elsewhere, void, unknown or "
            "the event had closed. The person was let in at the gate."
        ),
    )
    admitted_by_gate: list[TicketingGateCount]


class TicketingScanRequest(BaseModel):
    value: str = Field(
        min_length=1,
        max_length=constants.SCAN_VALUE_MAX,
        pattern=rf"^[^{constants.CONTROL_CHARACTER_PATTERN[1:-1]}]*$",
        description=(
            "The barcode value, or a typed printed number. Control characters are refused."
        ),
    )


class TicketingScanResult(BaseModel):
    outcome: constants.TicketingScanOutcome
    printed_number: str | None = Field(
        default=None,
        description="Set when the value matched a ticket on this event.",
    )
    admitted_at: UtcDateTime | None = Field(
        default=None,
        description="For admitted, the time of this admission. For already_admitted, the first one.",
    )
    admitted_gate: str | None = Field(
        default=None,
        description="The gate of the admission named in admitted_at.",
    )


# --- Offline scanning ---------------------------------------------------------


class TicketingOfflineTicket(BaseModel):
    barcode_hash: str = Field(
        description=(
            "HMAC-SHA256 of the barcode value with the list's hash_key, hex, cut to "
            f"{constants.OFFLINE_HASH_HEX_LENGTH} characters. The barcode itself is "
            "never sent."
        )
    )
    printed_number: str
    state: constants.TicketingOfflineTicketState
    admitted_at: UtcDateTime | None = Field(
        default=None, description="For admitted, the first admission's time."
    )
    admitted_gate: str | None = Field(
        default=None, description="For admitted, the first admission's gate."
    )


class TicketingOfflineList(BaseModel):
    event: TicketingEventPublic
    generated_at: UtcDateTime = Field(
        description="When the server built this list. Admissions after it are not in it."
    )
    hash_key: str = Field(
        description=(
            "The key for barcode_hash, unique to this pairing. The phone hashes a "
            "scanned value (trimmed) with it to look the ticket up offline."
        )
    )
    tickets: list[TicketingOfflineTicket]


ScanValue = Annotated[
    str,
    Field(
        min_length=1,
        max_length=constants.SCAN_VALUE_MAX,
        pattern=rf"^[^{constants.CONTROL_CHARACTER_PATTERN[1:-1]}]*$",
        description="The scanned barcode value. Control characters are refused.",
    ),
]


class TicketingOfflineAdmission(BaseModel):
    client_ref: uuid.UUID = Field(
        description=(
            "The phone's reference for this queued admission. A retry with the same "
            "reference gets the first answer back and is not scanned again."
        )
    )
    value: ScanValue
    scanned_at: AwareDatetime = Field(
        description=(
            "When the phone admitted the ticket offline, between 2020-01-01 UTC and a "
            "day after the server's time (else 422). Kept between the pairing's "
            "creation and the time of the sync."
        )
    )

    @field_validator("scanned_at")
    @classmethod
    def _within_bounds(cls, value: datetime) -> datetime:
        # Compared, not converted: converting a year-1 time with an offset to UTC overflows.
        latest = datetime.now(UTC) + constants.OFFLINE_SCANNED_AT_MAX_AHEAD
        if not constants.OFFLINE_SCANNED_AT_EARLIEST <= value <= latest:
            raise ValueError(
                "scanned_at must be between 2020-01-01 UTC and a day ahead"
            )
        return value


class TicketingOfflineSyncRequest(BaseModel):
    admissions: list[TicketingOfflineAdmission] = Field(
        min_length=1, max_length=constants.OFFLINE_SYNC_BATCH_MAX
    )

    @model_validator(mode="after")
    def _references_are_unique(self) -> TicketingOfflineSyncRequest:
        refs = [admission.client_ref for admission in self.admissions]
        if len(set(refs)) != len(refs):
            raise ValueError("each client_ref may appear once in a batch")
        return self


class TicketingOfflineAdmissionResult(TicketingScanResult):
    client_ref: uuid.UUID


class TicketingOfflineSyncResult(BaseModel):
    results: list[TicketingOfflineAdmissionResult] = Field(
        description=(
            "One answer per admission the server handled, in the order sent. Anything "
            "other than admitted is a conflict: the person was let in offline, but the "
            "server did not record this admission."
        )
    )
    deferred: int = Field(
        description=(
            "Admissions at the end of the batch that were not handled, because too "
            "many unknown values were sent in the last minute. Keep them and send "
            "them again after retry_after_seconds."
        )
    )
    retry_after_seconds: int | None = None


class TicketingOfflineUnavailableBody(ApiError):
    """A 409 that refuses offline mode for an event with weak barcodes."""

    code: Literal["offline_not_available"] = Field(
        description="Stable code. Offline mode is off for this event; use the live scanner."
    )


class TicketingMemberAccess(BaseModel):
    """One member of an organisation and what they can do in Scanner."""

    membership_id: str
    user_id: uuid.UUID
    email: str
    full_name: str
    role: MembershipRole
    access: TicketingAccess = Field(
        description=(
            f"The {SCANNER_APP_NAME} bundle the member holds: none, gate_lead or organiser. "
            f"Owners and admins hold every {SCANNER_APP_NAME} permission through their role and "
            "show none here; see full_access."
        )
    )
    full_access: bool = Field(
        description=f"True for owners and admins, who need no {SCANNER_APP_NAME} bundle."
    )
    can_sign_in: bool = Field(
        description=f"True when the account may sign in to the {SCANNER_APP_NAME} app now."
    )


class TicketingMemberAccessPage(BaseModel):
    data: list[TicketingMemberAccess]
    count: int
    page: int
    size: int
    entitled: bool = Field(
        description=f"Whether the organisation has the {SCANNER_APP_NAME} app turned on."
    )


class TicketingMemberAccessUpdate(BaseModel):
    access: TicketingAccess
    reason: AdminReasonText


class TicketingMemberAdd(BaseModel):
    """Add an existing account to the organisation with a Scanner access."""

    user_id: uuid.UUID | None = None
    email: EmailStr | None = None
    access: TicketingAccess
    reason: AdminReasonText

    @model_validator(mode="after")
    def _exactly_one_target(self) -> Self:
        if (self.user_id is None) == (self.email is None):
            raise ValueError("give exactly one of user_id or email")
        return self


# --- Organiser dashboard (live analytics and the after-event report) ----------------


class TicketingArrivalBucket(BaseModel):
    starts_at: UtcDateTime = Field(
        description="Start of a five-minute period, on the Grenada clock (quarter-hour aligned)."
    )
    admitted: int = Field(description="People let in during these five minutes.")


class TicketingBusyPeriod(BaseModel):
    starts_at: UtcDateTime
    minutes: int = Field(description="Length of the period: 5 or 15.")
    admitted: int


class TicketingGatePhone(BaseModel):
    id: uuid.UUID = Field(description="The gate code (pairing) this phone scans with.")
    last_scan_at: UtcDateTime | None = Field(
        default=None,
        description=(
            "When this phone last scanned at the gate (the phone's own time for a "
            "scan made offline). Empty if it has never scanned."
        ),
    )
    active: bool = Field(
        description="True while its gate code is neither cancelled nor past its expiry."
    )


class TicketingGateAnalytics(BaseModel):
    gate: str
    admitted: int
    refused: int = Field(description="Scans that did not admit anyone.")
    scans: int = Field(description="Admitted plus refused.")
    typed_scans: int = Field(description="Scans made by typing a printed number.")
    typed_share: float | None = Field(
        default=None,
        description="Typed scans divided by scans, 0 to 1. Empty when the gate has no scans.",
    )
    admitted_share: float | None = Field(
        default=None,
        description="This gate's share of everyone let in, 0 to 1. Empty when nobody is in.",
    )
    last_scan_at: UtcDateTime | None = Field(
        default=None, description="The most recent scan of any phone at this gate."
    )
    phones: list[TicketingGatePhone]


class TicketingRefusalCount(BaseModel):
    reason: Literal["already_admitted", "void", "unknown", "event_closed"] = Field(
        description=(
            "unknown also covers a barcode from another event and a typed number "
            "that is switched off for the gate: the scanner never tells them apart."
        )
    )
    count: int


class TicketingOfflineAnalytics(BaseModel):
    synced_late: int = Field(
        description="Admissions made without a connection and sent to the server later."
    )
    conflicts: int = Field(
        description=(
            "Offline scans the server could not record as an admission: the ticket was "
            "already in, void, unknown or the event had closed."
        )
    )
    longest_delay_seconds: int | None = Field(
        default=None,
        description="The longest wait between an offline admission and its sync.",
    )


class TicketingEventAnalytics(BaseModel):
    event: TicketingEventPublic
    generated_at: UtcDateTime
    timezone: str = Field(description="The clock all buckets follow: America/Grenada.")
    issued: int
    void: int
    admitted: int
    not_yet_in: int = Field(description="Valid tickets not yet admitted.")
    no_show_rate: float | None = Field(
        default=None,
        description=(
            "Valid tickets never admitted divided by valid tickets, 0 to 1. While the "
            "event is open it is the share not in yet. Empty when there are no valid tickets."
        ),
    )
    first_admission_at: UtcDateTime | None = None
    last_admission_at: UtcDateTime | None = None
    admitted_last_10_minutes: int
    entry_rate_per_minute: float = Field(
        description="Admissions in the last ten minutes divided by ten."
    )
    arrivals: list[TicketingArrivalBucket] = Field(
        description=(
            "Admissions per five minutes from the first admission, empty periods "
            "included, at most the latest 288 (24 hours)."
        )
    )
    busiest_5_minutes: TicketingBusyPeriod | None = None
    busiest_15_minutes: TicketingBusyPeriod | None = None
    gates: list[TicketingGateAnalytics]
    refusals: list[TicketingRefusalCount]
    offline: TicketingOfflineAnalytics


class TicketingScanItem(BaseModel):
    id: uuid.UUID = Field(
        description="The scan's own id, for listing. Not the barcode."
    )
    scanned_at: UtcDateTime = Field(
        description="When the scan happened at the gate (the phone's time for an offline scan)."
    )
    gate: str
    printed_number: str | None = Field(
        default=None,
        description="Empty when the value matched no ticket. The scanned barcode is never returned.",
    )
    outcome: constants.TicketingScanOutcome
    typed: bool = Field(
        description="True when a printed number was typed, not scanned."
    )
    offline: bool = Field(
        description="True when the scan was made offline and synced later."
    )


class TicketingScanPage(BaseModel):
    items: list[TicketingScanItem]
    total: int
    page: int
    size: int


class TicketingScanExportPublic(BaseModel):
    """A scans export built in the background (#3061)."""

    id: uuid.UUID
    event_id: uuid.UUID
    status: constants.TicketingScanExportStatus = Field(
        description=(
            "queued and building: wait and ask again. ready: download_url is set. "
            "failed: see failure, then ask for a new export. expired: the file is gone."
        )
    )
    failure: constants.TicketingScanExportFailure | None = Field(
        default=None, description="Why a failed export failed."
    )
    requested_at: UtcDateTime
    row_count: int | None = Field(
        default=None, description="Scans in the file, once it is ready."
    )
    expires_at: UtcDateTime | None = Field(
        default=None, description="When the stored file stops being offered."
    )
    download_url: str | None = Field(
        default=None,
        description=(
            "A link to the CSV, only while the export is ready. It stops working "
            "after download_url_expires_in seconds: ask again for a new one."
        ),
    )
    download_url_expires_in: int | None = Field(
        default=None, description="Seconds the link works for."
    )
