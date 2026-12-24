"""Hazard register and public report tables (ADR-0069 decisions 7 and 9, issue #1878).

Same tenancy as ``models.py``: every row carries ``organisation_id`` and
``programme``, and children point at their hazard (or case, place, control) with a
composite key on all three. User ids carry no foreign key. Datetimes are naive UTC.

A hazard is known and lasting; a case is one event or concern. A public report is
what somebody sent without signing in; it waits "to sort" and is never a case by
itself.
"""

import secrets
import uuid
from datetime import date, datetime
from enum import Enum

import sqlalchemy as sa
from sqlalchemy import ForeignKey, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from src.orm import Base
from src.utils.datetime import utc_now

from .models import _PROGRAMME_CHECK, SCHEMA, _values


class HazardStatus(str, Enum):
    OPEN = "open"
    RETIRED = "retired"


class ControlStatus(str, Enum):
    IN_USE = "in_use"
    ENDED = "ended"


class HazardAssessmentKind(str, Enum):
    """``initial`` is the first assessment, given when the hazard is entered;
    ``review`` is one made by a review (new values or copied forward)."""

    INITIAL = "initial"
    REVIEW = "review"


class ReportStatus(str, Enum):
    TO_SORT = "to_sort"
    MADE_CASE = "made_case"
    LINKED_INCIDENT = "linked_incident"
    CLOSED = "closed"


#: The starting classes, after ICAO Doc 9859 (natural, technical, human,
#: organisational and environmental hazards), then the four kinds the usual paper form
#: names. One list; the organisation changes it as it likes.
DEFAULT_HAZARD_CLASSES: tuple[str, ...] = (
    "Natural",
    "Technical",
    "Human",
    "Organisational",
    "Environmental",
    "Physical",
    "Chemical",
    "Ergonomic",
    "Biological",
)


def new_hazard_id() -> str:
    return f"haz_{secrets.token_hex(8)}"


def new_hazard_class_id() -> str:
    return f"hzc_{secrets.token_hex(8)}"


def new_hazard_assessment_id() -> str:
    return f"hza_{secrets.token_hex(8)}"


def new_control_id() -> str:
    return f"hzk_{secrets.token_hex(8)}"


def new_check_id() -> str:
    return f"hzh_{secrets.token_hex(8)}"


def new_place_id() -> str:
    return f"rpl_{secrets.token_hex(8)}"


def new_report_id() -> str:
    return f"rpt_{secrets.token_hex(8)}"


def new_place_code() -> str:
    """A random code for an address and a printed label: 128 bits, URL-safe."""
    return secrets.token_urlsafe(16)


def _composite_fk(
    columns: list[str], target: str, name: str, *, cascade: bool = True
) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        columns,
        [
            f"{SCHEMA}.{target}.id",
            f"{SCHEMA}.{target}.organisation_id",
            f"{SCHEMA}.{target}.programme",
        ],
        name=name,
        ondelete="CASCADE" if cascade else None,
    )


class HazardClass(Base):
    """One entry on an organisation's list of hazard classes for a programme.
    Retired entries stay (``is_active`` false); only active entries can be chosen."""

    __tablename__ = "hazard_class"
    __table_args__ = (
        sa.Index(
            "hazard_class_name",
            "organisation_id",
            "programme",
            sa.text("lower(name)"),
            unique=True,
        ),
        sa.UniqueConstraint(
            "id",
            "organisation_id",
            "programme",
            name="hazard_class_id_organisation_programme",
        ),
        sa.CheckConstraint(_PROGRAMME_CHECK, name="programme"),
        sa.CheckConstraint("char_length(name) BETWEEN 1 AND 120", name="name"),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(100), primary_key=True, default=new_hazard_class_id
    )
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="CASCADE")
    )
    programme: Mapped[str] = mapped_column(String(30))
    name: Mapped[str] = mapped_column(String(120))
    is_active: Mapped[bool] = mapped_column(default=True)
    #: Null for a starting-list entry written by the system.
    created_by: Mapped[uuid.UUID | None]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now, onupdate=utc_now)


class HazardClassSeed(Base):
    """Marks that an organisation's programme has its starting class list. Written on
    a write path only, so a read never writes."""

    __tablename__ = "hazard_class_seed"
    __table_args__ = (
        sa.CheckConstraint(_PROGRAMME_CHECK, name="programme"),
        {"schema": SCHEMA},
    )

    organisation_id: Mapped[str] = mapped_column(
        String(100),
        ForeignKey("org.organisation.id", ondelete="CASCADE"),
        primary_key=True,
    )
    programme: Mapped[str] = mapped_column(String(30), primary_key=True)
    seeded_at: Mapped[datetime] = mapped_column(default=utc_now)


