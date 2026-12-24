"""HR's step in account deletion (``Domain.account_deletion``, #2873).

Moved from ``src/auth/service.py``: auth owns the deletion and imports no
product; this clears the HR personal details it used to clear itself.
"""

import uuid
from collections import defaultdict
from collections.abc import Sequence
from datetime import datetime
from typing import Any

from sqlalchemy import String, cast, delete, literal, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.account_deletion import AccountDeletion, AfterAccessEnds


async def on_account_deleted(
    session: AsyncSession, deletion: AccountDeletion
) -> AfterAccessEnds:
    """Clear the person's HR personal details once their access has ended."""

    async def clear() -> None:
        await _clear_hr_personal_details(session, deletion.user_id, deletion.now)
        await _forget_in_notices(session, deletion.user_id)

    return clear


async def _forget_in_notices(session: AsyncSession, user_id: uuid.UUID) -> None:
    """The notices that approvers, colleagues and HR officers got about the person's
    requests and papers name the person. They stay, and lose their words."""
    from src.hr import notifications
    from src.hr.documents.models import EmployeeDocument
    from src.hr.parking.models import ParkingPermit
    from src.hr.training.models import TrainingRecord
    from src.hr.workflow.models import WorkflowInstance
    from src.notifications.named_people import forget_person

    await forget_person(
        session,
        event_keys=notifications.NAME_THE_REQUESTER,
        records=select(
            WorkflowInstance.entity_type, cast(WorkflowInstance.entity_id, String)
        ).where(WorkflowInstance.requested_by_user_id == user_id),
    )
    owned: tuple[tuple[str, str, Any], ...] = (
        ("document.expiring", "employee_document", EmployeeDocument),
        ("training.expiring", "training_record", TrainingRecord),
        ("parking.insurance_expiring", "parking_permit", ParkingPermit),
    )
    for event_key, entity_type, model in owned:
        await forget_person(
            session,
            event_keys=(event_key,),
            records=select(literal(entity_type), cast(model.id, String)).where(
                model.user_id == user_id
            ),
        )


async def _clear_hr_personal_details(
    session: AsyncSession, user_id: uuid.UUID, now: datetime
) -> None:
    """Owner decision (14 Nov 2026), ADR-0058 section 7. Contact details always go.
    Date of birth and the address are kept for a person who has or had an employment
    record, for six years after employment ends (provisional, pending GAA), and removed
    for anyone else. Employment, pay, leave and attendance records are not touched.

    Core statements, not ORM changes: the HR audit tracks these tables, and an ORM
    change would store the old phone number or birth date in the audit trail."""
    from src.hr.leave.models import LeaveRequest
    from src.hr.models import UserAddress, UserProfile
    from src.hr.parking.models import ParkingPermit
    from src.hr.signatures.models import SavedSignature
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
    # Contact details inside records that stay: the phone typed on a leave request and
    # on a parking permit, and the roster name. The address typed for a leave follows
    # the home address: kept with the employment record, removed with it for anyone
    # else, and by the six-year job (``hr/retention.py``) for former staff.
    leave_values: dict[str, Any] = {"contact_phone": None}
    if not employed_before:
        leave_values["leave_address"] = None
    await session.execute(
        update(LeaveRequest)
        .where(LeaveRequest.user_id == user_id)
        .values(**leave_values)
    )
    await session.execute(
        update(ParkingPermit).where(ParkingPermit.user_id == user_id).values(phone=None)
    )
    # Who collected the decal is typed by the officer and can be anybody. It goes only
    # when it is the holder's own name.
    names = await _own_names(session, user_id)
    collected = await session.execute(
        select(ParkingPermit.id, ParkingPermit.received_by).where(
            ParkingPermit.user_id == user_id, ParkingPermit.received_by.is_not(None)
        )
    )
    await session.execute(
        update(ParkingPermit)
        .where(ParkingPermit.id.in_([i for i, by in collected if _plain(by) in names]))
        .values(received_by=None)
    )
    await session.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == user_id)
        .values(roster_name=None)
    )
    # The saved picture of the person's hand goes; the person can delete it alone at
    # any time, so it is theirs. Signed documents keep their own copy (``snapshot``,
    # ``pdf``) as the employer's evidence and still render and verify without it.
    await session.execute(
        delete(SavedSignature).where(SavedSignature.user_id == user_id)
    )
    await _redact_audit(session, user_id, employed_before=employed_before)


def _plain(name: str) -> str:
    return " ".join(name.split()).casefold()


