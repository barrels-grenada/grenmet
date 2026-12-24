"""Deletion clears the contact details inside kept HR records, and their audit copies.

Leave requests, parking permits and the employment record stay (the law and the
employer need them); the phone on a leave request, the phone on a permit and the roster
name go at once, with their copies in the audit trail. The address typed for a leave
follows the home address: kept with the employment record, removed by the six-year job
with its audit copies. Plate, dates, reasons and signed documents are not touched.
"""

import uuid
from datetime import date

import pytest
from sqlalchemy import insert, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth import service
from src.auth.models import User
from src.hr import retention
from src.hr.leave.models import LeaveRequest
from src.hr.models import EmploymentRecord
from src.hr.parking.models import ParkingPermit
from tests.factories import make_department, make_employee, make_user

PHONE = "+14735550188"
PERMIT_PHONE = "+14735550189"
ROSTER = "Rostername Test"
LEAVE_ADDRESS = "7 Leave Lane, Grenville"


async def _kept_records(db: AsyncSession):
    user = await make_user(db)
    department = await make_department(db)
    record = await make_employee(db, user=user, department_id=department.id)
    record.roster_name = ROSTER
    record.end_date = date(2020, 11, 13)
    leave = LeaveRequest(
        user_id=user.id,
        department_id=department.id,
        leave_type="VACATION",
        start_date=date(2019, 5, 1),
        end_date=date(2019, 5, 3),
        reason="Family event",
        contact_phone=PHONE,
        leave_address=LEAVE_ADDRESS,
    )
    permit = ParkingPermit(
        user_id=user.id,
        department_id=department.id,
        submitted_by_user_id=user.id,
        vehicle_registration_no="PLATE1",
        company_name="Test Co",
        phone=PERMIT_PHONE,
    )
    db.add_all([leave, permit])
    await db.commit()
    return user, leave.id, permit.id, record.id


async def _audit_text(db: AsyncSession, entity_type: str, entity_id: str) -> str:
    rows = await db.scalars(
        select(AuditEntry.changes).where(
            AuditEntry.entity_type == entity_type, AuditEntry.entity_id == entity_id
        )
    )
    return " ".join(str(changes) for changes in rows)


async def test_deletion_clears_phones_and_roster_name_and_their_audit_copies(
    db_async: AsyncSession,
) -> None:
    user, leave_id, permit_id, record_id = await _kept_records(db_async)
    user_id = user.id
    assert PHONE in await _audit_text(db_async, "leave_request", str(leave_id))
    assert PERMIT_PHONE in await _audit_text(db_async, "parking_permit", str(permit_id))
    assert ROSTER in await _audit_text(db_async, "employee", str(user_id))

    await service.delete_user(session=db_async, user=user)
    db_async.expire_all()

    leave = await db_async.get(LeaveRequest, leave_id)
    permit = await db_async.get(ParkingPermit, permit_id)
    record = await db_async.get(EmploymentRecord, record_id)
    assert leave is not None
    assert permit is not None
    assert record is not None
    assert leave.contact_phone is None
    assert permit.phone is None
    assert record.roster_name is None
    # What stays: the address typed for the leave (six-year rule), plate, reason.
    assert leave.leave_address == LEAVE_ADDRESS
    assert leave.reason == "Family event"
    assert permit.vehicle_registration_no == "PLATE1"
    assert PHONE not in await _audit_text(db_async, "leave_request", str(leave_id))
    assert PERMIT_PHONE not in await _audit_text(
        db_async, "parking_permit", str(permit_id)
    )
    assert ROSTER not in await _audit_text(db_async, "employee", str(user_id))
    assert LEAVE_ADDRESS in await _audit_text(db_async, "leave_request", str(leave_id))


async def test_the_six_year_job_clears_the_leave_address_and_its_audit_copies(
    db_async: AsyncSession,
) -> None:
    user, leave_id, _permit_id, _record_id = await _kept_records(db_async)
    await service.delete_user(session=db_async, user=user)

    cleared = await retention.clear_expired_personal_details(
        db_async, today=date(2026, 11, 14)
    )
    db_async.expire_all()

    assert cleared >= 1
    leave = await db_async.get(LeaveRequest, leave_id)
    assert leave is not None
    assert leave.leave_address is None
    assert LEAVE_ADDRESS not in await _audit_text(
        db_async, "leave_request", str(leave_id)
    )


