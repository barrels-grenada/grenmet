"""#2274: a move to another department leaves no grade of the old one.

A grade belongs to one department. The Users page move (PATCH employment) clears
the old grade, and the HR Setup list shows a grade only in its own department, so
a person moved before this change shows none either, and the staff credential's
old grade does not come back.
"""

import uuid

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.baseline import service as baseline_service
from src.baseline.console_guard import TRUSTED
from src.hr import service
from src.hr.models import Grade
from src.hr.schemas import EmploymentUpdate
from src.staff.models import EmploymentRecord, StaffCredential
from tests.factories import make_department, make_employee, make_user

FROM_DEPT, TO_DEPT = "dept_emg_from", "dept_emg_to"
FROM_GRADE, TO_GRADE = "GRADE_EMG_FROM", "GRADE_EMG_TO"
FROM_LABEL = "Observer Grade"


async def _person(db: AsyncSession) -> tuple[uuid.UUID, uuid.UUID]:
    """A superuser and a person in FROM_DEPT with its grade on both rows."""
    for dept, grade, label in (
        (FROM_DEPT, FROM_GRADE, FROM_LABEL),
        (TO_DEPT, TO_GRADE, "Forecaster Grade"),
    ):
        await make_department(db, dept)
        if await db.get(Grade, grade) is None:
            db.add(
                Grade(
                    id=grade, department_id=dept, code=grade[-8:], label=label, rank=1
                )
            )
    await db.commit()
    caller = await make_user(db, superuser=True)
    person = await make_user(db)
    record = await make_employee(
        db, user=person, department_id=FROM_DEPT, position=FROM_LABEL
    )
    record.grade_id = FROM_GRADE
    db.add(
        StaffCredential(user_id=person.id, department_id=FROM_DEPT, grade_id=FROM_GRADE)
    )
    await db.commit()
    return caller.id, person.id


async def _move(db: AsyncSession, caller_id, person_id, **fields) -> None:
    caller = await db.get(User, caller_id)
    assert caller is not None
    await service.update_employment_for_user(
        session=db,
        current_user=caller,
        target_user_id=person_id,
        employment_update=EmploymentUpdate(**fields),
        console_guard=TRUSTED,
    )


async def _listed(db: AsyncSession, person_id):
    rows = await baseline_service.list_staff(db, "gaa", user_id=person_id)
    assert len(rows) == 1
    return rows[0]


async def _record(db: AsyncSession, person_id) -> EmploymentRecord:
    db.expire_all()
    record = await db.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == person_id)
    )
    assert record is not None
    return record


@pytest.mark.asyncio
async def test_a_move_clears_the_grade_and_the_old_credential_grade_does_not_return(
    db_async: AsyncSession,
) -> None:
    caller_id, person_id = await _person(db_async)

    await _move(db_async, caller_id, person_id, department_id=TO_DEPT)

    record = await _record(db_async, person_id)
    assert record.department_id == TO_DEPT
    assert record.grade_id is None
    assert record.position is None
    listed = await _listed(db_async, person_id)
    assert listed.department_id == TO_DEPT
    assert listed.grade_id == ""


@pytest.mark.asyncio
async def test_a_position_named_in_the_move_is_kept_and_other_fields_are_saved(
    db_async: AsyncSession,
) -> None:
    caller_id, person_id = await _person(db_async)

    await _move(
        db_async,
        caller_id,
        person_id,
        department_id=TO_DEPT,
        position="Acting Forecaster",
        employee_number="EMG-0001",
    )

    record = await _record(db_async, person_id)
    assert record.grade_id is None
    assert record.position == "Acting Forecaster"
    assert record.employee_number == "EMG-0001"


@pytest.mark.asyncio
async def test_a_position_that_is_not_the_old_grade_label_stays(
    db_async: AsyncSession,
) -> None:
    caller_id, person_id = await _person(db_async)
    record = await _record(db_async, person_id)
    record.position = "Head of Observations"
    await db_async.commit()

    await _move(db_async, caller_id, person_id, department_id=TO_DEPT)

    assert (await _record(db_async, person_id)).position == "Head of Observations"


@pytest.mark.asyncio
async def test_a_person_moved_before_shows_no_grade_of_the_old_department(
    db_async: AsyncSession,
) -> None:
    """Rows as the old move left them: new department, old grade on both rows."""
    _, person_id = await _person(db_async)
    record = await _record(db_async, person_id)
    record.department_id = TO_DEPT
    await db_async.commit()

    listed = await _listed(db_async, person_id)

    assert listed.department_id == TO_DEPT
    assert listed.grade_id == ""


@pytest.mark.asyncio
async def test_the_credential_grade_shows_when_the_employment_has_none_in_its_department(
    db_async: AsyncSession,
) -> None:
    _, person_id = await _person(db_async)
    record = await _record(db_async, person_id)
    record.grade_id = None
    await db_async.commit()

    assert (await _listed(db_async, person_id)).grade_id == FROM_GRADE


@pytest.mark.asyncio
async def test_a_grade_of_the_same_department_stays_and_a_change_without_a_move_keeps_it(
    db_async: AsyncSession,
) -> None:
    caller_id, person_id = await _person(db_async)

    await _move(
        db_async, caller_id, person_id, department_id=FROM_DEPT, employee_number="EMG-7"
    )

    record = await _record(db_async, person_id)
    assert record.grade_id == FROM_GRADE
    assert record.position == FROM_LABEL
    assert (await _listed(db_async, person_id)).grade_id == FROM_GRADE