class HazardCounter(Base):
    """Last hazard number issued per organisation, programme and year."""

    __tablename__ = "hazard_counter"
    __table_args__ = (
        sa.CheckConstraint(_PROGRAMME_CHECK, name="programme"),
        {"schema": SCHEMA},
    )

    organisation_id: Mapped[str] = mapped_column(
        String(100),
        ForeignKey("org.organisation.id", ondelete="CASCADE"),
        primary_key=True,
    )
    programme: Mapped[str] = mapped_column(String(30), primary_key=True)
    year: Mapped[int] = mapped_column(primary_key=True, autoincrement=False)
    last_number: Mapped[int] = mapped_column(default=0)


class Hazard(Base):
    __tablename__ = "hazard"
    __table_args__ = (
        sa.UniqueConstraint(
            "organisation_id", "programme", "reference", name="hazard_reference"
        ),
        sa.UniqueConstraint(
            "id",
            "organisation_id",
            "programme",
            name="hazard_id_organisation_programme",
        ),
        _composite_fk(
            ["class_id", "organisation_id", "programme"],
            "hazard_class",
            "hazard_class_fkey",
            cascade=False,
        ),
        sa.CheckConstraint(_PROGRAMME_CHECK, name="programme"),
        sa.CheckConstraint(f"status IN ({_values(HazardStatus)})", name="status"),
        sa.CheckConstraint("char_length(title) BETWEEN 1 AND 200", name="title"),
        sa.CheckConstraint(
            "status <> 'retired' OR status_reason IS NOT NULL", name="retired_reason"
        ),
        sa.CheckConstraint(
            "(status_changed_at IS NULL) = (status_changed_by IS NULL)",
            name="status_changed_pair",
        ),
        sa.Index(
            "hazard_organisation_programme_status_idx",
            "organisation_id",
            "programme",
            "status",
            "review_date",
        ),
        sa.Index("hazard_class_idx", "class_id", "organisation_id", "programme"),
        sa.Index("hazard_owner_idx", "owner_user_id"),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(100), primary_key=True, default=new_hazard_id
    )
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="CASCADE"), index=True
    )
    programme: Mapped[str] = mapped_column(String(30))
    #: ``HAZ-2026-0001``: a running number per organisation, programme and year.
    reference: Mapped[str] = mapped_column(String(20))
    title: Mapped[str] = mapped_column(String(200))
    description: Mapped[str | None] = mapped_column(Text)
    class_id: Mapped[str | None] = mapped_column(String(100))
    #: Where the hazard is, as text.
    place: Mapped[str | None] = mapped_column(String(200))
    #: The task during which the hazard shows itself, and the equipment involved.
    activity: Mapped[str | None] = mapped_column(String(200))
    equipment: Mapped[str | None] = mapped_column(String(200))
    #: What the person who entered it would do about it.
    suggested_remedy: Mapped[str | None] = mapped_column(Text)
    #: The responsible person, an active member when chosen.
    owner_user_id: Mapped[uuid.UUID]
    #: The next review is due on this date; a review sets the next one.
    review_date: Mapped[date]
    status: Mapped[str] = mapped_column(String(10), default=HazardStatus.OPEN.value)
    #: Why the hazard was last retired or reopened; the history keeps the earlier ones.
    status_reason: Mapped[str | None] = mapped_column(String(1000))
    status_changed_by: Mapped[uuid.UUID | None]
    status_changed_at: Mapped[datetime | None]
    created_by: Mapped[uuid.UUID]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now, onupdate=utc_now)