async def test_audit_copies_of_a_deleted_draft_and_a_moved_permit_are_redacted(
    db_async: AsyncSession,
) -> None:
    """A record that is gone, or that belongs to somebody else now, is found by its audit
    trail naming the person, not by today's rows."""
    user, _leave_id, _permit_id, _record_id = await _kept_records(db_async)
    other = await make_user(db_async)
    department = await make_department(db_async)
    draft = LeaveRequest(
        user_id=user.id,
        department_id=department.id,
        leave_type="VACATION",
        start_date=date(2019, 6, 1),
        end_date=date(2019, 6, 2),
        reason="Draft",
        contact_phone="+14735550177",
        leave_address="9 Draft Drive",
    )
    moved = ParkingPermit(
        user_id=user.id,
        department_id=department.id,
        submitted_by_user_id=user.id,
        vehicle_registration_no="PLATE2",
        company_name="Moved Co",
        phone="+14735550166",
    )
    db_async.add_all([draft, moved])
    await db_async.commit()
    draft_id = str(draft.id)
    moved_id = str(moved.id)
    await db_async.delete(draft)
    moved.user_id = other.id
    await db_async.commit()
    assert "+14735550177" in await _audit_text(db_async, "leave_request", draft_id)
    assert "+14735550166" in await _audit_text(db_async, "parking_permit", moved_id)

    await service.delete_user(session=db_async, user=user)
    db_async.expire_all()

    assert "+14735550177" not in await _audit_text(db_async, "leave_request", draft_id)
    assert "+14735550166" not in await _audit_text(db_async, "parking_permit", moved_id)


FIRST = "+14735550121"
SECOND = "+14735550122"
SECOND_LATER = "+14735550123"


@pytest.mark.parametrize("phone_moves_too", [True, False])
@pytest.mark.parametrize("deleted", ["first", "second"])
async def test_a_moved_permit_loses_the_phone_of_one_person_only(
    db_async: AsyncSession, deleted: str, phone_moves_too: bool
) -> None:
    """The permit was filed for the first person and handed to the second one, whose phone
    came with the same change or a little later. Each of them can delete the account, and
    the other one's phone stays in the audit trail and on the permit."""
    first = await make_user(db_async)
    second = await make_user(db_async)
    department = await make_department(db_async)
    permit = ParkingPermit(
        user_id=first.id,
        department_id=department.id,
        submitted_by_user_id=first.id,
        vehicle_registration_no="PLATE3",
        phone=FIRST,
    )
    db_async.add(permit)
    await db_async.commit()
    permit_id = permit.id
    permit.user_id = second.id
    if phone_moves_too:
        permit.phone = SECOND
    await db_async.commit()
    for phone in (SECOND, SECOND_LATER):
        permit.phone = phone
        await db_async.commit()
    before = await _audit_text(db_async, "parking_permit", str(permit_id))
    counts = [before.count(phone) for phone in (FIRST, SECOND, SECOND_LATER)]
    assert counts == [2, 2, 1]

    await service.delete_user(
        session=db_async, user=first if deleted == "first" else second
    )
    db_async.expire_all()

    after = await _audit_text(db_async, "parking_permit", str(permit_id))
    phone_now = await db_async.scalar(
        select(ParkingPermit.phone).where(ParkingPermit.id == permit_id)
    )
    left = [after.count(phone) for phone in (FIRST, SECOND, SECOND_LATER)]
    if deleted == "first":
        assert left == [0, 2, 1]
        assert phone_now == SECOND_LATER
    else:
        assert left == [2, 0, 0]
        assert phone_now is None


