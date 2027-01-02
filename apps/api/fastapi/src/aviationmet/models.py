"""Aviation met tables (ADR-0079, main database, ``aviationmet`` schema).

``warning`` is one aerodrome or wind-shear warning as structured data;
``transmission`` is the log of each send. User ids carry no foreign key.
Datetimes are naive UTC.
"""

import secrets
import uuid
from datetime import date, datetime
from enum import Enum
from typing import Any

import sqlalchemy as sa
from sqlalchemy import ForeignKey, String, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from src.orm import Base
from src.utils.datetime import utc_now

SCHEMA = "aviationmet"


class WarningKind(str, Enum):
    AERODROME = "aerodrome"
    WIND_SHEAR = "wind_shear"


class WarningStatus(str, Enum):
    DRAFT = "draft"
    CHECKED = "checked"
    ISSUED = "issued"
    CANCELLED = "cancelled"
    EXPIRED = "expired"
    #: Replaced by an amendment that was issued after it.
    SUPERSEDED = "superseded"
    #: A draft its drafter set aside before it was checked or issued.
    DISCARDED = "discarded"


class Phenomenon(str, Enum):
    """Aerodrome warning phenomena (Annex 3 Appendix 6, local agreement) and the
    one a wind-shear warning is about."""

    THUNDERSTORM = "thunderstorm"
    HAIL = "hail"
    HEAVY_RAIN = "heavy_rain"
    TROPICAL_CYCLONE = "tropical_cyclone"
    STRONG_SURFACE_WIND = "strong_surface_wind"
    GUSTS = "gusts"
    SQUALL = "squall"
    SANDSTORM = "sandstorm"
    DUSTSTORM = "duststorm"
    FREEZING_PRECIPITATION = "freezing_precipitation"
    SNOW = "snow"
    FROST = "frost"
    WIND_SHEAR = "wind_shear"


class Trend(str, Enum):
    INTENSIFYING = "intensifying"
    WEAKENING = "weakening"
    NO_CHANGE = "no_change"


class TransmissionChannel(str, Enum):
    OPS_FEED = "ops_feed"
    AFTN = "aftn"
    EMAIL = "email"


class TransmissionAction(str, Enum):
    ISSUE = "issue"
    CANCEL = "cancel"


class TransmissionResult(str, Enum):
    QUEUED = "queued"
    SENT = "sent"
    FAILED = "failed"


def _values(enum: type[Enum]) -> str:
    return ", ".join(f"'{member.value}'" for member in enum)


def new_warning_id() -> str:
    return f"avw_{secrets.token_hex(8)}"


def new_transmission_id() -> str:
    return f"avt_{secrets.token_hex(8)}"


