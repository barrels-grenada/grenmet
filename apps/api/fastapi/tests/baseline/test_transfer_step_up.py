"""Routes that end a console role need console step-up (#3307, #3344)."""

import inspect
import uuid
from collections.abc import Sequence
from datetime import timedelta
from typing import Any

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth import step_up
from src.auth.models import (
    RoleAssignmentScope,
    User,
    UserRoleAssignment,
    UserRoleLink,
)
from src.auth.permissions import EMPLOYMENT_SPLIT_KEYS
from src.auth.utils import create_access_token
from src.baseline import add_staff, employment_status
from src.baseline import service as baseline_service
from src.exceptions import AppException
from src.hr import service as hr_service
from src.hr.exceptions import HRPermissionDeniedError
from src.hr.models import Grade
from src.hr.schemas import EmploymentUpdate
from src.staff.models import EmploymentStatus, StaffCredential
from src.staff.service import employment_for
from src.utils.timezones import local_today
from tests.factories import (
    assign_role,
    make_department,
    make_role_with_permission,
    make_user,
)

ADD = "/api/v1/hr/org/staff"
SETUP = "/api/v1/hr/setup/staff/{}"
FROM_DEPT, TO_DEPT = "dept_tsu_from", "dept_tsu_to"
FROM_GRADE, TO_GRADE = "GRADE_TSU_FROM", "GRADE_TSU_TO"


