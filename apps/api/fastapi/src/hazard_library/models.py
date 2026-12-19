"""The hazard profile table (#3002). It stays ``cap.hazard_profile``: the move
out of ``src/cap/models.py`` changes no schema, table, column or constraint.
"""

import uuid
from datetime import datetime
from enum import Enum

import sqlalchemy as sa
from sqlalchemy.orm import Mapped, mapped_column

from src.orm import Base
from src.utils.datetime import utc_now


class CapProfileState(str, Enum):
    """Stored in ``CapHazardProfile.state``. Moves: ``transitions.PROFILE_TRANSITIONS``."""

    DRAFT = "DRAFT"
    APPROVED = "APPROVED"


class CapHazardProfile(Base):
    __tablename__ = "hazard_profile"
    __table_args__ = (
        sa.UniqueConstraint("key", "version", name="uq_cap_profile_version"),
        {"schema": "cap"},
    )

    id: Mapped[uuid.UUID] = mapped_column(default=uuid.uuid4, primary_key=True)
    key: Mapped[str] = mapped_column(index=True)
    version: Mapped[int] = mapped_column()
    definition: Mapped[dict[str, object]] = mapped_column(sa.JSON, nullable=False)
    state: Mapped[str] = mapped_column(default=CapProfileState.DRAFT.value)
    created_by: Mapped[uuid.UUID] = mapped_column()
    created_at: Mapped[datetime] = mapped_column(default=utc_now)
    approved_by: Mapped[uuid.UUID | None] = mapped_column(default=None)
    approved_at: Mapped[datetime | None] = mapped_column(default=None)