class AviationWarning(Base):
    __tablename__ = "warning"
    __table_args__ = (
        sa.CheckConstraint(f"kind IN ({_values(WarningKind)})", name="kind"),
        sa.CheckConstraint(f"status IN ({_values(WarningStatus)})", name="status"),
        sa.CheckConstraint(f"phenomenon IN ({_values(Phenomenon)})", name="phenomenon"),
        sa.CheckConstraint(f"trend IN ({_values(Trend)})", name="trend"),
        sa.CheckConstraint("char_length(aerodrome) = 4", name="aerodrome"),
        sa.CheckConstraint("valid_to > valid_from", name="validity"),
        sa.CheckConstraint(
            "(kind = 'wind_shear') = (phenomenon = 'wind_shear')",
            name="kind_phenomenon",
        ),
        sa.CheckConstraint(
            "status <> 'draft' OR (checked_by IS NULL AND issued_by IS NULL)",
            name="draft_unsigned",
        ),
        sa.UniqueConstraint(
            "organisation_id",
            "aerodrome",
            "kind",
            "issue_day",
            "sequence",
            name="warning_sequence",
        ),
        sa.CheckConstraint(
            "supersedes_id IS NULL OR supersedes_id <> id", name="supersedes_other"
        ),
        sa.Index("warning_organisation_status_idx", "organisation_id", "status"),
        # The foreign key's own lookup: the open-amendment index below is partial.
        sa.Index("warning_supersedes_id_idx", "supersedes_id"),
        # One open amendment (a draft or checked warning) per issued warning.
        sa.Index(
            "warning_one_open_amendment",
            "supersedes_id",
            unique=True,
            postgresql_where=sa.text("status IN ('draft', 'checked')"),
        ),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(100), primary_key=True, default=new_warning_id
    )
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="RESTRICT")
    )
    kind: Mapped[str] = mapped_column(String(20))
    #: ICAO location indicator, upper case (``TGPY``).
    aerodrome: Mapped[str] = mapped_column(String(4))
    phenomenon: Mapped[str] = mapped_column(String(30))
    #: ``observed`` is true for a phenomenon seen, false for one forecast.
    observed: Mapped[bool] = mapped_column(default=False)
    trend: Mapped[str] = mapped_column(String(20), default=Trend.NO_CHANGE.value)
    wind_speed_kt: Mapped[int | None]
    gust_kt: Mapped[int | None]
    wind_direction_deg: Mapped[int | None]
    runway: Mapped[str | None] = mapped_column(String(10))
    remarks: Mapped[str | None] = mapped_column(String(300))
    valid_from: Mapped[datetime]
    valid_to: Mapped[datetime]
    status: Mapped[str] = mapped_column(String(20), default=WarningStatus.DRAFT.value)
    #: The issued warning this one amends. Issuing this one supersedes that one.
    supersedes_id: Mapped[str | None] = mapped_column(
        String(100), ForeignKey(f"{SCHEMA}.warning.id", ondelete="RESTRICT")
    )
    #: Counts the drafter's edits; a check names the revision it reviewed.
    revision: Mapped[int] = mapped_column(default=1)
    drafted_by: Mapped[uuid.UUID]
    checked_by: Mapped[uuid.UUID | None]
    checked_at: Mapped[datetime | None]
    issued_by: Mapped[uuid.UUID | None]
    issued_at: Mapped[datetime | None]
    #: UTC day of issue and the warning's number that day, per aerodrome and kind.
    issue_day: Mapped[date | None]
    sequence: Mapped[int | None]
    #: The text sent, kept as issued.
    issued_text: Mapped[str | None] = mapped_column(Text)
    #: The cancellation message's own number and text, kept as sent.
    cancel_sequence: Mapped[int | None]
    cancel_text: Mapped[str | None] = mapped_column(Text)
    cancelled_by: Mapped[uuid.UUID | None]
    cancelled_at: Mapped[datetime | None]
    cancel_reason: Mapped[str | None] = mapped_column(String(300))
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now, onupdate=utc_now)


class Transmission(Base):
    """One send of a warning. Insert only: a result changes by a new row. The database
    refuses UPDATE and DELETE (trigger in the migration), and the foreign keys
    restrict, so deleting a warning or organisation cannot erase the log."""

    __tablename__ = "transmission"
    __table_args__ = (
        sa.CheckConstraint(
            f"channel IN ({_values(TransmissionChannel)})", name="channel"
        ),
        sa.CheckConstraint(f"action IN ({_values(TransmissionAction)})", name="action"),
        sa.CheckConstraint(f"result IN ({_values(TransmissionResult)})", name="result"),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(100), primary_key=True, default=new_transmission_id
    )
    warning_id: Mapped[str] = mapped_column(
        String(100), ForeignKey(f"{SCHEMA}.warning.id", ondelete="RESTRICT"), index=True
    )
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="RESTRICT"), index=True
    )
    action: Mapped[str] = mapped_column(String(20))
    channel: Mapped[str] = mapped_column(String(20))
    sent_at: Mapped[datetime] = mapped_column(default=utc_now)
    result: Mapped[str] = mapped_column(String(20))
    detail: Mapped[str | None] = mapped_column(String(300))


class BriefingRecipient(str, Enum):
    PILOT = "pilot"
    AIRLINE = "airline"
    ATC = "atc"
    AIRPORT = "airport"
    OTHER = "other"


class BriefingChannel(str, Enum):
    IN_PERSON = "in_person"
    PHONE = "phone"
    RADIO = "radio"
    EMAIL = "email"


class CoordinationDirection(str, Enum):
    OUTBOUND = "outbound"
    INBOUND = "inbound"


