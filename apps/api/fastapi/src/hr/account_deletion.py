"""HR's step in account deletion (``Domain.account_deletion``, #2873).

Moved from ``src/auth/service.py``: auth owns the deletion and imports no
product; this clears the HR personal details it used to clear itself.
"""

import uuid
from collections import defaultdict
from collections.abc import Sequence
from datetime import datetime
from functools import partial
from typing import Any

from sqlalchemy import (
    ColumnElement,
    String,
    cast,
    delete,
    exists,
    func,
    literal,
    or_,
    select,
    tuple_,
    update,
)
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


def _about_requests_of(user_id: uuid.UUID) -> ColumnElement[bool]:
    """The notices about what this person sent for approval.

    A pay period can be sent by one person, returned, and sent again by another. Each
    sending is a workflow instance of its own, and its notices are those from its start
    until the next one of the same record starts."""
    from src.hr.workflow.models import WorkflowInstance
    from src.notifications.models import Notification

    record = (WorkflowInstance.entity_type, WorkflowInstance.entity_id)
    theirs = select(*record).where(WorkflowInstance.requested_by_user_id == user_id)
    sent = (
        select(
            WorkflowInstance.entity_type,
            cast(WorkflowInstance.entity_id, String).label("entity_id"),
            WorkflowInstance.requested_by_user_id.label("sender"),
            WorkflowInstance.created_at.label("since"),
            func.lead(WorkflowInstance.created_at)
            .over(
                partition_by=record,
                order_by=(WorkflowInstance.created_at, WorkflowInstance.id),
            )
            .label("until"),
        )
        .where(tuple_(*record).in_(theirs))
        .subquery()
    )
    return exists().where(
        sent.c.sender == user_id,
        sent.c.entity_type == Notification.entity_type,
        sent.c.entity_id == Notification.entity_id,
        sent.c.since <= Notification.created_at,
        or_(sent.c.until.is_(None), Notification.created_at < sent.c.until),
    )


async def _forget_in_notices(session: AsyncSession, user_id: uuid.UUID) -> None:
    """The notices that approvers, colleagues and HR officers got about the person's
    requests and papers name the person. They stay, and lose their words."""
    from src.hr import notifications
    from src.hr.documents.models import EmployeeDocument
    from src.hr.parking.models import ParkingPermit
    from src.hr.training.models import TrainingRecord
    from src.notifications.named_people import about_records, forget_person

    await forget_person(
        session,
        event_keys=notifications.NAME_THE_REQUESTER,
        about=_about_requests_of(user_id),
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
            about=about_records(
                select(literal(entity_type), cast(model.id, String)).where(
                    model.user_id == user_id
                )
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
    # on a parking permit (``_clear_permits``), and the roster name. The address typed for
    # a leave follows the home address: kept with the employment record, removed with it
    # for anyone else, and by the six-year job (``hr/retention.py``) for former staff.
    leave_values: dict[str, Any] = {"contact_phone": None}
    if not employed_before:
        leave_values["leave_address"] = None
    await session.execute(
        update(LeaveRequest)
        .where(LeaveRequest.user_id == user_id)
        .values(**leave_values)
    )
    await _clear_permits(session, user_id)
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
    phone (and the leave address, for a person with no employment record) and the roster
    name. Rows are found by the ids of the person's own records; the same rule as
    ``_redact_audit``. Those of the permits: ``_clear_permits``."""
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
    roster = await session.execute(
        select(AuditEntry.id, AuditEntry.changes).where(
            AuditEntry.entity_type == "employee",
            AuditEntry.entity_id == str(user_id),
            AuditEntry.record_type == "employment_record",
        )
    )
    await _redact_rows(session, roster.all(), {"roster_name"})


async def _clear_permits(session: AsyncSession, user_id: uuid.UUID) -> None:
    """The phone, and the person's own name as the one who collected the decal, on every
    permit they hold or held and in its audit trail. The permits stay.

    A permit can move to somebody else, so a value belongs to whoever held the permit
    when it was written: that holds for the person of today as for an earlier one. The
    officer types who collected the decal, and it can be anybody. It goes only when it is
    exactly the person's own name; on the permit they hold today, whenever it was typed.

    The permits are locked before anything is read, in id order. A change that is being
    saved finishes first, and is then in the row and in the trail."""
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
    permits = {
        str(permit.id): permit
        for permit in await session.execute(
            select(
                ParkingPermit.id,
                ParkingPermit.user_id,
                ParkingPermit.phone,
                ParkingPermit.received_by,
            )
            .where(ParkingPermit.id.in_([uuid.UUID(i) for i in ids]))
            .order_by(ParkingPermit.id)
            .with_for_update()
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
    names = await _own_names(session, user_id)

    def goes(field: str, value: Any, held: bool, *, holds_now: bool) -> bool:
        if field == "phone":
            return held
        return (
            field == "received_by"
            and (held or holds_now)
            and _plain(str(value)) in names
        )

    # By permit, not by trail: a permit can be older than its trail, and a draft that is
    # gone has only the trail.
    for permit_id in ids:
        permit, rows = permits.get(permit_id), trails[permit_id]
        holder = permit.user_id if permit else None
        person_s = partial(goes, holds_now=holder == user_id)
        for entry_id, changes in redact_while_held(
            rows, person=user_id, holder=holder, goes=person_s
        ):
            await audit_service.redact_changes(
                session, entry_id=entry_id, changes=changes
            )
        if permit is None:
            continue
        writers = last_written_by(rows, holder=holder)
        cleared = [
            field
            for field in ("phone", "received_by")
            if (value := getattr(permit, field)) is not None
            and person_s(field, value, writers[field] == str(user_id))
        ]
        if cleared:
            await session.execute(
                update(ParkingPermit)
                .where(ParkingPermit.id == permit.id)
                .values(dict.fromkeys(cleared))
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
