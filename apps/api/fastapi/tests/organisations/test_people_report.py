"""People report (ADR-0088 step 1, #3806): counts and ids only, read-only, superuser-only key."""

import json
import uuid
from datetime import timedelta

import httpx
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import Role
from src.auth.permissions import DEFAULT_ROLES
from src.contacts.models import Contact
from src.organisations import people_report, service
from src.organisations.models import MembershipRole
from src.staff.models import EmploymentRecord, EmploymentStatus
from src.utils.datetime import utc_now
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_user,
)
from tests.organisations.support import headers_for

URL = "/api/v1/organisations/admin/people-report"
KEY = "organisations.people_report.read"


async def _seed(db: AsyncSession):
    dept = await make_department(db)
    both = await make_user(db)  # employed and a member
    only_employed = await make_user(db)  # employed, no membership
    leaver = await make_user(db)  # employment ended, membership still active
    only_member = await make_user(db)  # member, no employment
    for user in (both, only_employed, leaver):
        await make_employee(db, user=user, department_id=dept.id)
    for user in (both, leaver, only_member):
        await service.add_member(
            db, organisation_id="gaa", user_id=user.id, role=MembershipRole.MEMBER
        )
    role = Role(name="people-report-test-role")
    db.add(role)
    await db.commit()
    await assign_role(db, user=only_member, role=role)  # assignment, no employment
    await assign_role(db, user=both, role=role)
    db.add_all(
        [
            Contact(
                organisation_id="gaa",
                email_hash="h1",
                email="private-one@example.com",
                name="Private Person",
                phone="555-0100",
                source="test",
                user_id=both.id,
            ),
            Contact(
                organisation_id="gaa",
                email_hash="h2",
                email="private-two@example.com",
                name="Other Person",
                source="test",
            ),
        ]
    )
    await db.commit()
    return both, only_employed, leaver, only_member


async def _end_employment(db: AsyncSession, user_id: uuid.UUID) -> None:
    await db.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == user_id)
        .values(
            status=EmploymentStatus.ACTIVE,
            end_date=utc_now().date() - timedelta(days=1),
        )
    )
    await db.commit()


async def test_report_counts_each_gap(db_async: AsyncSession) -> None:
    _both, only_employed, leaver, only_member = await _seed(db_async)
    await _end_employment(db_async, leaver.id)
    rows = {
        r.organisation_id: r for r in await people_report.build_people_report(db_async)
    }
    gaa = rows["gaa"]
    assert gaa.active_memberships == 3
    assert gaa.employment_records == 3
    assert gaa.live_employment_records == 2
    assert gaa.employment_without_membership == 1
    assert gaa.employment_without_membership_user_ids == [only_employed.id]
    assert gaa.leavers_with_active_membership == 1
    assert gaa.leavers_with_active_membership_user_ids == [leaver.id]
    assert (gaa.contacts_linked, gaa.contacts_unlinked) == (1, 1)
    assert gaa.assignments == 2
    assert gaa.assignments_without_membership == 0
    assert gaa.assignments_without_employment == 1
    assert gaa.assignments_without_employment_user_ids == [only_member.id]


async def test_report_writes_nothing(db_async: AsyncSession) -> None:
    await _seed(db_async)
    before = {
        r.organisation_id: vars(r)
        for r in await people_report.build_people_report(db_async)
    }
    again = {
        r.organisation_id: vars(r)
        for r in await people_report.build_people_report(db_async)
    }
    assert before == again
    assert not db_async.new
    assert not db_async.dirty


async def test_response_has_no_personal_fields(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
) -> None:
    await _seed(db_async)
    response = await async_client.get(URL, headers=superuser_token_headers_async)
    assert response.status_code == 200
    body = response.json()
    text = json.dumps(body)
    for forbidden in (
        "private-one",
        "private-two",
        "Private Person",
        "Other Person",
        "555-0100",
        "@",
    ):
        assert forbidden not in text
    allowed = {
        "organisation_id", "active_memberships", "inactive_memberships",
        "employment_records", "live_employment_records", "employment_without_membership",
        "employment_without_membership_user_ids", "leavers_with_active_membership",
        "leavers_with_active_membership_user_ids", "contacts_linked", "contacts_unlinked",
        "assignments", "assignments_without_membership", "assignments_without_employment",
        "assignments_without_employment_user_ids",
    }  # fmt: skip
    for item in body["data"]:
        assert set(item) == allowed
    assert body["count"] == len(body["data"])


async def test_non_superuser_without_the_key_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    response = await async_client.get(URL, headers=headers_for(user))
    assert response.status_code == 403
    anonymous = await async_client.get(URL)
    assert anonymous.status_code == 401


async def test_no_default_role_holds_the_key() -> None:
    assert not [name for name, (_d, keys) in DEFAULT_ROLES.items() if KEY in keys]


async def test_assignments_without_employment_counts_distinct_accounts(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    for name in ("people-report-role-a", "people-report-role-b"):
        role = Role(name=name)
        db_async.add(role)
        await db_async.commit()
        await assign_role(db_async, user=user, role=role)
    rows = {
        r.organisation_id: r for r in await people_report.build_people_report(db_async)
    }
    gaa = rows["gaa"]
    assert gaa.assignments == 2
    assert gaa.assignments_without_employment == 1
    assert gaa.assignments_without_employment_user_ids == [user.id]


async def test_ids_are_capped_in_sql_but_counts_stay_exact(
    db_async: AsyncSession, monkeypatch
) -> None:
    monkeypatch.setattr(people_report, "MAX_IDS", 2)
    dept = await make_department(db_async)
    users = [await make_user(db_async) for _ in range(4)]
    for user in users:
        await make_employee(db_async, user=user, department_id=dept.id)
    gaa = {
        r.organisation_id: r for r in await people_report.build_people_report(db_async)
    }["gaa"]
    assert gaa.employment_without_membership == 4
    assert gaa.employment_without_membership_user_ids == sorted(u.id for u in users)[:2]