class HazardAssessment(Base):
    """One assessment on the grid as it stood, with its labels and band copied in.
    Insert only: never changed, never deleted."""

    __tablename__ = "hazard_assessment"
    __table_args__ = (
        _composite_fk(
            ["hazard_id", "organisation_id", "programme"],
            "hazard",
            "hazard_assessment_hazard_fkey",
        ),
        sa.CheckConstraint(_PROGRAMME_CHECK, name="programme"),
        sa.CheckConstraint(f"kind IN ({_values(HazardAssessmentKind)})", name="kind"),
        sa.CheckConstraint(
            "band IN ('acceptable', 'tolerable', 'intolerable')", name="band"
        ),
        sa.Index(
            "hazard_assessment_hazard_created_idx",
            "hazard_id",
            "organisation_id",
            "programme",
            "created_at",
        ),
        sa.Index("hazard_assessment_organisation_idx", "organisation_id"),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(100), primary_key=True, default=new_hazard_assessment_id
    )
    hazard_id: Mapped[str] = mapped_column(String(100))
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="CASCADE")
    )
    programme: Mapped[str] = mapped_column(String(30))
    kind: Mapped[str] = mapped_column(String(10))
    likelihood: Mapped[int] = mapped_column(sa.SmallInteger)
    likelihood_label: Mapped[str] = mapped_column(String(60))
    severity: Mapped[str] = mapped_column(String(2))
    severity_label: Mapped[str] = mapped_column(String(60))
    band: Mapped[str] = mapped_column(String(12))
    #: The remark of the review this assessment belongs to (or the rationale of the
    #: first assessment).
    remark: Mapped[str | None] = mapped_column(Text)
    #: True when a review kept the last assessment (re-rated on the present grid).
    copied_forward: Mapped[bool] = mapped_column(default=False)
    assessed_by: Mapped[uuid.UUID]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class HazardControl(Base):
    __tablename__ = "hazard_control"
    __table_args__ = (
        _composite_fk(
            ["hazard_id", "organisation_id", "programme"],
            "hazard",
            "hazard_control_hazard_fkey",
        ),
        sa.UniqueConstraint(
            "id",
            "organisation_id",
            "programme",
            name="hazard_control_id_organisation_programme",
        ),
        sa.CheckConstraint(_PROGRAMME_CHECK, name="programme"),
        sa.CheckConstraint(f"status IN ({_values(ControlStatus)})", name="status"),
        sa.CheckConstraint(
            "char_length(description) BETWEEN 1 AND 2000", name="description"
        ),
        sa.CheckConstraint(
            "(status = 'ended') = (ended_at IS NOT NULL)", name="ended_state"
        ),
        sa.CheckConstraint(
            "(ended_at IS NULL) = (ended_by IS NULL)", name="ended_pair"
        ),
        sa.CheckConstraint(
            "(taken_on IS NULL) = (taken_by IS NULL)", name="taken_pair"
        ),
        sa.CheckConstraint(
            "status <> 'ended' OR end_reason IS NOT NULL", name="ended_reason"
        ),
        sa.Index(
            "hazard_control_hazard_idx", "hazard_id", "organisation_id", "programme"
        ),
        sa.Index("hazard_control_organisation_idx", "organisation_id"),
        sa.Index("hazard_control_owner_idx", "owner_user_id"),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(100), primary_key=True, default=new_control_id
    )
    hazard_id: Mapped[str] = mapped_column(String(100))
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="CASCADE")
    )
    programme: Mapped[str] = mapped_column(String(30))
    description: Mapped[str] = mapped_column(String(2000))
    owner_user_id: Mapped[uuid.UUID]
    #: The next check is due on this date; a check sets the next one.
    next_check_date: Mapped[date]
    status: Mapped[str] = mapped_column(String(10), default=ControlStatus.IN_USE.value)
    #: "Action taken": the day and who did it, as free text because that person often
    #: has no account. Both or neither.
    taken_on: Mapped[date | None]
    taken_by: Mapped[str | None] = mapped_column(String(120))
    end_reason: Mapped[str | None] = mapped_column(String(1000))
    ended_by: Mapped[uuid.UUID | None]
    ended_at: Mapped[datetime | None]
    created_by: Mapped[uuid.UUID]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now, onupdate=utc_now)


class HazardControlCheck(Base):
    """One check of a control. Insert only. The latest check says whether the control
    is still effective; a control found not effective stays marked so until the next."""

    __tablename__ = "hazard_control_check"
    __table_args__ = (
        _composite_fk(
            ["control_id", "organisation_id", "programme"],
            "hazard_control",
            "hazard_control_check_control_fkey",
        ),
        sa.CheckConstraint(_PROGRAMME_CHECK, name="programme"),
        sa.Index(
            "hazard_control_check_control_idx",
            "control_id",
            "organisation_id",
            "programme",
            "checked_at",
        ),
        sa.Index("hazard_control_check_organisation_idx", "organisation_id"),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(String(100), primary_key=True, default=new_check_id)
    control_id: Mapped[str] = mapped_column(String(100))
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="CASCADE")
    )
    programme: Mapped[str] = mapped_column(String(30))
    checked_by: Mapped[uuid.UUID]
    checked_at: Mapped[datetime] = mapped_column(default=utc_now)
    effective: Mapped[bool]
    remark: Mapped[str | None] = mapped_column(String(2000))
    next_check_date: Mapped[date | None]