def new_briefing_id() -> str:
    return f"avb_{secrets.token_hex(8)}"


def new_coordination_id() -> str:
    return f"avc_{secrets.token_hex(8)}"


class Briefing(Base):
    """One formal aviation briefing (PANS-MET, GMS-AV-BRIEF): who was briefed, when
    and a summary of what was said. Insert only; the database refuses UPDATE and
    refuses DELETE until ``retain_until`` (two years after the briefing)."""

    __tablename__ = "briefing"
    __table_args__ = (
        sa.CheckConstraint(
            f"recipient_type IN ({_values(BriefingRecipient)})", name="recipient_type"
        ),
        sa.CheckConstraint(f"channel IN ({_values(BriefingChannel)})", name="channel"),
        sa.CheckConstraint(
            "aerodrome IS NULL OR char_length(aerodrome) = 4", name="aerodrome"
        ),
        sa.CheckConstraint("retain_until > briefed_at", name="retention"),
        sa.Index("briefing_organisation_time_idx", "organisation_id", "briefed_at"),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(100), primary_key=True, default=new_briefing_id
    )
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="RESTRICT")
    )
    recipient_type: Mapped[str] = mapped_column(String(20))
    #: Who was briefed (a person or unit name); personal data, GMS-owned.
    recipient_name: Mapped[str] = mapped_column(String(120))
    aerodrome: Mapped[str | None] = mapped_column(String(4))
    channel: Mapped[str] = mapped_column(String(20))
    briefed_at: Mapped[datetime]
    summary: Mapped[str] = mapped_column(Text)
    briefed_by: Mapped[uuid.UUID]
    retain_until: Mapped[datetime]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class SigmetCoordination(Base):
    """One coordination step on a SIGMET (with the ACC, adjacent MWO or the airport).
    Insert only, with the same retention rule as ``briefing``."""

    __tablename__ = "sigmet_coordination"
    __table_args__ = (
        sa.CheckConstraint(
            f"direction IN ({_values(CoordinationDirection)})", name="direction"
        ),
        sa.CheckConstraint(f"channel IN ({_values(BriefingChannel)})", name="channel"),
        sa.CheckConstraint("char_length(fir) = 4", name="fir"),
        sa.CheckConstraint("retain_until > coordinated_at", name="retention"),
        sa.Index(
            "sigmet_coordination_organisation_time_idx",
            "organisation_id",
            "coordinated_at",
        ),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(100), primary_key=True, default=new_coordination_id
    )
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="RESTRICT")
    )
    #: ICAO indicator of the flight information region (``TTZP``).
    fir: Mapped[str] = mapped_column(String(4))
    #: The SIGMET's own designator as the issuing office numbers it (``SIGMET 3``).
    sigmet_ref: Mapped[str] = mapped_column(String(40))
    counterpart: Mapped[str] = mapped_column(String(120))
    direction: Mapped[str] = mapped_column(String(20))
    channel: Mapped[str] = mapped_column(String(20))
    coordinated_at: Mapped[datetime]
    note: Mapped[str] = mapped_column(Text)
    logged_by: Mapped[uuid.UUID]
    retain_until: Mapped[datetime]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class TafStatus(str, Enum):
    DRAFT = "draft"
    CHECKED = "checked"
    ISSUED = "issued"
    #: An issued TAF withdrawn by a CNL message.
    CANCELLED = "cancelled"
    #: An issued TAF replaced by an issued AMD.
    SUPERSEDED = "superseded"
    #: A draft its drafter set aside.
    DISCARDED = "discarded"


class TafMessageType(str, Enum):
    ORIGINAL = "TAF"
    AMENDMENT = "AMD"
    CANCELLATION = "CNL"


def new_taf_id() -> str:
    return f"taf_{secrets.token_hex(8)}"


