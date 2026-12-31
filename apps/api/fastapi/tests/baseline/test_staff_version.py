"""#2274: HR Setup says which stored state of a person it showed.

``StaffSetup.version`` is an opaque hash of what the two HR Setup forms can change.
``expected_version`` on the details form (PUT) and on Add staff (POST) makes the API
refuse a page older than the stored state with a 409, before anything is written.
"""

import asyncio
import uuid
from datetime import date, timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.models import RoleAssignmentScope, User, UserRoleAssignment
from src.auth.utils import create_access_token
from src.baseline import service
from src.baseline.console_guard import TRUSTED
from src.baseline.schemas import StaffInput
from src.baseline.staff_version import STALE_MESSAGE
from src.database import async_session_factory
from src.exceptions import AppException
from src.hr.models import Grade
from src.hr.schemas import EmploymentUpdate
from src.notifications.models import OutboundEmail
from src.staff.models import (
    EmploymentRecord,
    EmploymentType,
    StaffCredential,
)
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)

ADD = "/api/v1/hr/org/staff"
SETUP = "/api/v1/hr/setup/staff/{}"
DEPT, OTHER_DEPT = "dept_ver_a", "dept_ver_b"
GRADE, OTHER_GRADE = "GRADE_VER_A", "GRADE_VER_B"


def _headers(user_id: uuid.UUID) -> dict[str, str]:
    token = create_access_token(user_id, expires_delta=timedelta(minutes=5))
    return {"Authorization": f"Bearer {token}"}


async def _seed(db: AsyncSession) -> tuple[User, User]:
    """A superuser and a person in DEPT with a credential and an employment."""
    for dept, grade in ((DEPT, GRADE), (OTHER_DEPT, OTHER_GRADE)):
        await make_department(db, dept)
        if await db.get(Grade, grade) is None:
            db.add(
                Grade(id=grade, department_id=dept, code=grade[-5:], label="G", rank=1)
            )
    await db.commit()
    caller = await make_user(db, superuser=True)
    person = await make_user(db)
    record = await make_employee(db, user=person, department_id=DEPT)
    record.grade_id = GRADE
    db.add(StaffCredential(user_id=person.id, department_id=DEPT, grade_id=GRADE))
    await db.commit()
    await db.refresh(caller)
    await db.refresh(person)
    return caller, person


async def _version(db: AsyncSession, person_id: uuid.UUID) -> str:
    rows = await service.list_staff(db, "gaa", user_id=person_id)
    return rows[0].version


def _same(version: str | None = None, **extra: object) -> dict[str, object]:
    body: dict[str, object] = {"department_id": DEPT, "grade_id": GRADE, **extra}
    if version is not None:
        body["expected_version"] = version
    return body


async def _audit_count(db: AsyncSession, person_id: uuid.UUID) -> int:
    return (
        await db.scalar(
            select(func.count())
            .select_from(AuditEntry)
            .where(
                AuditEntry.record_type == "staff.setup",
                AuditEntry.entity_id == str(person_id),
            )
        )
    ) or 0


@pytest.mark.asyncio
async def test_every_listed_person_has_a_version_also_without_an_employment(
    db_async: AsyncSession,
) -> None:
    _, person = await _seed(db_async)
    pid = person.id
    bare = await make_user(db_async)
    bare_id = bare.id
    db_async.add(StaffCredential(user_id=bare_id, department_id=DEPT, grade_id=GRADE))
    await db_async.commit()

    assert await _version(db_async, pid)
    assert await _version(db_async, bare_id)
    assert await _version(db_async, bare_id) != await _version(db_async, pid)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("employee_number", "VER-0001"),
        ("employment_type", EmploymentType.FULL_TIME),
        ("start_date", date(2020, 1, 1)),
        ("continuous_service_date", date(2019, 1, 1)),
        ("probation_end_date", date(2021, 1, 1)),
        ("probation_completed_date", date(2020, 12, 1)),
        ("service_details_source", "Personnel file"),
        ("grade_id", OTHER_GRADE),
        ("department_id", OTHER_DEPT),
    ],
)
async def test_each_field_of_the_forms_changes_the_version(
    db_async: AsyncSession, field: str, value: object
) -> None:
    _, person = await _seed(db_async)
    pid = person.id
    before = await _version(db_async, pid)

    await db_async.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == pid)
        .values({field: value})
    )
    await db_async.commit()
    db_async.expire_all()

    assert await _version(db_async, pid) != before


@pytest.mark.asyncio
async def test_supervisor_and_mailbox_change_the_version_status_does_not(
    db_async: AsyncSession,
) -> None:
    _, person = await _seed(db_async)
    pid = person.id
    boss = await make_user(db_async)
    boss_id = boss.id
    await make_employee(db_async, user=boss, department_id=DEPT)
    before = await _version(db_async, pid)

    await db_async.execute(
        update(StaffCredential)
        .where(StaffCredential.user_id == pid)
        .values(mailbox_ready=True)
    )
    await db_async.commit()
    db_async.expire_all()
    with_mailbox = await _version(db_async, pid)
    await db_async.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == pid)
        .values(supervisor_id=boss_id)
    )
    await db_async.commit()
    db_async.expire_all()
    with_boss = await _version(db_async, pid)
    await db_async.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == pid)
        .values(position="Somebody else")
    )
    await db_async.commit()
    db_async.expire_all()

    assert len({before, with_mailbox, with_boss}) == 3
    assert await _version(db_async, pid) == with_boss


