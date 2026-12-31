"""A form about a colleague stays open to whoever filed it only while they work for that
organisation. Their own forms stay theirs."""

import uuid
from datetime import date, timedelta

import pytest
from sqlalchemy import or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.auth.models import User
from src.exceptions import AppException, AuthorizationError
from src.hr.absentee.models import AbsenceReason, AbsenteeReport
from src.hr.absentee.service import list_absentee_reports
from src.hr.exceptions import HRPermissionDeniedError, HRValidationError
from src.hr.exchange.schemas import ShiftSwapRequestCreate
from src.hr.exchange.service import create_shift_swap_request
from src.hr.exchange.swap_rules import check_swap_rules
from src.hr.models import EmploymentRecord, EmploymentStatus, Organisation
from src.hr.parking.models import ParkingPermit
from src.hr.parking.service import list_parking_permits
from src.hr.signatures.models import SignedDocument
from src.hr.signatures.service import get_document, list_documents
from src.utils.timezones import local_today
from tests.factories import (
    make_department,
    make_employee,
    make_ready_staff,
    make_user,
)
from tests.hr.test_exchange_service import _payload
from tests.hr.test_exchange_workflow import setup_exchange

NOT_LIVE = pytest.mark.parametrize(
    ("last_day", "status"),
    [
        (-1, EmploymentStatus.ACTIVE),
        (None, EmploymentStatus.TERMINATED),
        (None, EmploymentStatus.INACTIVE),
    ],
    ids=["day after the last day", "ended", "paused"],
)


async def _file(
    db: AsyncSession, filer: User, subject: User, department_id: str
) -> None:
    """One absence, one permit and one signed copy about ``subject``."""
    absence = AbsenteeReport(
        user_id=subject.id,
        department_id=department_id,
        report_date=date(2026, 9, 1),
        reason=AbsenceReason.TIME_OFF,
        submitted_by_user_id=filer.id,
    )
    permit = ParkingPermit(
        user_id=subject.id,
        department_id=department_id,
        vehicle_registration_no="P1234",
        submitted_by_user_id=filer.id,
    )
    db.add_all([absence, permit])
    await db.flush()
    db.add(
        SignedDocument(
            entity_type="absentee_report",
            entity_id=absence.id,
            signer_id=filer.id,
            subject_id=subject.id,
            department_id=department_id,
            signer_name=filer.full_name,
            signature_version=uuid.uuid4(),
            snapshot='{"form":{}}',
            pdf=b"%PDF synthetic",
            sha256="0" * 64,
        )
    )
    await db.commit()


async def _permit_histories(db: AsyncSession, actor: User) -> set[uuid.UUID]:
    """The people whose permits ``actor`` filed or holds, and whose history opens."""
    permits = await db.scalars(
        select(ParkingPermit).where(
            or_(
                ParkingPermit.user_id == actor.id,
                ParkingPermit.submitted_by_user_id == actor.id,
            )
        )
    )
    opened = set()
    for permit in permits.all():
        try:
            await audit_service.list_history(
                session=db,
                actor=actor,
                entity_type="parking_permit",
                entity_id=str(permit.id),
            )
        except AuthorizationError:
            continue
        opened.add(permit.user_id)
    return opened


async def _reads(db: AsyncSession, actor: User) -> dict[str, set[uuid.UUID]]:
    """The people whose forms ``actor`` finds in their own lists."""
    absences, absence_count = await list_absentee_reports(
        session=db, current_user=actor
    )
    permits, permit_count = await list_parking_permits(session=db, current_user=actor)
    copies, copy_count = await list_documents(db, actor, 0, 100)
    assert (absence_count, permit_count, copy_count) == (
        len(absences),
        len(permits),
        len(copies),
    )
    return {
        "absences": {row.user_id for row in absences},
        "permits": {row.user_id for row in permits},
        "signed copies": {row.subject_id for row in copies},
        "permit histories": await _permit_histories(db, actor),
    }


def _each(*people: User) -> dict[str, set[uuid.UUID]]:
    ids = {person.id for person in people}
    return dict.fromkeys(
        ("absences", "permits", "signed copies", "permit histories"), ids
    )


async def _opens(db: AsyncSession, actor: User, document_id: uuid.UUID) -> bool:
    try:
        await get_document(db, actor, document_id)
    except AppException as refused:
        if refused.status_code != 403:
            raise
        return False
    return True


async def _filer(
    db: AsyncSession,
) -> tuple[User, User, EmploymentRecord, dict[uuid.UUID, uuid.UUID]]:
    """Someone who filed for a colleague and for themself, with the signed copies."""
    department = await make_department(db)
    filer, colleague = await make_user(db), await make_user(db)
    employment = await make_employee(db, user=filer, department_id=department.id)
    await make_employee(db, user=colleague, department_id=department.id)
    for subject in (colleague, filer):
        await _file(db, filer, subject, department.id)
    copies, _ = await list_documents(db, filer, 0, 100)
    assert await _reads(db, filer) == _each(filer, colleague)
    return filer, colleague, employment, {row.subject_id: row.id for row in copies}


