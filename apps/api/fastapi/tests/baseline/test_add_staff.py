"""Add staff: one action for account, department, approval and roles (#3237)."""

import uuid
from datetime import timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.models import Role, RoleAssignmentScope, User, UserRoleAssignment
from src.auth.utils import create_access_token
from src.baseline import service
from src.exceptions import AppException
from src.hr.models import Grade
from src.hr.workflow.models import (
    WorkflowInstance,
    WorkflowStatus,
    WorkflowStepInstance,
    WorkflowTemplate,
    WorkflowType,
)
from src.notifications import service as notification_service
from src.notifications.models import (
    NotificationSetting,
    OutboundEmail,
    SuppressionReason,
)
from src.staff.models import EmploymentRecord, EmploymentStatus
from src.staff.service import employment_for
from src.utils.datetime import utc_now
from tests.factories import (
    assign_role,
    make_department,
    make_role_with_permission,
    make_user,
)

URL = "/api/v1/hr/org/staff"
DEPT = "dept_add_staff"
GRADE = "GRADE_ADD_STAFF"
ALL_KEYS = (
    "hr.employment.manage",
    "user.accounts.create",
    "user.roles.assign",
    "hr.setup.manage",
    "hr.staff.approve_registration",
)


def _headers(user: User) -> dict[str, str]:
    token = create_access_token(user.id, expires_delta=timedelta(minutes=5))
    return {"Authorization": f"Bearer {token}"}


async def _seed(db: AsyncSession) -> None:
    await make_department(db, DEPT)
    if not await db.get(Grade, GRADE):
        db.add(Grade(id=GRADE, department_id=DEPT, code="AS", label="Officer", rank=1))
    if not await db.scalar(select(Role).where(Role.name == "staff")):
        await make_role_with_permission(db, "profile.read", role_name="staff")
    await db.commit()


async def _admin(db: AsyncSession, *keys: str) -> User:
    admin = await make_user(db)
    role, _ = await make_role_with_permission(db, *keys)
    await assign_role(
        db, user=admin, role=role, scope=RoleAssignmentScope.ALL, organisation_id="gaa"
    )
    return admin


def _body(email: str, **extra: object) -> dict[str, object]:
    return {"email": email, "department_id": DEPT, "grade_id": GRADE, **extra}


async def _emails(db: AsyncSession, email: str) -> int:
    return (
        await db.scalar(
            select(func.count())
            .select_from(OutboundEmail)
            .where(OutboundEmail.to_email == email)
        )
    ) or 0


@pytest.mark.asyncio
async def test_creates_a_new_account_in_one_step(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    admin = await _admin(db_async, *ALL_KEYS)

    response = await async_client.post(
        URL, json=_body("New.Person@example.com"), headers=_headers(admin)
    )

    assert response.status_code == 200, response.text
    data = response.json()
    assert data["account_created"]
    assert data["approved"]
    assert data["email_sent"]
    user = await db_async.scalar(
        select(User).where(func.lower(User.email) == "new.person@example.com")
    )
    assert user is not None
    await db_async.refresh(user)
    assert user.registration_pending is False
    employment = await db_async.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == user.id)
    )
    assert employment
    assert employment.department_id == DEPT
    assert await _emails(db_async, user.email) == 1