class Taf(Base):
    """One TAF message. An AMD or CNL is its own row that points at the TAF it
    replaces or withdraws (``supersedes_id``), so every message stays archived with
    its author, checker, issuer and times. Datetimes are naive UTC."""

    __tablename__ = "taf"
    __table_args__ = (
        sa.CheckConstraint(f"status IN ({_values(TafStatus)})", name="status"),
        sa.CheckConstraint(
            f"message_type IN ({_values(TafMessageType)})", name="message_type"
        ),
        sa.CheckConstraint("char_length(aerodrome) = 4", name="aerodrome"),
        sa.CheckConstraint("valid_to > valid_from", name="validity"),
        sa.CheckConstraint(
            "(message_type = 'TAF') = (supersedes_id IS NULL)", name="supersedes_type"
        ),
        sa.CheckConstraint(
            "supersedes_id IS NULL OR supersedes_id <> id", name="supersedes_other"
        ),
        sa.CheckConstraint(
            "status <> 'draft' OR (checked_by IS NULL AND issued_by IS NULL)",
            name="draft_unsigned",
        ),
        sa.CheckConstraint(
            "message_type = 'CNL' OR status NOT IN ('checked', 'issued', 'superseded', 'cancelled') OR checked_by IS NOT NULL",
            name="checked_signed",
        ),
        sa.Index("taf_organisation_status_idx", "organisation_id", "status"),
        # The foreign key's own lookup: the open-amendment index below is partial.
        sa.Index("taf_supersedes_id_idx", "supersedes_id"),
        sa.Index(
            "taf_aerodrome_issued_idx", "organisation_id", "aerodrome", "issued_at"
        ),
        # One open amendment (a draft or checked AMD) per issued TAF.
        sa.Index(
            "taf_one_open_amendment",
            "supersedes_id",
            unique=True,
            postgresql_where=sa.text(
                "message_type = 'AMD' AND status IN ('draft', 'checked')"
            ),
        ),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(String(100), primary_key=True, default=new_taf_id)
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="RESTRICT")
    )
    message_type: Mapped[str] = mapped_column(
        String(3), default=TafMessageType.ORIGINAL.value
    )
    #: ICAO location indicator, upper case.
    aerodrome: Mapped[str] = mapped_column(String(4))
    valid_from: Mapped[datetime]
    valid_to: Mapped[datetime]
    #: The validated forecast (``schemas_taf.TafForecast``); empty for a CNL.
    forecast: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
    status: Mapped[str] = mapped_column(String(20), default=TafStatus.DRAFT.value)
    #: The issued TAF this AMD amends or CNL withdraws.
    supersedes_id: Mapped[str | None] = mapped_column(
        String(100), ForeignKey(f"{SCHEMA}.taf.id", ondelete="RESTRICT")
    )
    #: Why an AMD or CNL was made.
    reason: Mapped[str | None] = mapped_column(String(300))
    #: What an AMD changed against the TAF it amends, recorded at issue.
    delta: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    revision: Mapped[int] = mapped_column(default=1)
    drafted_by: Mapped[uuid.UUID]
    checked_by: Mapped[uuid.UUID | None]
    checked_at: Mapped[datetime | None]
    issued_by: Mapped[uuid.UUID | None]
    issued_at: Mapped[datetime | None]
    #: Minutes from issue to the start of validity (negative when issued late).
    lead_time_minutes: Mapped[int | None]
    #: The text as issued, kept.
    issued_text: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now, onupdate=utc_now)


class AviationSettings(Base):
    """One row per organisation, made on first change (#4115). Absent means every
    default: the second-person rule is off and no issue time of TAFs is chosen.
    Datetimes are naive UTC."""

    __tablename__ = "settings"
    __table_args__ = (
        sa.CheckConstraint(
            "taf_issue_time IN ('undecided', 'two_hours', 'one_hour')",
            name="taf_issue_time",
        ),
        {"schema": SCHEMA},
    )

    organisation_id: Mapped[str] = mapped_column(
        String(100),
        ForeignKey("org.organisation.id", ondelete="RESTRICT"),
        primary_key=True,
    )
    #: When true, the drafter never checks and the checker never issues.
    require_second_person: Mapped[bool] = mapped_column(
        default=False, server_default=sa.false()
    )
    #: When routine TAFs go out (``taf_schedule.TafIssueTime``).
    taf_issue_time: Mapped[str] = mapped_column(
        String(20), default="undecided", server_default="undecided"
    )
    #: The forecasts each shift owes (``schemas.ShiftDuty``). Null: the usual ones,
    #: which the page knows (``lib/shift/duties.ts``).
    shift_duties: Mapped[list[dict[str, Any]] | None] = mapped_column(
        JSONB(none_as_null=True)
    )
    updated_by: Mapped[uuid.UUID | None]
    updated_at: Mapped[datetime] = mapped_column(default=utc_now, onupdate=utc_now)


