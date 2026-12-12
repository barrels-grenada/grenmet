"""HR's step in account deletion (``Domain.account_deletion``, #2873).

Moved from ``src/auth/service.py``: auth owns the deletion and imports no
product; this clears the HR personal details it used to clear itself.
"""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import delete, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.account_deletion import AccountDeletion, AfterAccessEnds


async def on_account_deleted(
    session: AsyncSession, deletion: AccountDeletion
) -> AfterAccessEnds:
    """Clear the person's HR personal details once their access has ended."""

    async def clear() -> None:
        await _clear_hr_personal_details(session, deletion.user_id, deletion.now)

    return clear


async def _clear_hr_personal_details(
    session: AsyncSession, user_id: uuid.UUID, now: datetime
) -> None:
    """Owner decision (14 Nov 2026), ADR-0058 section 7. Contact details always go.
    Date of birth and the address are kept for a person who has or had an employment
    record, for six years after employment ends (provisional, pending GAA), and removed
    for anyone else. Employment, pay, leave and attendance records are not touched.

    Core statements, not ORM changes: the HR audit tracks these tables, and an ORM
    change would store the old phone number or birth date in the audit trail."""
    from src.hr.models import UserAddress, UserProfile
    from src.staff.models import EmploymentRecord

    employed_before = (
        await session.scalar(
            select(EmploymentRecord.id)
            .where(EmploymentRecord.user_id == user_id)
            .limit(1)
        )
        is not None
    )
    values: dict[str, Any] = {
        "phone": None,
        "emergency_contact_name": None,
        "emergency_contact_phone": None,
        "emergency_contact_relationship": None,
        "gender": None,
        "nationality": None,
        "updated_at": now,
    }
    if not employed_before:
        values["date_of_birth"] = None
    await session.execute(
        update(UserProfile).where(UserProfile.user_id == user_id).values(**values)
    )
    if not employed_before:
        await session.execute(delete(UserAddress).where(UserAddress.user_id == user_id))
    await _redact_audit(session, user_id, employed_before=employed_before)


#: The profile fields the deletion always clears; their audit values go too (#3532).
_PROFILE_ALWAYS = frozenset(
    {
        "phone",
        "emergency_contact_name",
        "emergency_contact_phone",
        "emergency_contact_relationship",
        "gender",
        "nationality",
    }
)
_ADDRESS_FIELDS = frozenset({"line_1", "line_2", "city", "parish", "postal_code"})


async def _redact_audit(
    session: AsyncSession, user_id: uuid.UUID, *, employed_before: bool
) -> None:
    """Replace the old and new values of every field the deletion cleared in the
    person's HR audit rows with ``[redacted]`` (#3532), by the same rule as the
    fields: the phone, emergency contact, gender and nationality always; the date of
    birth and the address only when they were removed (kept for a person with an
    employment record, so their history is kept with them). Rows, actions, actors and
    times stay; other fields of a row and other people's rows are not touched.
    Idempotent, in the deletion's transaction."""
    from src.audit.models import AuditEntry
    from src.auth.usernames import REDACTED

    fields: dict[str, frozenset[str]] = {
        "user_profile": _PROFILE_ALWAYS
        | (frozenset() if employed_before else frozenset({"date_of_birth"})),
    }
    if not employed_before:
        fields["user_address"] = _ADDRESS_FIELDS
    rows = await session.execute(
        select(AuditEntry.id, AuditEntry.record_type, AuditEntry.changes).where(
            AuditEntry.entity_type == "employee",
            AuditEntry.entity_id == str(user_id),
            AuditEntry.record_type.in_(fields),
        )
    )
    for entry_id, record_type, changes in rows.all():
        cleared = fields[record_type]
        redacted = [
            {**c, "old": REDACTED, "new": REDACTED} if c.get("field") in cleared else c
            for c in changes
        ]
        if redacted != list(changes):
            await session.execute(
                update(AuditEntry)
                .where(AuditEntry.id == entry_id)
                .values(changes=redacted)
            )
