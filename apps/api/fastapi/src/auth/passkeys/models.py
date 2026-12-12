"""The ``passkey_credential`` table, owned by the auth module (ADR-0082 decision 3)."""

import uuid
from datetime import datetime

from sqlalchemy import JSON, BigInteger, Boolean, ForeignKey, LargeBinary, String, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from src.orm import Base
from src.utils.datetime import utc_now


class PasskeyCredential(Base):
    """One passkey of one person. A person has several; removing deletes the row.

    Public keys and credential IDs are not secrets but stay out of logs, Sentry events
    and audit rows (ADR-0082 decision 8)."""

    __tablename__ = "passkey_credential"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("user.id"), index=True)
    credential_id: Mapped[bytes] = mapped_column(LargeBinary, unique=True)
    public_key: Mapped[bytes] = mapped_column(LargeBinary)
    # Unsigned 32 bit on the wire, so wider than a signed Integer.
    sign_count: Mapped[int] = mapped_column(BigInteger)
    transports: Mapped[list[str]] = mapped_column(JSON, default=list)
    backup_eligible: Mapped[bool] = mapped_column(Boolean)
    backup_state: Mapped[bool] = mapped_column(Boolean)
    aaguid: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)
    authenticator_name: Mapped[str] = mapped_column(String(100), default="")
    # Random 32 bytes, the same for all of one person's passkeys; never the user id,
    # email or username.
    user_handle: Mapped[bytes] = mapped_column(LargeBinary)
    nickname: Mapped[str] = mapped_column(String(60))
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    # When the stored ``sign_count`` was last written (at make and at every accepted
    # sign-in). The 30 second tolerance of a late arrival counts from here.
    last_used_at: Mapped[datetime] = mapped_column(default=utc_now)
    # A clone or flag change disables the credential; the person can still remove it.
    disabled_at: Mapped[datetime | None] = mapped_column(nullable=True)
    # The one late-arrival exception already used against the stored ``sign_count``;
    # cleared by the next accepted write.
    tolerance_used: Mapped[bool] = mapped_column(Boolean, default=False)