@pytest.mark.asyncio
async def test_a_move_on_the_users_page_changes_the_version(
    db_async: AsyncSession,
) -> None:
    from src.hr import service as hr_service

    caller, person = await _seed(db_async)
    pid = person.id
    before = await _version(db_async, pid)

    await hr_service.update_employment_for_user(
        session=db_async,
        current_user=caller,
        target_user_id=pid,
        employment_update=EmploymentUpdate(department_id=OTHER_DEPT),
        console_guard=TRUSTED,
    )

    assert await _version(db_async, pid) != before


@pytest.mark.asyncio
async def test_the_present_version_saves_and_none_saves(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    caller, person = await _seed(db_async)
    cid, pid = caller.id, person.id
    present = await _version(db_async, pid)

    first = await async_client.put(
        SETUP.format(pid),
        json=_same(present, employee_number="VER-1"),
        headers=_headers(cid),
    )
    second = await async_client.put(
        SETUP.format(pid),
        json=_same(employee_number="VER-2"),
        headers=_headers(cid),
    )

    assert first.status_code == 200, first.text
    assert second.status_code == 200, second.text


@pytest.mark.asyncio
async def test_an_old_version_is_refused_on_the_details_form_and_nothing_changes(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    caller, person = await _seed(db_async)
    cid, pid = caller.id, person.id
    role, _ = await make_role_with_permission(db_async, "profile.read")
    grant = await assign_role(
        db_async, user=person, role=role, scope=RoleAssignmentScope.SELF
    )
    grant_id = grant.id
    old = await _version(db_async, pid)
    await db_async.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == pid)
        .values(employee_number="VER-NEW")
    )
    await db_async.commit()
    audits = await _audit_count(db_async, pid)

    response = await async_client.put(
        SETUP.format(pid),
        json={
            "department_id": OTHER_DEPT,
            "grade_id": OTHER_GRADE,
            "expected_version": old,
        },
        headers=_headers(cid),
    )

    assert response.status_code == 409, response.text
    assert response.json()["detail"] == STALE_MESSAGE
    db_async.expire_all()
    record = await db_async.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == pid)
    )
    assert record is not None
    assert (record.department_id, record.grade_id) == (DEPT, GRADE)
    credential = await db_async.get(StaffCredential, pid)
    assert credential is not None
    assert (credential.department_id, credential.grade_id) == (DEPT, GRADE)
    assert await _audit_count(db_async, pid) == audits
    kept = await db_async.get(UserRoleAssignment, grant_id)
    assert kept is not None
    assert kept.effective_to is None


@pytest.mark.asyncio
async def test_an_old_version_is_refused_on_add_staff_with_no_role_and_no_mail(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    caller, person = await _seed(db_async)
    cid, pid, email = caller.id, person.id, person.email
    role, _ = await make_role_with_permission(db_async, "profile.read")
    role_id = role.id
    old = await _version(db_async, pid)
    await db_async.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == pid)
        .values(employee_number="VER-NEW")
    )
    await db_async.commit()
    mails = await db_async.scalar(select(func.count()).select_from(OutboundEmail))

    response = await async_client.post(
        ADD,
        json={
            "email": email,
            "department_id": OTHER_DEPT,
            "grade_id": OTHER_GRADE,
            "role_ids": [str(role_id)],
            "expected_version": old,
        },
        headers=_headers(cid),
    )

    assert response.status_code == 409, response.text
    assert response.json()["detail"] == STALE_MESSAGE
    db_async.expire_all()
    record = await db_async.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == pid)
    )
    assert record is not None
    assert record.department_id == DEPT
    granted = await db_async.scalar(
        select(func.count())
        .select_from(UserRoleAssignment)
        .where(UserRoleAssignment.user_id == pid, UserRoleAssignment.role_id == role_id)
    )
    assert granted == 0
    assert (
        await db_async.scalar(select(func.count()).select_from(OutboundEmail)) == mails
    )
    assert await _audit_count(db_async, pid) == 0


@pytest.mark.asyncio
async def test_a_stale_page_is_caught_even_when_the_session_already_holds_the_old_rows(
    db_async: AsyncSession,
) -> None:
    """The check reads the rows fresh: the identity map must not hide a change."""
    caller, person = await _seed(db_async)
    pid = person.id
    old = await _version(db_async, pid)
    # Held, so the session keeps the old row in its identity map.
    held = await db_async.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == pid)
    )
    assert held is not None
    await db_async.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == pid)
        .values(employee_number="VER-BEHIND")
        .execution_options(synchronize_session=False)
    )

    with pytest.raises(AppException) as raised:
        await service.save_staff(
            db_async,
            caller,
            pid,
            StaffInput(department_id=DEPT, grade_id=GRADE, expected_version=old),
            console_guard=TRUSTED,
        )

    assert raised.value.status_code == 409
    assert held.user_id == pid


