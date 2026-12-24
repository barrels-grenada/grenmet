"""Remove a former employee's date of birth and address once the retention period ends.

Owner decision, 14 Nov 2026 (ADR-0058 section 7, issue #1431). Account deletion
anonymises the account and, for a person with an employment record, keeps the date of
birth (``hr.user_profile``) and the ``hr.user_address`` row for statutory pay and NIS
records. This job removes both once the person's latest employment ended more than
``FORMER_STAFF_PERSONAL_DETAILS_RETENTION_YEARS`` before today (Grenada date).

Only anonymised accounts are touched (the same markers as ``auth.service.is_anonymised``),
and only when every employment record has an end date. Employment, pay, leave and
attendance rows are never changed. Core statements, not ORM changes: the HR audit
tracks these tables, and an ORM change would copy the old values into the audit trail.
Earlier audit entries for these two records keep the old values, so the same batch
blanks those values in the person's audit history (owner decision, issue #1447): the
entry, its action, field names, actor and time stay; only the values go.
Idempotent (a cleared account is no longer a candidate) and batched.
"""

import logging
import uuid
from datetime import date
from typing import Any

from sqlalchemy import Select, String, cast, delete, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit
from src.audit.models import AuditEntry
from src.auth import placeholders
from src.auth.models import User
from src.auth.utils import ANONYMISED_PASSWORD_MARKER
from src.hr.constants import FORMER_STAFF_PERSONAL_DETAILS_RETENTION_YEARS
from src.hr.leave.models import LeaveRequest
from src.hr.models import EmploymentRecord, UserAddress, UserProfile
from src.hr.personal_audit import accounts_with_a_value, record_ids
from src.utils.datetime import utc_now
from src.utils.timezones import local_today

logger = logging.getLogger(__name__)

BATCH_SIZE = 200

# Audit history values removed with the live data. The address row is deleted, so every
# field that locates the person goes; on the profile only the date of birth does.
SCRUBBED_AUDIT_FIELDS: dict[str, frozenset[str]] = {
    "user_profile": frozenset({"date_of_birth"}),
    "user_address": frozenset({"line_1", "line_2", "city", "parish", "postal_code"}),
}


def retention_cutoff(today: date) -> date:
    """Employment that ended before this date is past the period. 29 February clamps
    to 28 February."""
    year = today.year - FORMER_STAFF_PERSONAL_DETAILS_RETENTION_YEARS
    try:
        return today.replace(year=year)
    except ValueError:
        return today.replace(year=year, day=28)


def _eligible_user_ids(cutoff: date, limit: int) -> Select[tuple[uuid.UUID]]:
    # Every employment record has an end date, and the latest is past the cutoff.
    ended_long_ago = (
        select(EmploymentRecord.user_id)
        .group_by(EmploymentRecord.user_id)
        .having(
            func.count(EmploymentRecord.id) == func.count(EmploymentRecord.end_date),
            func.max(EmploymentRecord.end_date) < cutoff,
        )
    )
    has_dob = select(UserProfile.user_id).where(UserProfile.date_of_birth.is_not(None))
    has_address = select(UserAddress.user_id)
    has_leave_address = select(LeaveRequest.user_id).where(
        LeaveRequest.leave_address.is_not(None)
    )
    # A leave that is gone, such as a deleted draft, has its address in the trail only.
    leave_address_in_trail = cast(User.id, String).in_(
        accounts_with_a_value("leave_request", "leave_address")
    )
    return (
        select(User.id)
        .where(
            User.id.in_(ended_long_ago),
            or_(
                User.id.in_(has_dob.union(has_address, has_leave_address)),
                leave_address_in_trail,
            ),
            User.is_active.is_(False),
            User.hashed_password == ANONYMISED_PASSWORD_MARKER,
            func.lower(User.email).like(
                f"{placeholders.PLACEHOLDER_PREFIX}%@{placeholders.PLACEHOLDER_DOMAIN}"
            ),
            func.lower(User.username).like(f"{placeholders.PLACEHOLDER_PREFIX}%"),
        )
        .order_by(User.id)
        .limit(limit)
    )


def _scrubbed(
    changes: list[dict[str, Any]], fields: frozenset[str]
) -> list[dict[str, Any]]:
    return [
        {**change, "old": None, "new": None, "scrubbed": True}
        if change.get("field") in fields
        and (change.get("old") is not None or change.get("new") is not None)
        else change
        for change in changes
    ]


async def _scrub_audit_history(
    session: AsyncSession, user_ids: list[uuid.UUID]
) -> None:
    entries = await session.execute(
        select(AuditEntry.id, AuditEntry.record_type, AuditEntry.changes).where(
            AuditEntry.entity_type == "employee",
            AuditEntry.entity_id.in_([str(user_id) for user_id in user_ids]),
            AuditEntry.record_type.in_(SCRUBBED_AUDIT_FIELDS),
        )
    )
    for entry_id, record_type, changes in entries:
        cleaned = _scrubbed(changes or [], SCRUBBED_AUDIT_FIELDS[record_type])
        if cleaned != changes:
            await audit.redact_changes(session, entry_id=entry_id, changes=cleaned)


async def _scrub_leave_address_audit(
    session: AsyncSession, user_ids: list[uuid.UUID]
) -> None:
    """The audit copies of the address typed for a leave, found by the ids of the
    people's own leave requests."""
    leave_ids = await record_ids(session, "leave_request", user_ids)
    entries = await session.execute(
        select(AuditEntry.id, AuditEntry.changes).where(
            AuditEntry.entity_type == "leave_request",
            AuditEntry.record_type == "leave_request",
            AuditEntry.entity_id.in_(leave_ids),
        )
    )
    for entry_id, changes in entries:
        cleaned = _scrubbed(changes or [], frozenset({"leave_address"}))
        if cleaned != changes:
            await audit.redact_changes(session, entry_id=entry_id, changes=cleaned)


async def clear_expired_personal_details(
    session: AsyncSession, *, today: date | None = None
) -> int:
    """Clear date of birth and address for every account past the period. Returns the
    number of accounts cleared. Each batch commits on its own."""
    cutoff = retention_cutoff(today or local_today())
    total = 0
    while True:
        user_ids = list(
            (await session.scalars(_eligible_user_ids(cutoff, BATCH_SIZE))).all()
        )
        if not user_ids:
            break
        now = utc_now()
        audit.set_actor(session, None)
        await session.execute(
            update(UserProfile)
            .where(UserProfile.user_id.in_(user_ids))
            .values(date_of_birth=None, updated_at=now)
        )
        await session.execute(
            delete(UserAddress).where(UserAddress.user_id.in_(user_ids))
        )
        # The address typed for a leave follows the home address (a Core update: the
        # audit listener would copy the old value).
        await session.execute(
            update(LeaveRequest)
            .where(LeaveRequest.user_id.in_(user_ids))
            .values(leave_address=None)
        )
        await _scrub_audit_history(session, user_ids)
        await _scrub_leave_address_audit(session, user_ids)
        for user_id in user_ids:
            await audit.record_change(
                session,
                entity_type="account",
                entity_id=str(user_id),
                record_type="hr_retention_cleanup",
                record_id=str(user_id),
                action="cleared",
                changes={"retention": (None, "date_of_birth_and_address_cleared")},
            )
        await session.commit()
        total += len(user_ids)
        if len(user_ids) < BATCH_SIZE:
            break
    logger.info("HR retention cleanup finished", extra={"accounts_cleared": total})
    return total