@pytest.mark.parametrize(
    ("collected_by", "stays"),
    [
        ("Maria Joseph", False),
        ("  maria   JOSEPH ", False),
        ("Maria Ann Joseph", False),
        ("Joseph Maria", True),
        ("Jane Applicant", True),
    ],
)
async def test_who_collected_the_decal_goes_only_when_it_is_the_holder(
    db_async: AsyncSession, collected_by: str, stays: bool
) -> None:
    """The officer types this name, and it can be anybody's. A name that is not exactly
    the holder's stays on the permit, as the delete page says."""
    holder = await make_user(db_async)
    holder.first_name, holder.middle_name, holder.last_name = "Maria", "Ann", "Joseph"
    department = await make_department(db_async)
    permit = ParkingPermit(
        user_id=holder.id,
        department_id=department.id,
        submitted_by_user_id=holder.id,
        vehicle_registration_no="PLATE4",
    )
    db_async.add(permit)
    await db_async.commit()
    permit_id = permit.id
    permit.received_by = collected_by
    await db_async.commit()

    await service.delete_user(session=db_async, user=holder)
    db_async.expire_all()

    left = await db_async.scalar(
        select(ParkingPermit.received_by).where(ParkingPermit.id == permit_id)
    )
    assert left == (collected_by if stays else None)
    trail = await _audit_text(db_async, "parking_permit", str(permit_id))
    assert (collected_by in trail) is stays


async def test_a_holder_with_one_name_is_known_by_it(db_async: AsyncSession) -> None:
    """Somebody signed up as "Maria" only. A whole name that starts with it is another
    person's."""
    holder = await make_user(db_async)
    holder.first_name, holder.last_name = "Maria", ""
    department = await make_department(db_async)
    permits = [
        ParkingPermit(
            user_id=holder.id,
            department_id=department.id,
            submitted_by_user_id=holder.id,
            vehicle_registration_no=f"PLATE{collected_by}",
            received_by=collected_by,
        )
        for collected_by in ("Maria", "Maria Joseph")
    ]
    db_async.add_all(permits)
    await db_async.commit()
    ids = [permit.id for permit in permits]

    await service.delete_user(session=db_async, user=holder)
    db_async.expire_all()

    left = [
        await db_async.scalar(
            select(ParkingPermit.received_by).where(ParkingPermit.id == permit_id)
        )
        for permit_id in ids
    ]
    assert left == [None, "Maria Joseph"]


async def test_the_six_year_job_also_clears_the_address_of_a_deleted_draft(
    db_async: AsyncSession,
) -> None:
    user, _leave_id, _permit_id, _record_id = await _kept_records(db_async)
    department = await make_department(db_async)
    draft = LeaveRequest(
        user_id=user.id,
        department_id=department.id,
        leave_type="VACATION",
        start_date=date(2019, 6, 1),
        end_date=date(2019, 6, 2),
        reason="Draft",
        leave_address="9 Draft Drive",
    )
    db_async.add(draft)
    await db_async.commit()
    draft_id = str(draft.id)
    await db_async.delete(draft)
    await db_async.commit()
    await service.delete_user(session=db_async, user=user)

    await retention.clear_expired_personal_details(db_async, today=date(2026, 11, 14))
    db_async.expire_all()

    assert "9 Draft Drive" not in await _audit_text(db_async, "leave_request", draft_id)


async def test_the_six_year_job_finds_an_address_that_is_in_the_trail_only(
    db_async: AsyncSession,
) -> None:
    """Nothing but a deleted draft: no leave, no home address and no date of birth lead the
    job to this person. After it there is nothing left to find."""
    user = await make_user(db_async)
    department = await make_department(db_async)
    record = await make_employee(db_async, user=user, department_id=department.id)
    record.end_date = date(2020, 11, 13)
    draft = LeaveRequest(
        user_id=user.id,
        department_id=department.id,
        leave_type="VACATION",
        start_date=date(2019, 6, 1),
        end_date=date(2019, 6, 2),
        reason="Draft",
        leave_address="9 Draft Drive",
    )
    db_async.add(draft)
    await db_async.commit()
    draft_id = str(draft.id)
    await db_async.delete(draft)
    await db_async.commit()
    await service.delete_user(session=db_async, user=user)
    assert "9 Draft Drive" in await _audit_text(db_async, "leave_request", draft_id)

    runs = [
        await retention.clear_expired_personal_details(
            db_async, today=date(2026, 11, 14)
        )
        for _ in range(2)
    ]
    db_async.expire_all()

    assert runs == [1, 0]
    assert "9 Draft Drive" not in await _audit_text(db_async, "leave_request", draft_id)