def new_handover_id() -> str:
    return f"avh_{secrets.token_hex(8)}"


class ShiftHandover(Base):
    """What one Met Office shift told the next, signed by who wrote it.

    Insert only. A correction is a new row that names the one it replaces in
    ``corrects_id``, so the rows of an organisation form one line, newest last. The
    facts have no end date. The database lets two things change: who signed is removed
    after ``names_until``, and words are removed from the texts in the transaction
    that adds a ``ShiftHandoverRemoval``.
    """

    __tablename__ = "shift_handover"
    __table_args__ = (
        sa.CheckConstraint("period_to > period_from", name="period"),
        sa.UniqueConstraint("corrects_id"),
        sa.Index(
            "shift_handover_organisation_time_idx", "organisation_id", "created_at"
        ),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(100), primary_key=True, default=new_handover_id
    )
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="RESTRICT")
    )
    corrects_id: Mapped[str | None] = mapped_column(
        String(100), ForeignKey(f"{SCHEMA}.shift_handover.id", ondelete="RESTRICT")
    )
    #: The shift in the words of the roster's shift list, as it was then.
    shift_code: Mapped[str] = mapped_column(String(20))
    shift_title: Mapped[str] = mapped_column(String(60))
    period_from: Mapped[datetime]
    period_to: Mapped[datetime]
    #: What the system filled in, as the writer saw it (``HandoverLine``).
    lines: Mapped[list[dict[str, Any]]] = mapped_column(JSONB)
    #: What the writer added under a heading (``HandoverNote``).
    notes: Mapped[list[dict[str, Any]]] = mapped_column(JSONB)
    #: Faults and actions, new and carried over (``HandoverItem``).
    items: Mapped[list[dict[str, Any]]] = mapped_column(JSONB)
    created_by: Mapped[uuid.UUID | None]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    names_until: Mapped[datetime]


class ShiftHandoverAcceptance(Base):
    """The incoming person's signature under one handover. Insert only, one each."""

    __tablename__ = "shift_handover_acceptance"
    __table_args__ = ({"schema": SCHEMA},)

    handover_id: Mapped[str] = mapped_column(
        String(100),
        ForeignKey(f"{SCHEMA}.shift_handover.id", ondelete="RESTRICT"),
        primary_key=True,
    )
    #: What the two agreed or left open while talking it through.
    remark: Mapped[str | None] = mapped_column(Text)
    accepted_by: Mapped[uuid.UUID | None]
    accepted_at: Mapped[datetime] = mapped_column(default=utc_now)
    names_until: Mapped[datetime]