@NOT_LIVE
async def test_a_filer_who_left_keeps_only_their_own_forms(
    db_async: AsyncSession, last_day: int | None, status: EmploymentStatus
) -> None:
    filer, colleague, employment, copies = await _filer(db_async)

    employment.status = status
    if last_day is not None:
        employment.end_date = local_today() + timedelta(days=last_day)
    await db_async.commit()

    assert await _reads(db_async, filer) == _each(filer)
    assert await _opens(db_async, filer, copies[filer.id])
    assert not await _opens(db_async, filer, copies[colleague.id])
    assert await _reads(db_async, colleague) == _each(colleague)
    assert await _opens(db_async, colleague, copies[colleague.id])


async def test_a_filer_keeps_what_they_filed_through_the_last_day_and_a_transfer(
    db_async: AsyncSession,
) -> None:
    filer, colleague, employment, copies = await _filer(db_async)

    employment.end_date = local_today()
    employment.department_id = (await make_department(db_async)).id
    await db_async.commit()

    assert await _reads(db_async, filer) == _each(filer, colleague)
    assert await _opens(db_async, filer, copies[colleague.id])


async def test_work_for_another_organisation_does_not_count(
    db_async: AsyncSession,
) -> None:
    filer, colleague, employment, copies = await _filer(db_async)
    other = Organisation(id="org_filed_forms", name="Other", code="FILEDFORMS")
    db_async.add(other)
    await db_async.commit()
    elsewhere = await make_department(db_async, organisation_id=other.id)

    employment.organisation_id = other.id
    employment.department_id = elsewhere.id
    await db_async.commit()

    assert await _reads(db_async, filer) == _each(filer)
    assert not await _opens(db_async, filer, copies[colleague.id])


async def test_a_superuser_without_employment_keeps_what_they_filed(
    db_async: AsyncSession,
) -> None:
    department = await make_department(db_async)
    admin = await make_user(db_async, superuser=True)
    colleague = await make_user(db_async)
    await make_employee(db_async, user=colleague, department_id=department.id)
    await _file(db_async, admin, colleague, department.id)

    assert await _reads(db_async, admin) == _each(colleague)


async def _leaves(db: AsyncSession, person: User) -> None:
    """Yesterday was the last day; the daily job has not ended the record yet."""
    await db.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == person.id)
        .values(end_date=local_today() - timedelta(days=1))
    )
    await db.commit()


async def test_an_exchange_needs_two_people_who_work_there(
    db_async: AsyncSession,
) -> None:
    requester, colleague, _, department, _ = await setup_exchange(db_async)
    await _leaves(db_async, colleague)

    with pytest.raises(HRValidationError, match="Both employees must belong"):
        await create_shift_swap_request(
            session=db_async,
            current_user=requester,
            payload=_payload(colleague.id, department.id),
        )


async def test_a_co_approver_must_work_there(db_async: AsyncSession) -> None:
    requester, colleague, _, department, _ = await setup_exchange(db_async)
    third = await make_user(db_async)
    await make_ready_staff(db_async, third, department.id)
    await _leaves(db_async, third)
    payload: ShiftSwapRequestCreate = _payload(colleague.id, department.id)

    with pytest.raises(HRValidationError, match="Co-approvers must be active"):
        await create_shift_swap_request(
            session=db_async,
            current_user=requester,
            payload=payload.model_copy(update={"co_approver_user_ids": [third.id]}),
        )


@pytest.mark.parametrize("as_draft", [True, False], ids=["draft", "sent"])
async def test_the_rule_check_is_for_people_who_work_there(
    db_async: AsyncSession, *, as_draft: bool
) -> None:
    """It reads both people's present shifts, not only the exchange."""
    requester, colleague, manager, department, _ = await setup_exchange(db_async)
    payload = _payload(colleague.id, department.id)
    request = await create_shift_swap_request(
        session=db_async,
        current_user=requester,
        payload=payload.model_copy(update={"as_draft": as_draft}),
    )
    await check_swap_rules(session=db_async, current_user=requester, swap=request)

    await _leaves(db_async, requester)

    with pytest.raises(AppException) as refused:
        await check_swap_rules(session=db_async, current_user=requester, swap=request)
    assert refused.value.status_code == 403
    await check_swap_rules(session=db_async, current_user=manager, swap=request)
    if not as_draft:
        await check_swap_rules(session=db_async, current_user=colleague, swap=request)
    else:
        with pytest.raises(HRPermissionDeniedError):
            await check_swap_rules(
                session=db_async, current_user=colleague, swap=request
            )
