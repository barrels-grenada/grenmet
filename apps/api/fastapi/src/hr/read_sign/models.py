"""Read and sign: a document, its versions, who must read it and who confirmed (#1890).

The file itself is a row of ``hr.employee_document`` without a person, in the same
storage and with the same checks as every HR document: there is no second store.
Nothing here is edited or deleted. A change is a new version, which asks everybody
again, and a withdrawn document keeps its confirmations.
"""

import uuid
from datetime import date, datetime

import sqlalchemy as sa
from sqlalchemy import ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column

from src.orm import Base
from src.utils.datetime import utc_now


class ReadSignDocument(Base):
    __tablename__ = "read_sign_document"
    __table_args__ = {"schema": "hr"}

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    organisation_id: Mapped[str] = mapped_column(
        String(100), ForeignKey("hr.organisation.id"), index=True
    )
    title: Mapped[str] = mapped_column(String(255))
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("user.id"), index=True)
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    withdrawn_at: Mapped[datetime | None]
    withdrawn_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("user.id"), nullable=True, index=True
    )


class ReadSignVersion(Base):
    """One published version. ``everyone`` or the departments in ``ReadSignAudience``."""

    __tablename__ = "read_sign_version"
    __table_args__ = (
        sa.UniqueConstraint(
            "document_id", "number", name="uq_read_sign_version_document_number"
        ),
        {"schema": "hr"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    document_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("hr.read_sign_document.id")
    )
    number: Mapped[int]
    employee_document_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("hr.employee_document.id"), unique=True
    )
    # Of the file as it was put out: shows later that this is what people confirmed.
    file_sha256: Mapped[str] = mapped_column(String(64))
    change_note: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    due_on: Mapped[date]
    everyone: Mapped[bool]
    published_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("user.id"), index=True)
    published_at: Mapped[datetime] = mapped_column(default=utc_now)


class ReadSignAudience(Base):
    """A department whose staff must read the version, newcomers included."""

    __tablename__ = "read_sign_audience"
    __table_args__ = {"schema": "hr"}

    version_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("hr.read_sign_version.id"), primary_key=True
    )
    department_id: Mapped[str] = mapped_column(
        ForeignKey("hr.department.id"), primary_key=True, index=True
    )


class ReadSignReceipt(Base):
    """When a person first opened a version, and when they confirmed it: by name, and
    in which department they worked then, so the proof outlives a move or a leaver."""

    __tablename__ = "read_sign_receipt"
    __table_args__ = (
        sa.UniqueConstraint(
            "version_id", "user_id", name="uq_read_sign_receipt_version_user"
        ),
        sa.CheckConstraint(
            "num_nonnulls(confirmed_at, signer_name, department_id) IN (0, 3)",
            name="ck_read_sign_receipt_signed_by_name",
        ),
        {"schema": "hr"},
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    version_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("hr.read_sign_version.id"))
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("user.id"), index=True)
    opened_at: Mapped[datetime] = mapped_column(default=utc_now)
    confirmed_at: Mapped[datetime | None]
    signer_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    department_id: Mapped[str | None] = mapped_column(
        ForeignKey("hr.department.id"), nullable=True, index=True
    )