async def _own_names(session: AsyncSession, user_id: uuid.UUID) -> set[str]:
    """The person's name as an officer would write it out: with or without a middle name,
    or the name they prefer, and for somebody with one name that one. Read before the
    account row is emptied."""
    from src.auth.models import User

    user = await session.get_one(User, user_id)
    last = user.last_name
    written = [(user.first_name, last), (user.first_name, user.middle_name, last)]
    if user.preferred_name:
        written.append((user.preferred_name, last))
    names = {_plain(" ".join(part for part in parts if part)) for parts in written}
    return names - {""}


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
    from src.audit import service as audit_service
    from src.audit.models import AuditEntry
    from src.auth.usernames import REDACTED

    fields: dict[str, frozenset[str]] = {
        "user_profile": _PROFILE_ALWAYS
        | (frozenset() if employed_before else frozenset({"date_of_birth"})),
    }
    if not employed_before:
        fields["user_address"] = _ADDRESS_FIELDS
    await _redact_record_audit(session, user_id, employed_before=employed_before)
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
            await audit_service.redact_changes(
                session, entry_id=entry_id, changes=redacted
            )


async def _redact_record_audit(
    session: AsyncSession, user_id: uuid.UUID, *, employed_before: bool
) -> None:
    """The audit copies of the contact details cleared inside kept records: the leave
    phone (and the leave address, for a person with no employment record), the permit
    (``_redact_permit_audit``) and the roster name. Rows are found by the ids of the
    person's own records; the same rule as ``_redact_audit``."""
    from src.audit.models import AuditEntry

    leave_fields = {"contact_phone"} | (set() if employed_before else {"leave_address"})
    from src.hr.personal_audit import record_ids

    leave = await session.execute(
        select(AuditEntry.id, AuditEntry.changes).where(
            AuditEntry.entity_type == "leave_request",
            AuditEntry.record_type == "leave_request",
            AuditEntry.entity_id.in_(
                await record_ids(session, "leave_request", [user_id])
            ),
        )
    )
    await _redact_rows(session, leave.all(), leave_fields)
    await _redact_permit_audit(session, user_id)
    roster = await session.execute(
        select(AuditEntry.id, AuditEntry.changes).where(
            AuditEntry.entity_type == "employee",
            AuditEntry.entity_id == str(user_id),
            AuditEntry.record_type == "employment_record",
        )
    )
    await _redact_rows(session, roster.all(), {"roster_name"})


async def _redact_permit_audit(session: AsyncSession, user_id: uuid.UUID) -> None:
    """The person's phone, and their own name as the one who collected the decal, in the
    trail of every permit they held at any time. A permit can move to somebody else, so
    each trail is read in the order it was written. A value that still stands on a permit
    of somebody else goes too when it was written while the person held it."""
    from src.audit import service as audit_service
    from src.audit.models import AuditEntry
    from src.hr.parking.models import ParkingPermit
    from src.hr.personal_audit import (
        Row,
        last_written_by,
        record_ids,
        redact_while_held,
    )

    ids = await record_ids(session, "parking_permit", [user_id])
    names = await _own_names(session, user_id)
    live = {
        str(permit.id): permit
        for permit in await session.execute(
            select(
                ParkingPermit.id,
                ParkingPermit.user_id,
                ParkingPermit.phone,
                ParkingPermit.received_by,
            ).where(ParkingPermit.id.in_([uuid.UUID(i) for i in ids]))
        )
    }
    trails: dict[str, list[Row]] = defaultdict(list)
    for permit_id, entry_id, changes in await session.execute(
        select(AuditEntry.entity_id, AuditEntry.id, AuditEntry.changes)
        .where(
            AuditEntry.entity_type == "parking_permit",
            AuditEntry.record_type == "parking_permit",
            AuditEntry.entity_id.in_(ids),
        )
        .order_by(AuditEntry.created_at, AuditEntry.id)
    ):
        trails[permit_id].append((entry_id, changes))

    def goes(field: str, value: Any) -> bool:
        return field == "phone" or (
            field == "received_by" and _plain(str(value)) in names
        )

    for permit_id, rows in trails.items():
        permit = live.get(permit_id)
        holder = permit.user_id if permit else None
        for entry_id, changes in redact_while_held(
            rows, person=user_id, holder=holder, goes=goes
        ):
            await audit_service.redact_changes(
                session, entry_id=entry_id, changes=changes
            )
        if permit is None or holder == user_id:
            continue  # gone, or cleared with the person's own permits
        writers = last_written_by(rows, holder=holder)
        theirs = [
            field
            for field, value in (
                ("phone", permit.phone),
                ("received_by", permit.received_by),
            )
            if value is not None
            and writers[field] == str(user_id)
            and goes(field, value)
        ]
        if theirs:
            await session.execute(
                update(ParkingPermit)
                .where(ParkingPermit.id == permit.id)
                .values(dict.fromkeys(theirs))
            )


async def _redact_rows(
    session: AsyncSession, rows: Sequence[Any], fields: set[str]
) -> None:
    from src.audit import service as audit_service
    from src.auth.usernames import REDACTED

    for entry_id, changes in rows:
        redacted = [
            {**c, "old": REDACTED, "new": REDACTED} if c.get("field") in fields else c
            for c in changes
        ]
        if redacted != list(changes):
            await audit_service.redact_changes(
                session, entry_id=entry_id, changes=redacted
            )
