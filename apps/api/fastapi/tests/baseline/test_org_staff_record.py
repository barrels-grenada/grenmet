"""Organisation-zone staff list and staff record for hr.barrels.gd (#3790).

``GET /hr/org/staff`` and ``GET /hr/org/staff/{user_id}`` need ``hr.staff.read``
organisation-wide in the named organisation. Another organisation, a department
grant, a missing key and a foreign person are each refused or not found.
"""

import uuid
from datetime import timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.models import RoleAssignmentScope, User
from src.auth.permissions import DEFAULT_ROLES
from src.auth.utils import create_access_token
from src.hr.models import Grade, Organisation
from src.staff.models import EmploymentRecord, EmploymentStatus, StaffCredential
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)

KEY = "hr.staff.read"
OWN_ORG = "gaa"
FOREIGN_ORG = "org_staff_record_foreign"
OWN_DEPT = "dept_staff_record_own"
FOREIGN_DEPT = "dept_staff_record_foreign"
OWN_GRADE = "GRADE_STAFF_RECORD_OWN"


def _headers(user: User) -> dict[str, str]:
    token = create_access_token(user.id, expires_delta=timedelta(minutes=5))
    return {"Authorization": f"Bearer {token}"}


async def _seed(db: AsyncSession) -> None:
    if not await db.get(Organisation, FOREIGN_ORG):
        db.add(Organisation(id=FOREIGN_ORG, code=FOREIGN_ORG, name="Foreign"))
        await db.flush()
    await make_department(db, OWN_DEPT, organisation_id=OWN_ORG)
    await make_department(db, FOREIGN_DEPT, organisation_id=FOREIGN_ORG)
    if not await db.get(Grade, OWN_GRADE):
        db.add(
            Grade(
                id=OWN_GRADE,
                department_id=OWN_DEPT,
                code="OWN",
                label="Own grade",
                rank=1,
            )
        )
    await db.commit()


async def _reader(
    db: AsyncSession,
    *,
    key: str = KEY,
    scope: RoleAssignmentScope = RoleAssignmentScope.ALL,
    organisation_id: str = OWN_ORG,
) -> User:
    reader = await make_user(db)
    department_id = None
    if scope != RoleAssignmentScope.ALL:
        await make_employee(db, user=reader, department_id=OWN_DEPT)
        department_id = OWN_DEPT
    role, _ = await make_role_with_permission(db, key)
    await assign_role(
        db,
        user=reader,
        role=role,
        scope=scope,
        department_id=department_id,
        organisation_id=organisation_id,
    )
    return reader


async def _employee(db: AsyncSession, department_id: str = OWN_DEPT) -> User:
    person = await make_user(db)
    await make_employee(db, user=person, department_id=department_id)
    return person


def test_hr_admin_holds_the_staff_read_key_with_the_broad_key() -> None:
    _description, keys = DEFAULT_ROLES["hr-admin"]
    assert "hr.setup.manage" in keys
    assert KEY in keys