@pytest.mark.parametrize("second_writes", [False, True])
async def test_a_moved_permit_keeps_only_what_its_holder_of_today_wrote(
    db_async: AsyncSession, second_writes: bool
) -> None:
    """The permit is handed over as it is, with the phone of the first person and their name
    as the one who collected the decal. Both go with the first person's account. What was
    written after the move stays."""
    first = await make_user(db_async)
    first.first_name, first.last_name = "Maria", "Joseph"
    second = await make_user(db_async)
    department = await make_department(db_async)
    permit = ParkingPermit(
        user_id=first.id,
        department_id=department.id,
        submitted_by_user_id=first.id,
        vehicle_registration_no="PLATE5",
        phone=FIRST,
        received_by="Maria Joseph",
    )
    db_async.add(permit)
    await db_async.commit()
    permit_id, second_id = permit.id, second.id
    permit.user_id = second_id
    await db_async.commit()
    if second_writes:
        permit.phone, permit.received_by = SECOND, "Kim Charles"
        await db_async.commit()

    await service.delete_user(session=db_async, user=first)
    db_async.expire_all()

    kept = (SECOND, "Kim Charles") if second_writes else (None, None)
    row = await db_async.get(ParkingPermit, permit_id)
    assert row is not None
    assert row.user_id == second_id
    assert (row.phone, row.received_by) == kept
    trail = await _audit_text(db_async, "parking_permit", str(permit_id))
    assert FIRST not in trail
    assert "Maria Joseph" not in trail
    assert (SECOND in trail) is second_writes


async def _moved_permit(
    db: AsyncSession, **typed: str
) -> tuple[ParkingPermit, User, User]:
    """Filed for the first person with ``typed`` on it, then handed over as it was."""
    first = await make_user(db)
    second = await make_user(db)
    second.first_name, second.last_name = "Kim", "Charles"
    department = await make_department(db)
    permit = ParkingPermit(
        user_id=first.id,
        department_id=department.id,
        submitted_by_user_id=first.id,
        vehicle_registration_no="PLATE8",
        **typed,
    )
    db.add(permit)
    await db.commit()
    permit.user_id = second.id
    await db.commit()
    return permit, first, second


async def test_the_person_of_today_does_not_take_an_earlier_number_along(
    db_async: AsyncSession,
) -> None:
    """The number on the permit is still the first person's when the second one leaves."""
    permit, _first, second = await _moved_permit(db_async, phone=FIRST)
    permit_id = permit.id

    await service.delete_user(session=db_async, user=second)
    db_async.expire_all()

    row = await db_async.get_one(ParkingPermit, permit_id)
    assert row.phone == FIRST
    assert FIRST in await _audit_text(db_async, "parking_permit", str(permit_id))


async def test_the_own_name_of_the_person_of_today_goes_whenever_it_was_typed(
    db_async: AsyncSession,
) -> None:
    """The officer typed who collected the decal first, and then for whom the permit is."""
    permit, _first, second = await _moved_permit(db_async, received_by="Kim Charles")
    permit_id = permit.id
    assert "Kim Charles" in await _audit_text(
        db_async, "parking_permit", str(permit_id)
    )

    await service.delete_user(session=db_async, user=second)
    db_async.expire_all()

    row = await db_async.get_one(ParkingPermit, permit_id)
    assert row.received_by is None
    assert "Kim Charles" not in await _audit_text(
        db_async, "parking_permit", str(permit_id)
    )


async def test_a_permit_without_a_trail_loses_the_number_of_its_holder(
    db_async: AsyncSession,
) -> None:
    """Older than the audit trail, so no row says who wrote the number."""
    user = await make_user(db_async)
    department = await make_department(db_async)
    permit_id = uuid.uuid4()
    await db_async.execute(
        insert(ParkingPermit).values(
            id=permit_id,
            user_id=user.id,
            department_id=department.id,
            submitted_by_user_id=user.id,
            vehicle_registration_no="PLATE10",
            phone=PERMIT_PHONE,
        )
    )
    await db_async.commit()
    assert await _audit_text(db_async, "parking_permit", str(permit_id)) == ""

    await service.delete_user(session=db_async, user=user)
    db_async.expire_all()

    assert (await db_async.get_one(ParkingPermit, permit_id)).phone is None