async def _save_on_own_connection(
    caller_id: uuid.UUID, person_id: uuid.UUID, version: str, number: str
) -> str:
    async with async_session_factory() as session:
        caller = await session.get(User, caller_id)
        assert caller is not None
        try:
            await service.save_staff(
                session,
                caller,
                person_id,
                StaffInput(
                    department_id=DEPT,
                    grade_id=GRADE,
                    employee_number=number,
                    expected_version=version,
                ),
                console_guard=TRUSTED,
            )
        except AppException as error:
            await session.rollback()
            return str(error.status_code)
        return "saved"


@pytest.mark.asyncio
async def test_two_pages_on_the_same_version_at_the_same_moment_one_wins(
    db_async: AsyncSession,
) -> None:
    caller, person = await _seed(db_async)
    cid, pid = caller.id, person.id
    seen = await _version(db_async, pid)

    outcomes = await asyncio.wait_for(
        asyncio.gather(
            _save_on_own_connection(cid, pid, seen, "VER-ONE"),
            _save_on_own_connection(cid, pid, seen, "VER-TWO"),
        ),
        30,
    )

    assert sorted(outcomes) == ["409", "saved"]
    db_async.expire_all()
    record = await db_async.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == pid)
    )
    assert record is not None
    assert record.employee_number in {"VER-ONE", "VER-TWO"}


@pytest.mark.asyncio
async def test_two_pages_on_the_same_version_one_after_the_other_one_wins(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    caller, person = await _seed(db_async)
    cid, pid = caller.id, person.id
    seen = await _version(db_async, pid)

    won = await async_client.put(
        SETUP.format(pid),
        json=_same(seen, employee_number="VER-ONE"),
        headers=_headers(cid),
    )
    lost = await async_client.put(
        SETUP.format(pid),
        json=_same(seen, employee_number="VER-TWO"),
        headers=_headers(cid),
    )

    assert (won.status_code, lost.status_code) == (200, 409)
    db_async.expire_all()
    record = await db_async.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == pid)
    )
    assert record is not None
    assert record.employee_number == "VER-ONE"


@pytest.mark.asyncio
async def test_somebody_without_the_right_gets_403_not_a_409(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    _, person = await _seed(db_async)
    pid = person.id
    outsider = await make_user(db_async)
    oid = outsider.id

    response = await async_client.put(
        SETUP.format(pid),
        json=_same("not-the-version"),
        headers=_headers(oid),
    )

    assert response.status_code == 403, response.text


async def _setup_holder(db: AsyncSession) -> tuple[User, uuid.UUID]:
    """Somebody with HR Setup for the organisation, without the key for a grade."""
    holder = await make_user(db)
    holder_id = holder.id
    role, _ = await make_role_with_permission(db, "hr.setup.manage")
    await assign_role(db, user=holder, role=role, scope=RoleAssignmentScope.ALL)
    return holder, holder_id


@pytest.mark.asyncio
async def test_a_missing_key_for_the_grade_is_a_403_also_on_an_old_page(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    """The keys are checked first: only who may save learns that the page is old."""
    _, person = await _seed(db_async)
    pid = person.id
    if await db_async.get(Grade, "GRADE_VER_C") is None:
        db_async.add(
            Grade(id="GRADE_VER_C", department_id=DEPT, code="C", label="C", rank=2)
        )
        await db_async.commit()
    _, hid = await _setup_holder(db_async)

    another_grade = await async_client.put(
        SETUP.format(pid),
        json={**_same("not-the-version"), "grade_id": "GRADE_VER_C"},
        headers=_headers(hid),
    )
    details_only = await async_client.put(
        SETUP.format(pid), json=_same("not-the-version"), headers=_headers(hid)
    )

    assert another_grade.status_code == 403, another_grade.text
    assert details_only.status_code == 409, details_only.text


@pytest.mark.asyncio
async def test_the_first_grade_after_a_move_needs_the_key_for_a_grade(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    """A move clears the grade, and that opens no way around the key for a grade."""
    from src.hr import service as hr_service

    caller, person = await _seed(db_async)
    pid = person.id
    await hr_service.update_employment_for_user(
        session=db_async,
        current_user=caller,
        target_user_id=pid,
        employment_update=EmploymentUpdate(department_id=OTHER_DEPT),
        console_guard=TRUSTED,
    )
    holder, hid = await _setup_holder(db_async)
    choose = {"department_id": OTHER_DEPT, "grade_id": OTHER_GRADE}

    refused = await async_client.put(
        SETUP.format(pid), json=choose, headers=_headers(hid)
    )

    assert refused.status_code == 403, refused.text
    db_async.expire_all()
    record = await db_async.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == pid)
    )
    assert record is not None
    assert record.grade_id is None

    await db_async.refresh(holder)
    with_key, _ = await make_role_with_permission(db_async, "hr.employment.grade")
    await assign_role(
        db_async, user=holder, role=with_key, scope=RoleAssignmentScope.ALL
    )
    allowed = await async_client.put(
        SETUP.format(pid), json=choose, headers=_headers(hid)
    )
    assert allowed.status_code == 200, allowed.text