class HazardCaseLink(Base):
    """A hazard and a case that belong together. Several each way; both ends must be
    of the link's organisation and programme."""

    __tablename__ = "hazard_case_link"
    __table_args__ = (
        _composite_fk(
            ["hazard_id", "organisation_id", "programme"],
            "hazard",
            "hazard_case_link_hazard_fkey",
        ),
        _composite_fk(
            ["case_id", "organisation_id", "programme"],
            "case",
            "hazard_case_link_case_fkey",
        ),
        sa.CheckConstraint(_PROGRAMME_CHECK, name="programme"),
        sa.Index(
            "hazard_case_link_case_idx", "case_id", "organisation_id", "programme"
        ),
        sa.Index(
            "hazard_case_link_hazard_idx", "hazard_id", "organisation_id", "programme"
        ),
        sa.Index("hazard_case_link_organisation_idx", "organisation_id"),
        {"schema": SCHEMA},
    )

    hazard_id: Mapped[str] = mapped_column(String(100), primary_key=True)
    case_id: Mapped[str] = mapped_column(String(100), primary_key=True)
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="CASCADE")
    )
    programme: Mapped[str] = mapped_column(String(30))
    created_by: Mapped[uuid.UUID]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)


class ReportSettings(Base):
    """Whether people may report without signing in, and whether they may stay
    anonymous. No row means both off."""

    __tablename__ = "report_settings"
    __table_args__ = (
        sa.CheckConstraint(_PROGRAMME_CHECK, name="programme"),
        sa.CheckConstraint(
            "contact_kept_months BETWEEN 1 AND 60", name="contact_kept_months"
        ),
        {"schema": SCHEMA},
    )

    organisation_id: Mapped[str] = mapped_column(
        String(100),
        ForeignKey("org.organisation.id", ondelete="CASCADE"),
        primary_key=True,
    )
    programme: Mapped[str] = mapped_column(String(30), primary_key=True)
    allow_public: Mapped[bool] = mapped_column(default=False)
    allow_anonymous: Mapped[bool] = mapped_column(default=False)
    #: Months after sorting (after arrival while nobody has sorted it) that a report's
    #: name and contact are kept.
    contact_kept_months: Mapped[int] = mapped_column(default=12, server_default="12")
    updated_by: Mapped[uuid.UUID]
    updated_at: Mapped[datetime] = mapped_column(default=utc_now, onupdate=utc_now)


class ReportPlace(Base):
    """A place with a random code that goes into the address and the printed label."""

    __tablename__ = "report_place"
    __table_args__ = (
        sa.UniqueConstraint("code", name="report_place_code"),
        sa.UniqueConstraint(
            "id",
            "organisation_id",
            "programme",
            name="report_place_id_organisation_programme",
        ),
        sa.CheckConstraint(_PROGRAMME_CHECK, name="programme"),
        sa.CheckConstraint("char_length(name) BETWEEN 1 AND 120", name="name"),
        sa.CheckConstraint("char_length(code) >= 22", name="code_length"),
        sa.Index(
            "report_place_organisation_programme_idx", "organisation_id", "programme"
        ),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(String(100), primary_key=True, default=new_place_id)
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="CASCADE")
    )
    programme: Mapped[str] = mapped_column(String(30))
    name: Mapped[str] = mapped_column(String(120))
    code: Mapped[str] = mapped_column(String(64), default=new_place_code)
    is_active: Mapped[bool] = mapped_column(default=True)
    created_by: Mapped[uuid.UUID]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(default=utc_now, onupdate=utc_now)


