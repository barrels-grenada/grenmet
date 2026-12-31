"""The lists of filed forms can be kept to one organisation, and whoever writes status
reports finds their own again."""

from datetime import date

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.exceptions import AuthorizationError
from src.hr.absentee.models import AbsenceReason, AbsenteeReport
from src.hr.absentee.service import list_absentee_reports
from src.hr.dailystatus.models import StatusReport
from src.hr.dailystatus.service import (
    list_status_reports,
    read_status_report_details,
)
from src.hr.exceptions import HRPermissionDeniedError
from src.hr.exchange.models import ShiftSwapRequest
from src.hr.exchange.service import list_my_shift_swap_requests
from src.hr.models import Organisation
from src.orm import Base
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)

DAY = date(2027, 1, 4)


async def _two_organisations(db: AsyncSession) -> tuple[str, str]:
    """A department here and one in another organisation."""
    other = Organisation(id="other-forms", code="OTHERFORMS", name="Other")
    db.add(other)
    await db.flush()
    here = await make_department(db)
    there = await make_department(db, organisation_id=other.id)
    return here.id, there.id


async def _save(db: AsyncSession, *rows: Base) -> None:
    db.add_all(rows)
    await db.commit()


def _status(author: User, department_id: str) -> StatusReport:
    return StatusReport(
        department_id=department_id,
        report_date=DAY,
        shift_code="M",
        submitted_by_user_id=author.id,
    )


async def _with_key(db: AsyncSession, key: str, department_id: str) -> User:
    user = await make_user(db)
    await make_employee(db, user=user, department_id=department_id)
    role, _ = await make_role_with_permission(db, key)
    await assign_role(db, user=user, role=role)
    return user


async def test_own_absences_and_exchanges_of_one_organisation(
    db_async: AsyncSession,
) -> None:
    here, there = await _two_organisations(db_async)
    author, colleague = await make_user(db_async), await make_user(db_async)
    for department_id in (here, there):
        await _save(
            db_async,
            AbsenteeReport(
                user_id=author.id,
                department_id=department_id,
                report_date=DAY,
                reason=AbsenceReason.TIME_OFF,
                submitted_by_user_id=author.id,
            ),
            ShiftSwapRequest(
                requesting_user_id=author.id,
                counterpart_user_id=colleague.id,
                department_id=department_id,
                source_date=DAY,
                source_shift_code="M",
                target_date=DAY,
                target_shift_code="E",
            ),
        )
    for read in (list_absentee_reports, list_my_shift_swap_requests):
        _, everywhere = await read(session=db_async, current_user=author)
        rows, total = await read(
            session=db_async, current_user=author, organisation_id="gaa"
        )
        assert (everywhere, total) == (2, 1)
        assert [row.department_id for row in rows] == [here]


async def test_a_reader_keeps_status_reports_to_one_organisation(
    db_async: AsyncSession,
) -> None:
    here, there = await _two_organisations(db_async)
    reader = await _with_key(db_async, "status.report.read", here)
    await _save(db_async, _status(reader, here), _status(reader, there))
    _, everywhere = await list_status_reports(session=db_async, current_user=reader)
    rows, total = await list_status_reports(
        session=db_async, current_user=reader, organisation_id="gaa"
    )
    assert (everywhere, total) == (2, 1)
    assert [row.department_id for row in rows] == [here]


async def test_a_writer_opens_only_their_own_status_reports(
    db_async: AsyncSession,
) -> None:
    here, there = await _two_organisations(db_async)
    writer = await _with_key(db_async, "status.report.create", here)
    colleague = await _with_key(db_async, "status.report.create", here)
    own, elsewhere, other = (
        _status(writer, here),
        _status(writer, there),
        _status(colleague, here),
    )
    await _save(db_async, own, elsewhere, other)
    rows, total = await list_status_reports(session=db_async, current_user=writer)
    assert ([row.id for row in rows], total) == ([own.id], 1)
    found, _ = await read_status_report_details(
        session=db_async, current_user=writer, report_id=own.id
    )
    assert found.id == own.id
    # A colleague's, and their own at an organisation they do not work for.
    for report in (other, elsewhere):
        with pytest.raises(HRPermissionDeniedError):
            await read_status_report_details(
                session=db_async, current_user=writer, report_id=report.id
            )


async def test_status_reports_need_one_of_the_two_keys(db_async: AsyncSession) -> None:
    nobody = await make_user(db_async)
    with pytest.raises(AuthorizationError):
        await list_status_reports(session=db_async, current_user=nobody)
