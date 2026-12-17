"""Uptime history: one row per probe of a public target (``monitoring`` schema).

No personal data: a target name, a time, an outcome and a latency. Rows are purged
after ``MONITORING_UPTIME_RETENTION_DAYS`` (default 400, a year plus margin).
"""

from datetime import datetime

import sqlalchemy as sa
from sqlalchemy import String
from sqlalchemy.orm import Mapped, mapped_column

from src.orm import Base

SCHEMA = "monitoring"


class UptimeCheck(Base):
    __tablename__ = "uptime_check"
    __table_args__ = (
        sa.Index("uptime_check_target_checked_at", "target", "checked_at"),
        {"schema": SCHEMA},
    )

    id: Mapped[int] = mapped_column(sa.BigInteger(), sa.Identity(), primary_key=True)
    target: Mapped[str] = mapped_column(String(40))
    checked_at: Mapped[datetime] = mapped_column(sa.DateTime())
    ok: Mapped[bool]
    # None when no HTTP answer arrived (timeout, connection error).
    status: Mapped[int | None] = mapped_column(sa.SmallInteger())
    latency_ms: Mapped[int | None]