@pytest.fixture
def real_gate(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """Replace the suite's open gate with one that refuses and records."""
    calls: list[str] = []

    async def refuse(*_args: object, **_kwargs: object) -> None:
        calls.append("step-up")
        raise AppException("Step-up required", 403)

    monkeypatch.setattr(step_up, "require_step_up_on_console", refuse)
    return calls


def _headers(user: User) -> dict[str, str]:
    token = create_access_token(user.id, expires_delta=timedelta(minutes=5))
    return {"Authorization": f"Bearer {token}"}


async def _person(db: AsyncSession, role_name: str) -> tuple[User, User, uuid.UUID]:
    """A superuser caller and a person in FROM_DEPT who holds ``role_name``."""
    for dept, grade in ((FROM_DEPT, FROM_GRADE), (TO_DEPT, TO_GRADE)):
        await make_department(db, dept)
        db.add(Grade(id=grade, department_id=dept, code=grade[-8:], label="O", rank=1))
    await db.commit()
    caller = await make_user(db, superuser=True)
    person = await make_user(db)
    from src.staff.models import EmploymentRecord

    db.add(
        EmploymentRecord(
            user_id=person.id, department_id=FROM_DEPT, organisation_id="gaa"
        )
    )
    role, _ = await make_role_with_permission(db, "profile.read", role_name=role_name)
    await assign_role(
        db,
        user=person,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        organisation_id="gaa",
    )
    await db.commit()
    return caller, person, role.id


def _move() -> dict[str, object]:
    return {"department_id": TO_DEPT, "grade_id": TO_GRADE}


async def _still_in_old_department(db: AsyncSession, person_id: uuid.UUID) -> bool:
    db.expire_all()
    employment = await employment_for(db, person_id)
    return employment is not None and employment.department_id == FROM_DEPT


async def _live_assignments(db: AsyncSession, person_id: uuid.UUID) -> int:
    db.expire_all()
    rows = (
        await db.execute(
            UserRoleAssignment.__table__.select().where(
                UserRoleAssignment.user_id == person_id,
                UserRoleAssignment.effective_to.is_(None),
            )
        )
    ).all()
    return len(rows)


@pytest.mark.asyncio
async def test_add_staff_transfer_ending_a_console_role_needs_step_up(
    async_client: AsyncClient, db_async: AsyncSession, real_gate: list[str]
) -> None:
    caller, person, _ = await _person(db_async, "console-tsu")
    pid, email = person.id, person.email

    response = await async_client.post(
        ADD,
        json={"email": email, **_move()},
        headers=_headers(caller),
    )

    assert response.status_code == 403, response.text
    assert real_gate == ["step-up"]
    assert await _still_in_old_department(db_async, pid)
    assert await _live_assignments(db_async, pid) == 1


@pytest.mark.asyncio
async def test_setup_transfer_ending_a_console_role_needs_step_up(
    async_client: AsyncClient, db_async: AsyncSession, real_gate: list[str]
) -> None:
    caller, person, _ = await _person(db_async, "console-tsu")
    pid = person.id

    response = await async_client.put(
        SETUP.format(pid), json=_move(), headers=_headers(caller)
    )

    assert response.status_code == 403, response.text
    assert real_gate == ["step-up"]
    assert await _still_in_old_department(db_async, pid)
    assert await _live_assignments(db_async, pid) == 1


@pytest.mark.asyncio
async def test_transfer_ending_only_ordinary_roles_needs_no_step_up(
    async_client: AsyncClient, db_async: AsyncSession, real_gate: list[str]
) -> None:
    caller, person, _ = await _person(db_async, "tsu-ordinary")
    pid = person.id

    response = await async_client.put(
        SETUP.format(pid), json=_move(), headers=_headers(caller)
    )

    assert response.status_code == 200, response.text
    assert real_gate == []
    assert not await _still_in_old_department(db_async, pid)
    assert await _live_assignments(db_async, pid) == 0


@pytest.mark.asyncio
async def test_a_save_without_a_move_needs_no_step_up_even_with_a_console_role(
    async_client: AsyncClient, db_async: AsyncSession, real_gate: list[str]
) -> None:
    caller, person, _ = await _person(db_async, "console-tsu")
    pid = person.id

    response = await async_client.put(
        SETUP.format(pid),
        json={"department_id": FROM_DEPT, "grade_id": FROM_GRADE},
        headers=_headers(caller),
    )

    assert response.status_code == 200, response.text
    assert real_gate == []
    assert await _live_assignments(db_async, pid) == 1


EMPLOYMENT = "/api/v1/hr/employment/{}"
OFFBOARD = "/api/v1/hr/setup/staff/{}/offboard"


@pytest.fixture
def passing_gate(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """A gate that records and lets the request through (step-up passed)."""
    calls: list[str] = []

    async def accept(*_args: object, **_kwargs: object) -> None:
        calls.append("step-up")

    monkeypatch.setattr(step_up, "require_step_up_on_console", accept)
    return calls


@pytest.mark.asyncio
async def test_console_role_transfer_succeeds_once_step_up_passes(
    async_client: AsyncClient, db_async: AsyncSession, passing_gate: list[str]
) -> None:
    caller, person, _ = await _person(db_async, "console-tsu")
    pid = person.id

    response = await async_client.put(
        SETUP.format(pid), json=_move(), headers=_headers(caller)
    )

    assert response.status_code == 200, response.text
    assert passing_gate == ["step-up"]
    assert not await _still_in_old_department(db_async, pid)
    assert await _live_assignments(db_async, pid) == 0


@pytest.mark.asyncio
async def test_employment_transfer_ending_a_console_role_needs_step_up(
    async_client: AsyncClient, db_async: AsyncSession, real_gate: list[str]
) -> None:
    caller, person, _ = await _person(db_async, "console-tsu")
    pid = person.id

    response = await async_client.patch(
        EMPLOYMENT.format(pid),
        json={"employment": {"department_id": TO_DEPT}},
        headers=_headers(caller),
    )

    assert response.status_code == 403, response.text
    assert real_gate == ["step-up"]
    assert await _still_in_old_department(db_async, pid)
    assert await _live_assignments(db_async, pid) == 1


@pytest.mark.asyncio
async def test_employment_status_change_ending_a_console_role_needs_step_up(
    async_client: AsyncClient, db_async: AsyncSession, real_gate: list[str]
) -> None:
    caller, person, _ = await _person(db_async, "console-tsu")
    pid = person.id

    response = await async_client.patch(
        EMPLOYMENT.format(pid),
        json={"employment": {"status": "INACTIVE"}},
        headers=_headers(caller),
    )

    assert response.status_code == 403, response.text
    assert real_gate == ["step-up"]
    assert await _live_assignments(db_async, pid) == 1


@pytest.mark.asyncio
async def test_employment_transfer_succeeds_once_step_up_passes(
    async_client: AsyncClient, db_async: AsyncSession, passing_gate: list[str]
) -> None:
    caller, person, _ = await _person(db_async, "console-tsu")
    pid = person.id

    response = await async_client.patch(
        EMPLOYMENT.format(pid),
        json={"employment": {"department_id": TO_DEPT}},
        headers=_headers(caller),
    )

    assert response.status_code == 200, response.text
    assert passing_gate == ["step-up"]
    assert await _live_assignments(db_async, pid) == 0


@pytest.mark.asyncio
async def test_employment_change_ending_only_ordinary_roles_needs_no_step_up(
    async_client: AsyncClient, db_async: AsyncSession, real_gate: list[str]
) -> None:
    caller, person, _ = await _person(db_async, "tsu-ordinary")

    response = await async_client.patch(
        EMPLOYMENT.format(person.id),
        json={"employment": {"status": "INACTIVE"}},
        headers=_headers(caller),
    )

    assert response.status_code == 200, response.text
    assert real_gate == []


async def _credential(db: AsyncSession, person_id: uuid.UUID) -> None:
    db.add(
        StaffCredential(
            user_id=person_id,
            department_id=FROM_DEPT,
            grade_id=FROM_GRADE,
            number="TSU-1",
        )
    )
    await db.commit()


@pytest.mark.asyncio
async def test_offboarding_someone_with_a_console_role_needs_step_up(
    async_client: AsyncClient, db_async: AsyncSession, real_gate: list[str]
) -> None:
    caller, person, _ = await _person(db_async, "console-tsu")
    pid = person.id
    await _credential(db_async, pid)

    response = await async_client.post(OFFBOARD.format(pid), headers=_headers(caller))

    assert response.status_code == 403, response.text
    assert real_gate == ["step-up"]
    db_async.expire_all()
    reloaded = await db_async.get(User, pid)
    assert reloaded is not None
    assert reloaded.is_active
    assert await _live_assignments(db_async, pid) == 1


@pytest.mark.asyncio
async def test_offboarding_succeeds_once_step_up_passes(
    async_client: AsyncClient, db_async: AsyncSession, passing_gate: list[str]
) -> None:
    caller, person, _ = await _person(db_async, "console-tsu")
    pid = person.id
    await _credential(db_async, pid)

    response = await async_client.post(OFFBOARD.format(pid), headers=_headers(caller))

    assert response.status_code == 200, response.text
    assert passing_gate == ["step-up"]
    db_async.expire_all()
    reloaded = await db_async.get(User, pid)
    assert reloaded is not None
    assert not reloaded.is_active


@pytest.mark.asyncio
async def test_offboarding_someone_with_ordinary_roles_needs_no_step_up(
    async_client: AsyncClient, db_async: AsyncSession, real_gate: list[str]
) -> None:
    caller, person, _ = await _person(db_async, "tsu-ordinary")
    await _credential(db_async, person.id)

    response = await async_client.post(
        OFFBOARD.format(person.id), headers=_headers(caller)
    )

    assert response.status_code == 200, response.text
    assert real_gate == []


@pytest.mark.asyncio
async def test_a_console_role_granted_before_the_row_lock_is_still_caught(
    async_client: AsyncClient,
    db_async: AsyncSession,
    real_gate: list[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The ended roles are read under the user row lock, not before it: a console
    role that lands after the request started (here, between the lock and the
    organisation check) is seen by the step-up check."""
    caller, person, _ = await _person(db_async, "tsu-ordinary")
    pid = person.id
    console, _ = await make_role_with_permission(
        db_async, "profile.read", role_name="console-late"
    )
    original = baseline_service.require_setup_organisation

    async def grant_then_check(session: AsyncSession, *args: Any) -> None:
        session.add(
            UserRoleAssignment(
                organisation_id="gaa",
                user_id=pid,
                role_id=console.id,
                scope=RoleAssignmentScope.DEPARTMENT,
                department_id=FROM_DEPT,
            )
        )
        await session.flush()
        await original(session, *args)

    monkeypatch.setattr(
        baseline_service, "require_setup_organisation", grant_then_check
    )

    response = await async_client.put(
        SETUP.format(pid), json=_move(), headers=_headers(caller)
    )

    assert response.status_code == 403, response.text
    assert real_gate == ["step-up"]
    assert await _still_in_old_department(db_async, pid)


def _yesterday() -> str:
    return (local_today() - timedelta(days=1)).isoformat()


@pytest.mark.asyncio
async def test_a_past_end_date_that_stops_a_console_role_needs_step_up(
    async_client: AsyncClient, db_async: AsyncSession, real_gate: list[str]
) -> None:
    caller, person, _ = await _person(db_async, "console-tsu")
    pid = person.id

    response = await async_client.patch(
        EMPLOYMENT.format(pid),
        json={"employment": {"end_date": _yesterday()}},
        headers=_headers(caller),
    )

    assert response.status_code == 403, response.text
    assert real_gate == ["step-up"]
    db_async.expire_all()
    record = await employment_for(db_async, pid)
    assert record is not None
    assert record.end_date is None


@pytest.mark.asyncio
async def test_a_past_end_date_succeeds_once_step_up_passes(
    async_client: AsyncClient, db_async: AsyncSession, passing_gate: list[str]
) -> None:
    caller, person, _ = await _person(db_async, "console-tsu")

    response = await async_client.patch(
        EMPLOYMENT.format(person.id),
        json={"employment": {"end_date": _yesterday()}},
        headers=_headers(caller),
    )

    assert response.status_code == 200, response.text
    assert passing_gate == ["step-up"]


@pytest.mark.asyncio
async def test_a_future_end_date_that_will_stop_a_console_role_needs_step_up(
    async_client: AsyncClient, db_async: AsyncSession, real_gate: list[str]
) -> None:
    """The daily job ends the roles later under TRUSTED, so the date does not matter."""
    caller, person, _ = await _person(db_async, "console-tsu")
    pid = person.id
    future = (local_today() + timedelta(days=30)).isoformat()

    response = await async_client.patch(
        EMPLOYMENT.format(pid),
        json={"employment": {"end_date": future}},
        headers=_headers(caller),
    )

    assert response.status_code == 403, response.text
    assert real_gate == ["step-up"]
    db_async.expire_all()
    record = await employment_for(db_async, pid)
    assert record is not None
    assert record.end_date is None


@pytest.mark.asyncio
async def test_a_future_end_date_succeeds_once_step_up_passes(
    async_client: AsyncClient, db_async: AsyncSession, passing_gate: list[str]
) -> None:
    caller, person, _ = await _person(db_async, "console-tsu")
    future = (local_today() + timedelta(days=30)).isoformat()

    response = await async_client.patch(
        EMPLOYMENT.format(person.id),
        json={"employment": {"end_date": future}},
        headers=_headers(caller),
    )

    assert response.status_code == 200, response.text
    assert passing_gate == ["step-up"]


@pytest.mark.asyncio
async def test_a_future_end_date_on_ordinary_roles_needs_no_step_up(
    async_client: AsyncClient, db_async: AsyncSession, real_gate: list[str]
) -> None:
    caller, person, _ = await _person(db_async, "tsu-ordinary")
    future = (local_today() + timedelta(days=30)).isoformat()

    response = await async_client.patch(
        EMPLOYMENT.format(person.id),
        json={"employment": {"end_date": future}},
        headers=_headers(caller),
    )

    assert response.status_code == 200, response.text
    assert real_gate == []


@pytest.mark.asyncio
async def test_clearing_an_end_date_needs_no_step_up(
    async_client: AsyncClient, db_async: AsyncSession, real_gate: list[str]
) -> None:
    caller, person, _ = await _person(db_async, "console-tsu")
    record = await employment_for(db_async, person.id)
    assert record is not None
    record.end_date = local_today() + timedelta(days=30)
    db_async.add(record)
    await db_async.commit()

    response = await async_client.patch(
        EMPLOYMENT.format(person.id),
        json={"employment": {"end_date": None}},
        headers=_headers(caller),
    )

    assert response.status_code == 200, response.text
    assert real_gate == []


@pytest.mark.asyncio
async def test_a_department_admin_status_change_of_organisation_wide_holder_is_refused(
    db_async: AsyncSession,
) -> None:
    """Going not-live pauses organisation-wide (ALL) roles too, so a department-scope
    actor is refused before the console guard or any write (#3352)."""
    _, person, _ = await _person(db_async, "tsu-ordinary")
    console_all, _ = await make_role_with_permission(
        db_async, "profile.read", role_name="console-all-tsu"
    )
    await assign_role(
        db_async,
        user=person,
        role=console_all,
        scope=RoleAssignmentScope.ALL,
        organisation_id="gaa",
    )
    admin = await make_user(db_async)
    hr_role, _ = await make_role_with_permission(
        db_async, "hr.employment.manage", *EMPLOYMENT_SPLIT_KEYS
    )
    await assign_role(
        db_async,
        user=admin,
        role=hr_role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=FROM_DEPT,
        organisation_id="gaa",
    )
    seen: list[list[uuid.UUID]] = []

    async def record(role_ids: Sequence[uuid.UUID]) -> None:
        seen.append(list(role_ids))

    with pytest.raises(HRPermissionDeniedError):
        await hr_service.update_employment_for_user(
            session=db_async,
            current_user=admin,
            target_user_id=person.id,
            employment_update=EmploymentUpdate(status=EmploymentStatus.INACTIVE),
            console_guard=record,
        )

    assert seen == []


@pytest.mark.asyncio
async def test_employment_status_change_succeeds_once_step_up_passes(
    async_client: AsyncClient, db_async: AsyncSession, passing_gate: list[str]
) -> None:
    caller, person, _ = await _person(db_async, "console-tsu")
    pid = person.id

    response = await async_client.patch(
        EMPLOYMENT.format(pid),
        json={"employment": {"status": "INACTIVE"}},
        headers=_headers(caller),
    )

    assert response.status_code == 200, response.text
    assert passing_gate == ["step-up"]
    assert await _live_assignments(db_async, pid) == 0


@pytest.mark.asyncio
async def test_add_staff_transfer_succeeds_once_step_up_passes(
    async_client: AsyncClient, db_async: AsyncSession, passing_gate: list[str]
) -> None:
    caller, person, _ = await _person(db_async, "console-tsu")
    pid, email = person.id, person.email
    await make_role_with_permission(db_async, "profile.read", role_name="staff")

    response = await async_client.post(
        ADD, json={"email": email, **_move()}, headers=_headers(caller)
    )

    assert response.status_code == 200, response.text
    assert passing_gate == ["step-up"]
    assert not await _still_in_old_department(db_async, pid)
    # Only the baseline staff role Add staff re-grants is live; the console role ended.
    assert await _live_assignments(db_async, pid) == 1


async def _console_link_only(db: AsyncSession, person_id: uuid.UUID) -> None:
    """A plain ``user_role`` console link with no scoped assignment (legacy grant)."""
    role, _ = await make_role_with_permission(
        db, "profile.read", role_name="console-legacy"
    )
    db.add(UserRoleLink(user_id=person_id, role_id=role.id))
    await db.commit()


@pytest.mark.asyncio
async def test_a_status_change_that_stops_a_legacy_console_link_needs_step_up(
    async_client: AsyncClient, db_async: AsyncSession, real_gate: list[str]
) -> None:
    """Employment that is no longer live also stops plain role links
    (``access.effective_roles``), so a console link counts as an ended role."""
    caller, person, _ = await _person(db_async, "tsu-ordinary")
    await _console_link_only(db_async, person.id)

    response = await async_client.patch(
        EMPLOYMENT.format(person.id),
        json={"employment": {"status": "INACTIVE"}},
        headers=_headers(caller),
    )

    assert response.status_code == 403, response.text
    assert real_gate == ["step-up"]


@pytest.mark.asyncio
async def test_a_transfer_keeps_a_legacy_console_link_and_needs_no_step_up(
    async_client: AsyncClient, db_async: AsyncSession, real_gate: list[str]
) -> None:
    """Employment stays live in a transfer, so the plain link keeps working."""
    caller, person, _ = await _person(db_async, "tsu-ordinary")
    await _console_link_only(db_async, person.id)

    response = await async_client.put(
        SETUP.format(person.id), json=_move(), headers=_headers(caller)
    )

    assert response.status_code == 200, response.text
    assert real_gate == []


@pytest.mark.parametrize(
    "function",
    [
        baseline_service.save_staff,
        baseline_service.offboard,
        add_staff.add_staff,
        hr_service.update_employment_for_user,
        employment_status.set_employment_status,
    ],
)
def test_console_guard_is_a_required_keyword(function: Any) -> None:
    """A caller that forgets the guard fails, instead of silently skipping the check."""
    parameter = inspect.signature(function).parameters["console_guard"]
    assert parameter.kind is inspect.Parameter.KEYWORD_ONLY
    assert parameter.default is inspect.Parameter.empty


async def _set_employment(
    db: AsyncSession,
    person_id: uuid.UUID,
    *,
    status: EmploymentStatus = EmploymentStatus.ACTIVE,
    end_date: Any = None,
) -> None:
    record = await employment_for(db, person_id)
    assert record is not None
    record.status = status
    record.end_date = end_date
    db.add(record)
    await db.commit()


async def _record_state(db: AsyncSession, person_id: uuid.UUID) -> tuple[Any, Any]:
    db.expire_all()
    record = await employment_for(db, person_id)
    assert record is not None
    return record.status, record.end_date


async def _employee_updates(db: AsyncSession, person_id: uuid.UUID) -> int:
    db.expire_all()
    record = await employment_for(db, person_id)
    assert record is not None
    rows = await db.scalars(
        select(AuditEntry).where(
            AuditEntry.record_type == "employment_record",
            AuditEntry.record_id == str(record.id),
            AuditEntry.action == "update",
        )
    )
    return len(rows.all())


# Restoring employment brings console roles back into effect (#3347).


@pytest.mark.asyncio
async def test_clearing_a_past_end_date_needs_step_up_for_a_console_role(
    async_client: AsyncClient, db_async: AsyncSession, real_gate: list[str]
) -> None:
    caller, person, _ = await _person(db_async, "console-tsu")
    pid = person.id
    past = local_today() - timedelta(days=3)
    await _set_employment(db_async, pid, end_date=past)

    response = await async_client.patch(
        EMPLOYMENT.format(pid),
        json={"employment": {"end_date": None}},
        headers=_headers(caller),
    )

    assert response.status_code == 403, response.text
    assert real_gate == ["step-up"]
    assert await _record_state(db_async, pid) == (EmploymentStatus.ACTIVE, past)


@pytest.mark.asyncio
async def test_moving_a_past_end_date_forward_needs_step_up_for_a_console_role(
    async_client: AsyncClient, db_async: AsyncSession, real_gate: list[str]
) -> None:
    caller, person, _ = await _person(db_async, "console-tsu")
    pid = person.id
    past = local_today() - timedelta(days=3)
    await _set_employment(db_async, pid, end_date=past)

    response = await async_client.patch(
        EMPLOYMENT.format(pid),
        json={
            "employment": {"end_date": (local_today() + timedelta(days=30)).isoformat()}
        },
        headers=_headers(caller),
    )

    assert response.status_code == 403, response.text
    assert real_gate == ["step-up"]
    assert await _record_state(db_async, pid) == (EmploymentStatus.ACTIVE, past)


@pytest.mark.asyncio
async def test_reactivating_status_needs_step_up_for_a_legacy_console_link(
    async_client: AsyncClient, db_async: AsyncSession, real_gate: list[str]
) -> None:
    caller, person, _ = await _person(db_async, "tsu-ordinary")
    pid = person.id
    await _console_link_only(db_async, pid)
    await _set_employment(db_async, pid, status=EmploymentStatus.INACTIVE)

    response = await async_client.patch(
        EMPLOYMENT.format(pid),
        json={"employment": {"status": "ACTIVE"}},
        headers=_headers(caller),
    )

    assert response.status_code == 403, response.text
    assert real_gate == ["step-up"]
    assert await _record_state(db_async, pid) == (EmploymentStatus.INACTIVE, None)


@pytest.mark.asyncio
async def test_reactivating_status_needs_step_up_for_a_console_assignment(
    async_client: AsyncClient, db_async: AsyncSession, real_gate: list[str]
) -> None:
    caller, person, _ = await _person(db_async, "console-tsu")
    pid = person.id
    await _set_employment(db_async, pid, status=EmploymentStatus.INACTIVE)

    response = await async_client.patch(
        EMPLOYMENT.format(pid),
        json={"employment": {"status": "ACTIVE"}},
        headers=_headers(caller),
    )

    assert response.status_code == 403, response.text
    assert real_gate == ["step-up"]
    assert await _record_state(db_async, pid) == (EmploymentStatus.INACTIVE, None)


@pytest.mark.asyncio
async def test_restoring_employment_succeeds_once_step_up_passes_and_is_audited(
    async_client: AsyncClient, db_async: AsyncSession, passing_gate: list[str]
) -> None:
    caller, person, _ = await _person(db_async, "console-tsu")
    pid = person.id
    await _set_employment(db_async, pid, end_date=local_today() - timedelta(days=3))
    headers = _headers(caller)
    before = await _employee_updates(db_async, pid)

    response = await async_client.patch(
        EMPLOYMENT.format(pid),
        json={"employment": {"end_date": None}},
        headers=headers,
    )

    assert response.status_code == 200, response.text
    assert passing_gate == ["step-up"]
    assert await _record_state(db_async, pid) == (EmploymentStatus.ACTIVE, None)
    assert await _employee_updates(db_async, pid) > before


@pytest.mark.asyncio
async def test_restoring_employment_with_only_ordinary_roles_needs_no_step_up(
    async_client: AsyncClient, db_async: AsyncSession, real_gate: list[str]
) -> None:
    caller, person, _ = await _person(db_async, "tsu-ordinary")
    pid = person.id
    await _set_employment(db_async, pid, end_date=local_today() - timedelta(days=3))

    response = await async_client.patch(
        EMPLOYMENT.format(pid),
        json={"employment": {"end_date": None}},
        headers=_headers(caller),
    )

    assert response.status_code == 200, response.text
    assert real_gate == []


@pytest.mark.asyncio
async def test_an_unrelated_edit_needs_no_step_up_even_with_a_console_role(
    async_client: AsyncClient, db_async: AsyncSession, real_gate: list[str]
) -> None:
    """The record is live and stays live: nothing comes back into effect."""
    caller, person, _ = await _person(db_async, "console-tsu")

    response = await async_client.patch(
        EMPLOYMENT.format(person.id),
        json={"employment": {"position": "Officer"}},
        headers=_headers(caller),
    )

    assert response.status_code == 200, response.text
    assert real_gate == []


@pytest.mark.asyncio
async def test_setting_the_end_date_to_today_restores_and_needs_step_up(
    async_client: AsyncClient, db_async: AsyncSession, real_gate: list[str]
) -> None:
    """The last day is still worked, so an end date of today makes the record live
    again, and the console role with it (#3453)."""
    caller, person, _ = await _person(db_async, "console-tsu")
    pid = person.id
    past = local_today() - timedelta(days=3)
    await _set_employment(db_async, pid, end_date=past)

    response = await async_client.patch(
        EMPLOYMENT.format(pid),
        json={"employment": {"end_date": local_today().isoformat()}},
        headers=_headers(caller),
    )

    assert response.status_code == 403, response.text
    assert real_gate == ["step-up"]
    assert await _record_state(db_async, pid) == (EmploymentStatus.ACTIVE, past)


@pytest.mark.asyncio
async def test_status_and_end_date_in_one_request_restore_and_need_step_up(
    async_client: AsyncClient, db_async: AsyncSession, real_gate: list[str]
) -> None:
    caller, person, _ = await _person(db_async, "console-tsu")
    pid = person.id
    past = local_today() - timedelta(days=3)
    await _set_employment(
        db_async, pid, status=EmploymentStatus.TERMINATED, end_date=past
    )

    response = await async_client.patch(
        EMPLOYMENT.format(pid),
        json={
            "employment": {
                "status": "ACTIVE",
                "end_date": (local_today() + timedelta(days=30)).isoformat(),
            }
        },
        headers=_headers(caller),
    )

    assert response.status_code == 403, response.text
    assert real_gate == ["step-up"]
    assert await _record_state(db_async, pid) == (EmploymentStatus.TERMINATED, past)