@pytest.mark.asyncio
async def test_reader_lists_own_organisation_staff_only(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    own = await _employee(db_async)
    foreign = await _employee(db_async, FOREIGN_DEPT)
    reader = await _reader(db_async)

    response = await async_client.get(
        f"/api/v1/hr/org/staff?organisation_id={OWN_ORG}", headers=_headers(reader)
    )

    assert response.status_code == 200
    ids = {row["user_id"] for row in response.json()}
    assert str(own.id) in ids
    assert str(foreign.id) not in ids


@pytest.mark.asyncio
async def test_list_shows_employment_status_even_without_an_employee_number(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    expected = {}
    for status in (EmploymentStatus.ACTIVE, EmploymentStatus.TERMINATED):
        person = await make_user(db_async)
        employment = await make_employee(db_async, user=person, department_id=OWN_DEPT)
        employment.employee_number = None
        employment.status = status
        db_async.add(
            StaffCredential(
                user_id=person.id, department_id=OWN_DEPT, grade_id=OWN_GRADE
            )
        )
        expected[str(person.id)] = status.value
    await db_async.commit()
    reader = await _reader(db_async)

    response = await async_client.get(
        f"/api/v1/hr/org/staff?organisation_id={OWN_ORG}", headers=_headers(reader)
    )

    assert response.status_code == 200
    rows = {row["user_id"]: row for row in response.json()}
    for user_id, status in expected.items():
        assert rows[user_id]["status"] == "draft"
        assert rows[user_id]["employment_status"] == status


@pytest.mark.asyncio
async def test_reader_refused_another_organisation_list(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    reader = await _reader(db_async)

    response = await async_client.get(
        f"/api/v1/hr/org/staff?organisation_id={FOREIGN_ORG}",
        headers=_headers(reader),
    )

    assert response.status_code == 404


@pytest.mark.asyncio
@pytest.mark.parametrize("key", ["hr.setup.manage", "hr.employment.manage"])
async def test_other_hr_keys_do_not_read_the_org_zone(
    async_client: AsyncClient, db_async: AsyncSession, key: str
) -> None:
    await _seed(db_async)
    person = await _employee(db_async)
    other = await _reader(db_async, key=key)

    listing = await async_client.get(
        f"/api/v1/hr/org/staff?organisation_id={OWN_ORG}", headers=_headers(other)
    )
    record = await async_client.get(
        f"/api/v1/hr/org/staff/{person.id}?organisation_id={OWN_ORG}",
        headers=_headers(other),
    )

    assert listing.status_code == 403
    assert record.status_code == 403


@pytest.mark.asyncio
async def test_department_grant_does_not_reach_the_org_zone(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    person = await _employee(db_async)
    reader = await _reader(db_async, scope=RoleAssignmentScope.DEPARTMENT)

    listing = await async_client.get(
        f"/api/v1/hr/org/staff?organisation_id={OWN_ORG}", headers=_headers(reader)
    )
    record = await async_client.get(
        f"/api/v1/hr/org/staff/{person.id}?organisation_id={OWN_ORG}",
        headers=_headers(reader),
    )

    assert listing.status_code == 403
    assert record.status_code == 403


@pytest.mark.asyncio
async def test_list_needs_an_organisation(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    reader = await _reader(db_async)

    response = await async_client.get("/api/v1/hr/org/staff", headers=_headers(reader))

    assert response.status_code == 422


@pytest.mark.asyncio
@pytest.mark.no_db_reset
async def test_signed_out_caller_is_refused(async_client: AsyncClient) -> None:
    response = await async_client.get(f"/api/v1/hr/org/staff?organisation_id={OWN_ORG}")

    assert response.status_code == 401


@pytest.mark.asyncio
async def test_record_resolves_names_and_service_facts(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    supervisor = await _employee(db_async)
    person = await _employee(db_async)
    employment = (
        await db_async.execute(
            select(EmploymentRecord).where(EmploymentRecord.user_id == person.id)
        )
    ).scalar_one()
    employment.grade_id = OWN_GRADE
    employment.supervisor_id = supervisor.id
    await db_async.commit()
    reader = await _reader(db_async)

    response = await async_client.get(
        f"/api/v1/hr/org/staff/{person.id}?organisation_id={OWN_ORG}",
        headers=_headers(reader),
    )

    assert response.status_code == 200
    body = response.json()
    assert body["user_id"] == str(person.id)
    assert body["organisation_id"] == OWN_ORG
    assert body["grade_label"] == "Own grade"
    assert body["supervisor_name"] == supervisor.full_name
    assert body["department_name"]
    assert body["employment_status"] == "ACTIVE"
    assert body["end_date"] is None


@pytest.mark.asyncio
async def test_record_of_a_person_in_another_organisation_is_not_found(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    foreign = await _employee(db_async, FOREIGN_DEPT)
    reader = await _reader(db_async)

    response = await async_client.get(
        f"/api/v1/hr/org/staff/{foreign.id}?organisation_id={OWN_ORG}",
        headers=_headers(reader),
    )
    unknown = await async_client.get(
        f"/api/v1/hr/org/staff/{uuid.uuid4()}?organisation_id={OWN_ORG}",
        headers=_headers(reader),
    )

    assert response.status_code == 404
    assert unknown.status_code == 404
    assert response.json() == unknown.json()


@pytest.mark.asyncio
async def test_record_in_another_organisation_is_refused_by_the_organisation_check(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    foreign = await _employee(db_async, FOREIGN_DEPT)
    reader = await _reader(db_async)

    response = await async_client.get(
        f"/api/v1/hr/org/staff/{foreign.id}?organisation_id={FOREIGN_ORG}",
        headers=_headers(reader),
    )

    assert response.status_code == 404


async def _read_rows(db: AsyncSession, actor: User) -> list[AuditEntry]:
    result = await db.execute(
        select(AuditEntry).where(
            AuditEntry.entity_type == "hr.staff",
            AuditEntry.actor_user_id == actor.id,
        )
    )
    return list(result.scalars())


@pytest.mark.asyncio
async def test_list_read_writes_one_audit_entry(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    await _employee(db_async)
    reader = await _reader(db_async)

    response = await async_client.get(
        f"/api/v1/hr/org/staff?organisation_id={OWN_ORG}", headers=_headers(reader)
    )

    assert response.status_code == 200
    rows = await _read_rows(db_async, reader)
    assert len(rows) == 1
    row = rows[0]
    assert row.action == "read"
    assert row.entity_id == OWN_ORG
    assert row.organisation_id == OWN_ORG
    assert row.changes[0]["new"]["count"] == len(response.json())
    assert row.changes[0]["new"]["key"] == KEY
    assert row.actor_session == "account"
    assert row.actor_app is None


@pytest.mark.asyncio
async def test_record_read_writes_an_audit_entry_for_the_person(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    person = await _employee(db_async)
    reader = await _reader(db_async)

    response = await async_client.get(
        f"/api/v1/hr/org/staff/{person.id}?organisation_id={OWN_ORG}",
        headers=_headers(reader),
    )

    assert response.status_code == 200
    rows = await _read_rows(db_async, reader)
    assert len(rows) == 1
    assert rows[0].entity_id == str(person.id)
    assert rows[0].organisation_id == OWN_ORG
    assert rows[0].action == "read"
    assert "name" not in str(rows[0].changes)


@pytest.mark.asyncio
async def test_refused_and_missing_reads_write_no_audit_entry(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    foreign = await _employee(db_async, FOREIGN_DEPT)
    reader = await _reader(db_async)
    no_key = await _reader(db_async, key="hr.setup.manage")
    headers = _headers(reader)

    refused_list = await async_client.get(
        f"/api/v1/hr/org/staff?organisation_id={FOREIGN_ORG}", headers=headers
    )
    refused_record = await async_client.get(
        f"/api/v1/hr/org/staff/{foreign.id}?organisation_id={FOREIGN_ORG}",
        headers=headers,
    )
    not_found = await async_client.get(
        f"/api/v1/hr/org/staff/{foreign.id}?organisation_id={OWN_ORG}",
        headers=headers,
    )
    no_permission = await async_client.get(
        f"/api/v1/hr/org/staff?organisation_id={OWN_ORG}",
        headers=_headers(no_key),
    )

    assert [
        refused_list.status_code,
        refused_record.status_code,
        not_found.status_code,
        no_permission.status_code,
    ] == [404, 404, 404, 403]
    assert await _read_rows(db_async, reader) == []
    assert await _read_rows(db_async, no_key) == []


@pytest.mark.asyncio
async def test_legacy_setup_list_with_organisation_writes_an_audit_entry(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    await _employee(db_async)
    manager = await _reader(db_async, key="hr.setup.manage")

    response = await async_client.get(
        f"/api/v1/hr/setup/staff?organisation_id={OWN_ORG}", headers=_headers(manager)
    )

    assert response.status_code == 200
    rows = await _read_rows(db_async, manager)
    assert len(rows) == 1
    assert rows[0].action == "read"
    assert rows[0].entity_id == OWN_ORG
    assert rows[0].organisation_id == OWN_ORG
    assert rows[0].changes[0]["new"]["count"] == len(response.json())
    assert rows[0].changes[0]["new"]["key"] == "hr.setup.manage"
    assert rows[0].actor_session == "account"


@pytest.mark.asyncio
async def test_refused_legacy_setup_list_writes_no_audit_entry(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    manager = await _reader(db_async, key="hr.setup.manage")
    reader = await _reader(db_async)

    foreign = await async_client.get(
        f"/api/v1/hr/setup/staff?organisation_id={FOREIGN_ORG}",
        headers=_headers(manager),
    )
    no_permission = await async_client.get(
        f"/api/v1/hr/setup/staff?organisation_id={OWN_ORG}", headers=_headers(reader)
    )

    assert [foreign.status_code, no_permission.status_code] == [404, 403]
    assert await _read_rows(db_async, manager) == []
    assert await _read_rows(db_async, reader) == []