class ShiftHandoverCorrection(Base):
    """A later note under both signatures. It never replaces the signed text."""

    __tablename__ = "shift_handover_correction"
    __table_args__ = (
        sa.Index("shift_handover_correction_handover_idx", "handover_id"),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    handover_id: Mapped[str] = mapped_column(
        String(100), ForeignKey(f"{SCHEMA}.shift_handover.id", ondelete="RESTRICT")
    )
    text: Mapped[str] = mapped_column(Text)
    created_by: Mapped[uuid.UUID | None]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    names_until: Mapped[datetime]


class ShiftHandoverRemoval(Base):
    """An administrator removed words about a person from one handover. Insert only.

    It never holds the words themselves.
    """

    __tablename__ = "shift_handover_removal"
    __table_args__ = (
        sa.Index("shift_handover_removal_handover_idx", "handover_id"),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    handover_id: Mapped[str] = mapped_column(
        String(100), ForeignKey(f"{SCHEMA}.shift_handover.id", ondelete="RESTRICT")
    )
    #: A ``RemovalReason`` value: free text here could name the person again.
    reason: Mapped[str] = mapped_column(String(20))
    #: In how many places of this handover the words stood.
    places: Mapped[int]
    removed_by: Mapped[uuid.UUID | None]
    #: Set by the database: the trigger compares it with the transaction's start.
    removed_at: Mapped[datetime] = mapped_column(
        server_default=sa.text("timezone('utc', now())")
    )
    names_until: Mapped[datetime]


class ReportKind(str, Enum):
    """The aviation reports that the Met Office sends out by hand."""

    METAR = "METAR"
    SPECI = "SPECI"
    TAF = "TAF"


class ReportChannel(str, Enum):
    #: The email to the American gateway (EDIS), which passes a report on worldwide.
    EDIS = "edis"
    ATC = "atc"
    OTHER = "other"


def new_sent_report_id() -> str:
    return f"avs_{secrets.token_hex(8)}"


class SentReport(Base):
    """Somebody says that a report was sent, and when. Insert only.

    A wrong entry is corrected by a newer one for the same report and channel, which
    names it in ``replaces_id``: with the right time, or with no time when the report
    was not sent after all. The newest one counts. Who made it is removed after
    ``names_until``; the facts have no end date.
    """

    __tablename__ = "sent_report"
    __table_args__ = (
        sa.CheckConstraint(f"kind IN ({_values(ReportKind)})", name="kind"),
        sa.CheckConstraint(f"channel IN ({_values(ReportChannel)})", name="channel"),
        sa.CheckConstraint(
            "sent_at IS NOT NULL OR replaces_id IS NOT NULL", name="sent_first"
        ),
        sa.UniqueConstraint("replaces_id"),
        # One line of entries for each report and channel.
        sa.Index(
            "sent_report_first_key",
            "organisation_id",
            "aerodrome",
            "kind",
            "for_at",
            "channel",
            unique=True,
            postgresql_where=sa.text("replaces_id IS NULL"),
        ),
        sa.Index("sent_report_time_idx", "organisation_id", "for_at"),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(100), primary_key=True, default=new_sent_report_id
    )
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="RESTRICT")
    )
    aerodrome: Mapped[str] = mapped_column(String(4))
    kind: Mapped[str] = mapped_column(String(5))
    #: Which report: the hour of a METAR, the time of a SPECI, the start of a TAF.
    for_at: Mapped[datetime]
    channel: Mapped[str] = mapped_column(String(10))
    #: Null in a correction: it was not sent after all.
    sent_at: Mapped[datetime | None]
    replaces_id: Mapped[str | None] = mapped_column(
        String(100), ForeignKey(f"{SCHEMA}.sent_report.id", ondelete="RESTRICT")
    )
    created_by: Mapped[uuid.UUID | None]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    names_until: Mapped[datetime]


class FoundReport(Base):
    """A report of our aerodrome as the public aviation weather site showed it.

    Written by the job ``look_for_reports`` only. Insert only: a corrected report has
    another text and is a row of its own. Public data, so no organisation.
    """

    __tablename__ = "found_report"
    __table_args__ = (
        sa.CheckConstraint(f"kind IN ({_values(ReportKind)})", name="kind"),
        sa.UniqueConstraint("aerodrome", "kind", "for_at", "text"),
        {"schema": SCHEMA},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    aerodrome: Mapped[str] = mapped_column(String(4))
    kind: Mapped[str] = mapped_column(String(5))
    #: As in ``SentReport``.
    for_at: Mapped[datetime]
    text: Mapped[str] = mapped_column(String(1000))
    #: When the site got it, if it says so.
    received_at: Mapped[datetime | None]
    #: When the job first saw it there.
    found_at: Mapped[datetime]


class ReportLookup(Base):
    """A time without a pause in which the site answered the job.

    Outside of these, "not found" means nothing: the site shows only the newest TAF, so
    one may have come and gone unseen.
    """

    __tablename__ = "report_lookup"
    __table_args__ = (
        sa.CheckConstraint("list IN ('metar', 'taf')", name="list"),
        {"schema": SCHEMA},
    )

    aerodrome: Mapped[str] = mapped_column(String(4), primary_key=True)
    #: The site keeps METAR and SPECI in one list and TAFs in another.
    list: Mapped[str] = mapped_column(String(5), primary_key=True)
    #: The first and the last answer (a pause: ``report_lookup.PAUSE``).
    answered_since: Mapped[datetime] = mapped_column(primary_key=True)
    answered_at: Mapped[datetime]
