"""Offboarding checks ``hr.staff.offboard`` before and after the locks (#3424).

The check after the row locks guards a person who moved organisation while the
request waited. It must use the same key as the check before them, or a role that
holds only ``hr.setup.manage`` in the new organisation could offboard them, and an
offboard-only role would get a 404.
"""

from datetime import timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import RoleAssignmentScope, User
from src.auth.utils import create_access_token
from src.baseline import service
from src.hr.models import Grade
from src.staff.models import StaffCredential
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)

DEPARTMENT = "dept_offboard_recheck"
GRADE = "GRADE_OFFBOARD_RECHECK"


def _headers(user: User) -> dict[str, str]:
    token = create_access_token(user.id, expires_delta=timedelta(minutes=5))
    return {"Authorization": f"Bearer {token}"}


async def _admin(db: AsyncSession, *keys: str) -> User:
    admin = await make_user(db)
    role, _ = await make_role_with_permission(db, *keys)
    await assign_role(
        db, user=admin, role=role, scope=RoleAssignmentScope.ALL, organisation_id="gaa"
    )
    return admin


async def _staff_member(db: AsyncSession) -> User:
    await make_department(db, DEPARTMENT, organisation_id="gaa")
    db.add(Grade(id=GRADE, department_id=DEPARTMENT, code="RC", label="R", rank=1))
    await db.flush()
    person = await make_user(db)
    await make_employee(db, user=person, department_id=DEPARTMENT)
    db.add(
        StaffCredential(
            user_id=person.id,
            department_id=DEPARTMENT,
            grade_id=GRADE,
            number=f"RC-{person.id.hex[:6]}",
        )
    )
    await db.commit()
    return person


def _url(person: User) -> str:
    return f"/api/v1/hr/setup/staff/{person.id}/offboard"


async def test_an_offboard_only_role_offboards_a_real_staff_member(
    async_client: AsyncClient, db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    keys_checked: list[str] = []
    real = service.require_setup_organisation

    async def spy(
        session: AsyncSession, actor: User, organisation_id: str | None, *, key: str
    ) -> None:
        keys_checked.append(key)
        return await real(session, actor, organisation_id, key=key)

    monkeypatch.setattr(service, "require_setup_organisation", spy)
    admin = await _admin(db_async, "hr.staff.offboard")
    person = await _staff_member(db_async)

    response = await async_client.post(_url(person), headers=_headers(admin))

    assert response.status_code == 200, response.text
    await db_async.refresh(person)
    assert person.is_active is False
    # Before the locks and again after them: the same key both times.
    assert keys_checked == [service.HR_OFFBOARD_KEY, service.HR_OFFBOARD_KEY]


async def test_a_setup_only_role_is_refused_and_nothing_changes(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    admin = await _admin(db_async, "hr.setup.manage")
    person = await _staff_member(db_async)

    response = await async_client.post(_url(person), headers=_headers(admin))

    assert response.status_code == 403
    await db_async.refresh(person)
    assert person.is_active is True
