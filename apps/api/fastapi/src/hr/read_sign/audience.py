"""Who a read-and-sign version is for: shared by the routes and the newcomer message."""

from datetime import date
from typing import Any

import sqlalchemy as sa
from sqlalchemy import func, or_, select
from sqlalchemy.orm import aliased

from src.hr.models import EmploymentRecord, live_employment_clause

from .models import ReadSignAudience, ReadSignVersion


def is_current() -> sa.ColumnElement[bool]:
    """The newest version of its document."""
    newer = aliased(ReadSignVersion)
    return ReadSignVersion.number == (
        select(func.max(newer.number))
        .where(newer.document_id == ReadSignVersion.document_id)
        .correlate(ReadSignVersion)
        .scalar_subquery()
    )


def works_here_now(today: date) -> sa.ColumnElement[bool]:
    """Employed, and the first day has come. HR enters people ahead of their start:
    until that day nobody asks them to read anything, and the newcomer message comes
    on the day itself."""
    return sa.and_(
        live_employment_clause(today),
        or_(
            EmploymentRecord.start_date.is_(None),
            EmploymentRecord.start_date <= today,
        ),
    )


def in_audience(department: Any) -> sa.ColumnElement[bool]:
    return or_(
        ReadSignVersion.everyone.is_(True),
        select(ReadSignAudience.version_id)
        .where(
            ReadSignAudience.version_id == ReadSignVersion.id,
            ReadSignAudience.department_id == department,
        )
        .correlate(ReadSignVersion, EmploymentRecord)
        .exists(),
    )