@pytest.mark.asyncio
async def test_links_an_existing_account_and_approves_a_pending_one(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    admin = await make_user(db_async, superuser=True)
    pending = await make_user(db_async)
    pending.registration_pending = True
    pending.staff_access_requested_at = utc_now()
    db_async.add(pending)
    await db_async.commit()

    response = await async_client.post(
        URL, json=_body(pending.email), headers=_headers(admin)
    )

    assert response.status_code == 200, response.text
    data = response.json()
    assert data["user_id"] == str(pending.id)
    assert data["account_created"] is False
    assert data["approved"] is True
    await db_async.refresh(pending)
    assert pending.registration_pending is False


@pytest.mark.asyncio
async def test_rerun_is_idempotent_and_sends_no_second_email(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    admin = await _admin(db_async, *ALL_KEYS)
    first = await async_client.post(
        URL, json=_body("again@example.com"), headers=_headers(admin)
    )
    second = await async_client.post(
        URL, json=_body("again@example.com"), headers=_headers(admin)
    )

    assert first.status_code == second.status_code == 200
    assert second.json()["user_id"] == first.json()["user_id"]
    assert second.json()["email_sent"] is False
    assert await _emails(db_async, "again@example.com") == 1
    users = await db_async.scalar(
        select(func.count()).select_from(User).where(User.email == "again@example.com")
    )
    records = await db_async.scalar(
        select(func.count())
        .select_from(EmploymentRecord)
        .where(EmploymentRecord.user_id == first.json()["user_id"])
    )
    assert users == 1
    assert records == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("missing", ALL_KEYS)
async def test_refuses_without_any_one_of_the_three_permissions(
    async_client: AsyncClient, db_async: AsyncSession, missing: str
) -> None:
    await _seed(db_async)
    admin = await _admin(db_async, *(key for key in ALL_KEYS if key != missing))

    response = await async_client.post(
        URL,
        json=_body(f"{missing.replace('.', '-')}@example.com"),
        headers=_headers(admin),
    )

    assert response.status_code in (403, 404)
    assert (
        await db_async.scalar(
            select(func.count())
            .select_from(User)
            .where(User.email == f"{missing.replace('.', '-')}@example.com")
        )
        == 0
    )


@pytest.mark.asyncio
async def test_refuses_a_role_the_caller_cannot_grant_and_saves_nothing(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    admin = await _admin(db_async, *ALL_KEYS)
    manager, _ = await make_role_with_permission(
        db_async, "roster.view", role_name="department-manager"
    )

    response = await async_client.post(
        URL,
        json=_body("norole@example.com", role_ids=[str(manager.id)]),
        headers=_headers(admin),
    )

    assert response.status_code == 403
    assert (
        await db_async.scalar(
            select(func.count())
            .select_from(User)
            .where(User.email == "norole@example.com")
        )
        == 0
    )
    assert await _emails(db_async, "norole@example.com") == 0


@pytest.mark.asyncio
async def test_superuser_grants_a_role_to_a_verified_account_and_audits(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:

    await _seed(db_async)
    superuser = await make_user(db_async, superuser=True)
    target = await make_user(db_async)
    db_async.add(target)
    extra, _ = await make_role_with_permission(db_async, "roster.view")
    await db_async.commit()

    response = await async_client.post(
        URL,
        json=_body(target.email, role_ids=[str(extra.id)]),
        headers=_headers(superuser),
    )

    assert response.status_code == 200, response.text
    assert response.json()["roles_granted"] == [extra.name]
    assigned = await db_async.scalar(
        select(UserRoleAssignment.id).where(
            UserRoleAssignment.user_id == target.id,
            UserRoleAssignment.role_id == extra.id,
        )
    )
    assert assigned is not None
    audit = await db_async.scalar(
        select(AuditEntry).where(
            AuditEntry.entity_type == "setup",
            AuditEntry.entity_id == str(target.id),
            AuditEntry.record_type == "staff.added",
        )
    )
    assert audit is not None
    assert audit.actor_user_id == superuser.id

    again = await async_client.post(
        URL,
        json=_body(target.email, role_ids=[str(extra.id)]),
        headers=_headers(superuser),
    )
    assert again.json()["roles_granted"] == []
    assert again.json()["roles_already_held"] == [extra.name]


@pytest.mark.asyncio
async def test_a_purely_organisation_wide_role_is_granted_at_all_scope(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    """No scope-bounded key: department scoping means nothing for it (#4255)."""
    await _seed(db_async)
    superuser = await make_user(db_async, superuser=True)
    target = await make_user(db_async)
    org_wide, _ = await make_role_with_permission(db_async, "cap.alert.escalate")
    bounded, _ = await make_role_with_permission(db_async, "roster.view")
    notice, _ = await make_role_with_permission(db_async, "notifications.notice.send")
    pending, _ = await make_role_with_permission(db_async, "cap.alert.read")
    audience, _ = await make_role_with_permission(db_async, "cap.alert.approve")
    department = await make_department(db_async, "add-staff-pending")
    db_async.add(
        NotificationSetting(
            organisation_id="gaa",
            event_key="add.staff.audience",
            recipient_roles=[audience.name],
        )
    )
    template = WorkflowTemplate(
        department_id=department.id,
        workflow_type=WorkflowType.LEAVE_REQUEST,
        name="Pending approvals",
    )
    db_async.add(template)
    await db_async.flush()
    instance = WorkflowInstance(
        workflow_template_id=template.id,
        department_id=department.id,
        workflow_type=WorkflowType.LEAVE_REQUEST,
        entity_type="leave_request",
        entity_id=uuid.uuid4(),
        requested_by_user_id=target.id,
        status=WorkflowStatus.PENDING,
        current_step_order=1,
    )
    db_async.add(instance)
    await db_async.flush()
    db_async.add(
        WorkflowStepInstance(
            workflow_instance_id=instance.id, step_order=1, required_role_id=pending.id
        )
    )
    await db_async.commit()

    response = await async_client.post(
        URL,
        json=_body(
            target.email,
            role_ids=[
                str(org_wide.id),
                str(bounded.id),
                str(notice.id),
                str(pending.id),
                str(audience.id),
            ],
        ),
        headers=_headers(superuser),
    )

    assert response.status_code == 200, response.text
    scopes = {
        row.role_id: (row.scope, row.department_id)
        for row in (
            await db_async.scalars(
                select(UserRoleAssignment).where(
                    UserRoleAssignment.user_id == target.id
                )
            )
        )
    }
    assert scopes[org_wide.id] == (RoleAssignmentScope.ALL, None)
    assert scopes[bounded.id][0] == RoleAssignmentScope.DEPARTMENT
    # Pending approval roles and saved audiences keep department scope too.
    assert scopes[pending.id][0] == RoleAssignmentScope.DEPARTMENT
    assert scopes[audience.id][0] == RoleAssignmentScope.DEPARTMENT
    # A key whose check reads the scope keeps department scope.
    assert scopes[notice.id][0] == RoleAssignmentScope.DEPARTMENT


@pytest.mark.asyncio
async def test_unverified_new_account_cannot_take_a_non_staff_role(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    superuser = await make_user(db_async, superuser=True)
    extra, _ = await make_role_with_permission(db_async, "roster.view")

    response = await async_client.post(
        URL,
        json=_body("unverified@example.com", role_ids=[str(extra.id)]),
        headers=_headers(superuser),
    )

    assert response.status_code == 403
    assert "email_verification_required" in response.text
    assert (
        await db_async.scalar(
            select(func.count())
            .select_from(User)
            .where(User.email == "unverified@example.com")
        )
        == 0
    )


@pytest.mark.asyncio
async def test_refuses_a_superuser_account(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    admin = await _admin(db_async, *ALL_KEYS)
    owner = await make_user(db_async, superuser=True)

    response = await async_client.post(
        URL, json=_body(owner.email), headers=_headers(admin)
    )

    assert response.status_code == 409


@pytest.mark.asyncio
async def test_org_admin_cannot_claim_an_account_that_did_not_ask(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    admin = await _admin(db_async, *ALL_KEYS)
    victim = await make_user(db_async)

    response = await async_client.post(
        URL, json=_body(victim.email), headers=_headers(admin)
    )

    assert response.status_code == 409
    assert "platform administrator" in response.text
    assert (
        await db_async.scalar(
            select(func.count())
            .select_from(EmploymentRecord)
            .where(EmploymentRecord.user_id == victim.id)
        )
        == 0
    )
    assert await _emails(db_async, victim.email) == 0


@pytest.mark.asyncio
async def test_org_admin_cannot_claim_an_account_even_with_a_request(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    admin = await _admin(db_async, *ALL_KEYS)
    asked = await make_user(db_async)
    asked.registration_pending = True
    asked.staff_access_requested_at = utc_now()
    db_async.add(asked)
    await db_async.commit()

    response = await async_client.post(
        URL, json=_body(asked.email), headers=_headers(admin)
    )

    assert response.status_code == 409
    assert (
        await db_async.scalar(
            select(func.count())
            .select_from(EmploymentRecord)
            .where(EmploymentRecord.user_id == asked.id)
        )
        == 0
    )
    await db_async.refresh(asked)
    assert asked.registration_pending is True


@pytest.mark.asyncio
async def test_superuser_may_place_an_account_without_a_request(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    superuser = await make_user(db_async, superuser=True)
    person = await make_user(db_async)

    response = await async_client.post(
        URL, json=_body(person.email), headers=_headers(superuser)
    )

    assert response.status_code == 200, response.text


@pytest.mark.asyncio
async def test_refuses_a_suppressed_address_for_a_new_account(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    admin = await _admin(db_async, *ALL_KEYS)
    await notification_service.suppress_email(
        session=db_async,
        email="gone@example.com",
        reason=SuppressionReason.HARD_BOUNCE,
        source_event_id=None,
    )
    await db_async.commit()

    response = await async_client.post(
        URL, json=_body("gone@example.com"), headers=_headers(admin)
    )

    assert response.status_code == 409
    assert (
        await db_async.scalar(
            select(func.count())
            .select_from(User)
            .where(User.email == "gone@example.com")
        )
        == 0
    )


@pytest.mark.asyncio
async def test_unknown_and_foreign_departments_answer_alike(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    from src.hr.models import Organisation

    await _seed(db_async)
    if not await db_async.get(Organisation, "add_staff_foreign"):
        db_async.add(Organisation(id="add_staff_foreign", code="asf", name="Foreign"))
        await db_async.flush()
    await make_department(
        db_async, "dept_add_staff_foreign", organisation_id="add_staff_foreign"
    )
    admin = await _admin(db_async, *ALL_KEYS)

    foreign = await async_client.post(
        URL,
        json={**_body("a@example.com"), "department_id": "dept_add_staff_foreign"},
        headers=_headers(admin),
    )
    missing = await async_client.post(
        URL,
        json={**_body("b@example.com"), "department_id": "no_such_dept"},
        headers=_headers(admin),
    )

    assert foreign.status_code == missing.status_code == 404
    assert foreign.json() == missing.json()


@pytest.mark.asyncio
@pytest.mark.parametrize(("superuser", "status"), [(False, 404), (True, 400)])
async def test_refuses_an_account_employed_in_another_organisation(
    async_client: AsyncClient, db_async: AsyncSession, superuser: bool, status: int
) -> None:
    """An administrator is not told that the person exists; a superuser is told that
    nobody moves between organisations. Nothing changes and nobody gets an email."""
    from src.hr.models import Organisation
    from tests.factories import make_employee

    await _seed(db_async)
    if not await db_async.get(Organisation, "add_staff_other"):
        db_async.add(Organisation(id="add_staff_other", code="aso", name="Other"))
        await db_async.flush()
    await make_department(
        db_async, "dept_add_staff_other", organisation_id="add_staff_other"
    )
    admin = (
        await make_user(db_async, superuser=True)
        if superuser
        else await _admin(db_async, *ALL_KEYS)
    )
    person = await make_user(db_async)
    await make_employee(db_async, user=person, department_id="dept_add_staff_other")

    response = await async_client.post(
        URL, json=_body(person.email), headers=_headers(admin)
    )

    assert response.status_code == status, response.text
    records = (
        await db_async.scalars(
            select(EmploymentRecord).where(EmploymentRecord.user_id == person.id)
        )
    ).all()
    assert [r.department_id for r in records] == ["dept_add_staff_other"]
    assert await _emails(db_async, person.email) == 0


async def _staff_role_assignment(
    db: AsyncSession, user: User, name: str
) -> list[UserRoleAssignment]:
    return list(
        await db.scalars(
            select(UserRoleAssignment)
            .join(Role, Role.id == UserRoleAssignment.role_id)
            .where(UserRoleAssignment.user_id == user.id, Role.name == name)
        )
    )


@pytest.mark.asyncio
async def test_a_grade_change_in_the_same_department_notifies_once(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    db_async.add(
        Grade(
            id="GRADE_ADD_STAFF_2",
            department_id=DEPT,
            code="AS2",
            label="Senior",
            rank=2,
        )
    )
    await db_async.commit()
    # A rerun that changes the grade needs the grade key too (#4134).
    admin = await _admin(db_async, *ALL_KEYS, "hr.employment.grade")
    await async_client.post(
        URL, json=_body("grade@example.com"), headers=_headers(admin)
    )

    moved = await async_client.post(
        URL,
        json=_body("grade@example.com", grade_id="GRADE_ADD_STAFF_2"),
        headers=_headers(admin),
    )

    assert moved.status_code == 200, moved.text
    assert moved.json()["email_sent"] is True
    assert await _emails(db_async, "grade@example.com") == 2


@pytest.mark.asyncio
async def test_a_rerun_keeps_the_existing_supervisor(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    admin = await _admin(db_async, *ALL_KEYS)
    boss = await async_client.post(
        URL, json=_body("boss@example.com"), headers=_headers(admin)
    )
    staff = await async_client.post(
        URL, json=_body("report@example.com"), headers=_headers(admin)
    )
    record = await db_async.scalar(
        select(EmploymentRecord).where(
            EmploymentRecord.user_id == staff.json()["user_id"]
        )
    )
    assert record is not None
    record.supervisor_id = boss.json()["user_id"]
    db_async.add(record)
    await db_async.commit()

    again = await async_client.post(
        URL, json=_body("report@example.com"), headers=_headers(admin)
    )

    assert again.status_code == 200, again.text
    await db_async.refresh(record)
    assert str(record.supervisor_id) == boss.json()["user_id"]


@pytest.mark.asyncio
async def test_an_existing_account_that_is_not_pending_gets_staff_access(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    superuser = await make_user(db_async, superuser=True)
    person = await make_user(db_async)
    assert person.registration_pending is False

    response = await async_client.post(
        URL, json=_body(person.email), headers=_headers(superuser)
    )

    assert response.status_code == 200, response.text
    held = await _staff_role_assignment(db_async, person, "staff")
    assert len(held) == 1
    assert held[0].scope == RoleAssignmentScope.SELF
    again = await async_client.post(
        URL, json=_body(person.email), headers=_headers(superuser)
    )
    assert again.json()["email_sent"] is False
    assert len(await _staff_role_assignment(db_async, person, "staff")) == 1


@pytest.mark.asyncio
async def test_an_administrator_role_is_granted_in_the_department_only(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    superuser = await make_user(db_async, superuser=True)
    person = await make_user(db_async)
    role, _ = await make_role_with_permission(
        db_async, "hr.employment.manage", role_name="hr-admin-test"
    )

    response = await async_client.post(
        URL,
        json=_body(person.email, role_ids=[str(role.id)]),
        headers=_headers(superuser),
    )

    assert response.status_code == 200, response.text
    held = await _staff_role_assignment(db_async, person, "hr-admin-test")
    assert [(item.scope, item.department_id) for item in held] == [
        (RoleAssignmentScope.DEPARTMENT, DEPT)
    ]


@pytest.mark.asyncio
async def test_a_rerun_adds_no_organisation_wide_grant_beside_a_department_one(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    superuser = await make_user(db_async, superuser=True)
    person = await make_user(db_async)
    role, _ = await make_role_with_permission(
        db_async, "hr.employment.manage", role_name="hr-admin-rerun"
    )
    body = _body(person.email, role_ids=[str(role.id)])
    await async_client.post(URL, json=body, headers=_headers(superuser))

    again = await async_client.post(URL, json=body, headers=_headers(superuser))

    assert again.json()["roles_granted"] == []
    assert again.json()["roles_already_held"] == [role.name]
    held = await _staff_role_assignment(db_async, person, role.name)
    assert [item.scope for item in held] == [RoleAssignmentScope.DEPARTMENT]


@pytest.mark.asyncio
async def test_an_older_organisation_wide_grant_is_not_stacked_with_a_department_one(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    superuser = await make_user(db_async, superuser=True)
    person = await make_user(db_async)
    role, _ = await make_role_with_permission(
        db_async, "hr.employment.manage", role_name="hr-admin-older"
    )
    await assign_role(
        db_async,
        user=person,
        role=role,
        scope=RoleAssignmentScope.ALL,
        organisation_id="gaa",
    )

    response = await async_client.post(
        URL,
        json=_body(person.email, role_ids=[str(role.id)]),
        headers=_headers(superuser),
    )

    assert response.json()["roles_already_held"] == [role.name]
    held = await _staff_role_assignment(db_async, person, role.name)
    assert [item.scope for item in held] == [RoleAssignmentScope.ALL]


@pytest.mark.asyncio
async def test_staff_access_is_not_restored_without_live_employment(
    db_async: AsyncSession,
) -> None:
    await _seed(db_async)
    superuser = await make_user(db_async, superuser=True)
    person = await make_user(db_async)

    with pytest.raises(AppException) as refused:
        await service.ensure_staff_access(db_async, superuser, person.id, "gaa")
    assert refused.value.status_code == 409
    assert await _staff_role_assignment(db_async, person, "staff") == []

    db_async.add(
        EmploymentRecord(
            user_id=person.id,
            organisation_id="gaa",
            department_id=DEPT,
            grade_id=GRADE,
            status=EmploymentStatus.TERMINATED,
        )
    )
    await db_async.commit()
    with pytest.raises(AppException):
        await service.ensure_staff_access(db_async, superuser, person.id, "gaa")
    assert await _staff_role_assignment(db_async, person, "staff") == []


@pytest.mark.asyncio
async def test_staff_access_sees_a_termination_committed_after_the_first_load(
    db_async: AsyncSession,
) -> None:
    await _seed(db_async)
    superuser = await make_user(db_async, superuser=True)
    person = await make_user(db_async)
    db_async.add(
        EmploymentRecord(
            user_id=person.id,
            organisation_id="gaa",
            department_id=DEPT,
            grade_id=GRADE,
            status=EmploymentStatus.ACTIVE,
        )
    )
    await db_async.commit()
    loaded = await employment_for(db_async, person.id)
    assert loaded is not None
    assert loaded.status == EmploymentStatus.ACTIVE
    # Another administrator ends the employment; this session's object is now stale.
    await db_async.execute(
        update(EmploymentRecord)
        .where(EmploymentRecord.user_id == person.id)
        .values(status=EmploymentStatus.TERMINATED)
        .execution_options(synchronize_session=False)
    )

    with pytest.raises(AppException) as refused:
        await service.ensure_staff_access(db_async, superuser, person.id, "gaa")

    assert refused.value.status_code == 409
    assert await _staff_role_assignment(db_async, person, "staff") == []


@pytest.mark.asyncio
async def test_restoring_staff_access_is_recorded_in_the_setup_audit(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    superuser = await make_user(db_async, superuser=True)
    person = await make_user(db_async)

    await async_client.post(URL, json=_body(person.email), headers=_headers(superuser))

    audit = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.entity_type == "setup",
                AuditEntry.entity_id == str(person.id),
                AuditEntry.record_type == "staff.added",
            )
        )
    ).one()
    assert audit.changes[0]["new"]["staff_access_restored"] is True


@pytest.mark.asyncio
async def test_a_role_whose_assignment_has_ended_is_granted_again(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    superuser = await make_user(db_async, superuser=True)
    person = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, "roster.view")
    first = await async_client.post(
        URL,
        json=_body(person.email, role_ids=[str(role.id)]),
        headers=_headers(superuser),
    )
    assert first.json()["roles_granted"] == [role.name]
    for item in await _staff_role_assignment(db_async, person, role.name):
        item.effective_to = utc_now() - timedelta(minutes=1)
        db_async.add(item)
    await db_async.commit()

    again = await async_client.post(
        URL,
        json=_body(person.email, role_ids=[str(role.id)]),
        headers=_headers(superuser),
    )

    assert again.status_code == 200, again.text
    assert again.json()["roles_granted"] == [role.name]
    assert again.json()["roles_already_held"] == []


@pytest.mark.asyncio
async def test_a_delegated_staff_grant_with_no_source_is_replaced_by_a_direct_one(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    superuser = await make_user(db_async, superuser=True)
    person = await make_user(db_async)
    first = await async_client.post(
        URL, json=_body(person.email), headers=_headers(superuser)
    )
    assert first.status_code == 200, first.text
    (grant,) = await _staff_role_assignment(db_async, person, "staff")
    grant.authority_assignment_id = uuid.uuid4()  # its source assignment is gone
    db_async.add(grant)
    await db_async.commit()

    again = await async_client.post(
        URL, json=_body(person.email), headers=_headers(superuser)
    )

    assert again.status_code == 200, again.text
    await db_async.refresh(grant)
    assert grant.authority_assignment_id is None


@pytest.mark.asyncio
async def test_expected_user_id_mismatch_is_refused_before_any_write(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    admin = await make_user(db_async, superuser=True)
    pending = await make_user(db_async)
    pending.registration_pending = True
    pending.staff_access_requested_at = utc_now()
    db_async.add(pending)
    await db_async.commit()
    old_email = pending.email
    pending.email = "moved-away-3295@example.com"
    await db_async.commit()

    response = await async_client.post(
        URL,
        json=_body(old_email, expected_user_id=str(pending.id)),
        headers=_headers(admin),
    )

    assert response.status_code == 409, response.text
    assert (
        await db_async.scalar(select(User).where(func.lower(User.email) == old_email))
        is None
    )
    await db_async.refresh(pending)
    assert pending.registration_pending is True
    assert await employment_for(db_async, pending.id) is None
    assert await _staff_role_assignment(db_async, pending, "staff") == []
    assert await _emails(db_async, old_email) == 0
    assert await _emails(db_async, pending.email) == 0


@pytest.mark.asyncio
async def test_expected_user_id_matching_approves_the_bound_person(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    admin = await make_user(db_async, superuser=True)
    pending = await make_user(db_async)
    pending.registration_pending = True
    pending.staff_access_requested_at = utc_now()
    db_async.add(pending)
    await db_async.commit()

    response = await async_client.post(
        URL,
        json=_body(pending.email, expected_user_id=str(pending.id)),
        headers=_headers(admin),
    )

    assert response.status_code == 200, response.text
    assert response.json()["user_id"] == str(pending.id)