class PublicReport(Base):
    """A report sent without signing in. It holds no network address, no browser text
    and no account id. Name and contact exist only when the person gave them."""

    __tablename__ = "public_report"
    __table_args__ = (
        _composite_fk(
            ["place_id", "organisation_id", "programme"],
            "report_place",
            "public_report_place_fkey",
            cascade=False,
        ),
        _composite_fk(
            ["case_id", "organisation_id", "programme"],
            "case",
            "public_report_case_fkey",
            cascade=False,
        ),
        sa.CheckConstraint(_PROGRAMME_CHECK, name="programme"),
        sa.CheckConstraint(f"status IN ({_values(ReportStatus)})", name="status"),
        sa.CheckConstraint("char_length(words) BETWEEN 1 AND 5000", name="words"),
        sa.CheckConstraint(
            "(words IS NULL) = (words_removed_at IS NOT NULL)", name="words_removed"
        ),
        sa.CheckConstraint(
            "(erased_by IS NULL) = (words_removed_at IS NULL)", name="erased_pair"
        ),
        sa.Index(
            "public_report_case_uq",
            "case_id",
            unique=True,
            postgresql_where=sa.text("case_id IS NOT NULL"),
        ),
        sa.CheckConstraint(
            "(reporter_name IS NULL) = (reporter_contact IS NULL)", name="reporter_pair"
        ),
        sa.CheckConstraint(
            "(status = 'to_sort') = (sorted_at IS NULL)", name="sorted_state"
        ),
        sa.CheckConstraint(
            "(sorted_at IS NULL) = (sorted_by IS NULL)", name="sorted_pair"
        ),
        sa.CheckConstraint(
            "(status = 'made_case') = (case_id IS NOT NULL)", name="case_state"
        ),
        sa.CheckConstraint(
            "(status = 'linked_incident') = (incident_id IS NOT NULL)",
            name="incident_state",
        ),
        sa.CheckConstraint(
            "(status = 'closed') = (close_reason IS NOT NULL)", name="close_state"
        ),
        sa.Index(
            "public_report_organisation_programme_status_idx",
            "organisation_id",
            "programme",
            "status",
            "created_at",
        ),
        sa.Index("public_report_place_idx", "place_id", "organisation_id", "programme"),
        sa.Index("public_report_case_idx", "case_id", "organisation_id", "programme"),
        sa.CheckConstraint(
            "contact_kept_months BETWEEN 1 AND 60", name="contact_kept_months"
        ),
        sa.Index(
            "public_report_submission_uq",
            "place_id",
            "submission_id",
            unique=True,
            postgresql_where=sa.text("submission_id IS NOT NULL"),
        ),
        sa.CheckConstraint(
            "(contact_removed_at IS NULL OR (reporter_name IS NULL "
            "AND reporter_contact IS NULL)) AND (words_removed_at IS NULL "
            "OR (photo_file_id IS NULL AND photo_digest IS NULL))",
            name="removed_state",
        ),
        sa.Index("public_report_photo_idx", "photo_file_id"),
        sa.Index(
            "public_report_retention_idx",
            "created_at",
            postgresql_where=sa.text("contact_removed_at IS NULL"),
        ),
        {"schema": SCHEMA},
    )

    id: Mapped[str] = mapped_column(
        String(100), primary_key=True, default=new_report_id
    )
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("org.organisation.id", ondelete="CASCADE"), index=True
    )
    programme: Mapped[str] = mapped_column(String(30))
    place_id: Mapped[str] = mapped_column(String(100))
    #: Null only after staff removed the content (``words_removed_at``).
    words: Mapped[str | None] = mapped_column(Text)
    where_detail: Mapped[str | None] = mapped_column(String(200))
    occurred_at: Mapped[datetime | None]
    reporter_name: Mapped[str | None] = mapped_column(String(120))
    reporter_contact: Mapped[str | None] = mapped_column(String(200))
    #: The stored photo, an ``org.upload`` row of the report's organisation.
    photo_file_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("org.upload.id", ondelete="SET NULL")
    )
    #: SHA-256 (hex) of the photo as it was sent, before it was written anew: tells a
    #: repeat of the same form from one with another photo. Stays and goes with the photo.
    photo_digest: Mapped[str | None] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(String(15), default=ReportStatus.TO_SORT.value)
    case_id: Mapped[str | None] = mapped_column(String(100))
    #: The incident this report became, checked through ``record_links`` when sorted.
    incident_id: Mapped[str | None] = mapped_column(String(100))
    close_reason: Mapped[str | None] = mapped_column(String(1000))
    sorted_by: Mapped[uuid.UUID | None]
    sorted_at: Mapped[datetime | None]
    #: When the retention job (or staff) removed the name and contact.
    contact_removed_at: Mapped[datetime | None]
    #: When staff removed the words and photo too, who, and why (staff's own text).
    words_removed_at: Mapped[datetime | None]
    erased_by: Mapped[uuid.UUID | None]
    erase_reason: Mapped[str | None] = mapped_column(String(1000))
    #: Months name and contact are kept after sorting (after arrival while nobody
    #: has sorted it), as told on the form when the report was saved. The job takes the
    #: smaller of this and the present setting.
    contact_kept_months: Mapped[int] = mapped_column(default=12, server_default="12")
    #: A random id the page made, so pressing twice saves once. Nobody's data.
    submission_id: Mapped[uuid.UUID | None]
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
