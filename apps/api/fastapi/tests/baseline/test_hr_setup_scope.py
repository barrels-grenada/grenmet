"""HR setup routes: ``hr.setup.manage`` held per organisation (issue #1080).

An organisation's HR admin may run HR setup for their own organisation only. Every
other caller, including a holder of the key for a different organisation, is
refused. Superusers keep access everywhere. Role bundles and product-access policies
are shared definitions, so they stay superuser-only.
"""

from datetime import timedelta

import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import Role, RoleAssignmentScope, User, UserRoleAssignment
from src.auth.permissions import (
    DEFAULT_ROLES,
    EMPLOYMENT_SPLIT_KEYS,
    ORGANISATION_BOUND_KEYS,
    seed_permissions_and_roles_async,
)
from src.auth.utils import create_access_token
from src.baseline.models import ApprovalPolicy
from src.hr.models import Grade, Organisation
from src.setup_steps import SetupStep
from src.staff.models import EmploymentRecord, StaffCredential
from src.utils.datetime import utc_now
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)

KEY = "hr.setup.manage"
OWN_ORG = "gaa"
FOREIGN_ORG = "org_setup_foreign"
OWN_DEPT = "dept_setup_own"
FOREIGN_DEPT = "dept_setup_foreign"
OWN_GRADE = "GRADE_SETUP_OWN"
FOREIGN_GRADE = "GRADE_SETUP_FOREIGN"
GRADE_BODY = {
    "department_id": OWN_DEPT,
    "code": "OWN",
    "label": "Own grade",
    "rank": 1,
}


def _headers(user: User) -> dict[str, str]:
    token = create_access_token(user.id, expires_delta=timedelta(minutes=5))
    return {"Authorization": f"Bearer {token}"}


async def _seed(db: AsyncSession) -> None:
    if not await db.get(Organisation, FOREIGN_ORG):
        db.add(Organisation(id=FOREIGN_ORG, code=FOREIGN_ORG, name="Foreign"))
        await db.flush()
    await make_department(db, OWN_DEPT, organisation_id=OWN_ORG)
    await make_department(db, FOREIGN_DEPT, organisation_id=FOREIGN_ORG)
    db.add(Grade(id=OWN_GRADE, department_id=OWN_DEPT, code="OWN", label="Own", rank=1))
    db.add(
        Grade(
            id=FOREIGN_GRADE,
            department_id=FOREIGN_DEPT,
            code="FOREIGN",
            label="Foreign",
            rank=1,
        )
    )
    await db.commit()


async def _setup_admin(
    db: AsyncSession,
    organisation_id: str = OWN_ORG,
    scope: RoleAssignmentScope = RoleAssignmentScope.ALL,
) -> User:
    """A user holding ``hr.setup.manage`` at ``scope`` (organisation-wide by default)."""
    admin = await make_user(db)
    employee_dept = None
    if scope != RoleAssignmentScope.ALL:
        await make_employee(db, user=admin, department_id=OWN_DEPT)
        employee_dept = OWN_DEPT
    # The split keys travel with the broad key (migration hrsetupsplits20261211).
    role, _ = await make_role_with_permission(
        db,
        KEY,
        "hr.staff.offboard",
        "hr.staff.approve_registration",
        "hr.catalogue.apply",
        "hr.employment.grade",
    )
    await assign_role(
        db,
        user=admin,
        role=role,
        scope=scope,
        department_id=employee_dept
        if scope == RoleAssignmentScope.DEPARTMENT
        else None,
        organisation_id=organisation_id,
    )
    return admin


@pytest.mark.asyncio
async def test_own_organisation_admin_reads_setup_grades(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    admin = await _setup_admin(db_async)

    response = await async_client.get(
        f"/api/v1/hr/setup/grades?organisation_id={OWN_ORG}",
        headers=_headers(admin),
    )

    assert response.status_code == 200
    ids = {grade["id"] for grade in response.json()}
    assert OWN_GRADE in ids
    assert FOREIGN_GRADE not in ids


@pytest.mark.asyncio
async def test_admin_refused_other_organisation_grades(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    admin = await _setup_admin(db_async)

    response = await async_client.get(
        f"/api/v1/hr/setup/grades?organisation_id={FOREIGN_ORG}",
        headers=_headers(admin),
    )

    assert response.status_code == 404


@pytest.mark.asyncio
async def test_admin_must_name_an_organisation_for_grades(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    admin = await _setup_admin(db_async)

    response = await async_client.get(
        "/api/v1/hr/setup/grades", headers=_headers(admin)
    )

    assert response.status_code == 403


@pytest.mark.asyncio
async def test_admin_cannot_save_grade_in_other_organisation(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    admin = await _setup_admin(db_async)
    body = {**GRADE_BODY, "department_id": FOREIGN_DEPT, "code": "PWNED"}

    response = await async_client.put(
        "/api/v1/hr/setup/grades/GRADE_SETUP_NEW",
        headers=_headers(admin),
        json=body,
    )

    assert response.status_code == 404
    assert await db_async.get(Grade, "GRADE_SETUP_NEW") is None


@pytest.mark.asyncio
async def test_admin_saves_grade_in_own_organisation(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    admin = await _setup_admin(db_async)

    response = await async_client.put(
        "/api/v1/hr/setup/grades/GRADE_SETUP_NEW",
        headers=_headers(admin),
        json={**GRADE_BODY, "code": "NEW"},
    )

    assert response.status_code == 200
    assert (await db_async.get(Grade, "GRADE_SETUP_NEW")).department_id == OWN_DEPT


@pytest.mark.asyncio
async def test_user_without_key_refused(
    async_client: AsyncClient,
    db_async: AsyncSession,
    normal_user_token_headers_async: dict[str, str],
) -> None:
    await _seed(db_async)

    response = await async_client.get(
        f"/api/v1/hr/setup/grades?organisation_id={OWN_ORG}",
        headers=normal_user_token_headers_async,
    )

    assert response.status_code == 403


@pytest.mark.asyncio
async def test_superuser_keeps_every_organisation(
    async_client: AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
) -> None:
    await _seed(db_async)

    response = await async_client.get(
        f"/api/v1/hr/setup/grades?organisation_id={FOREIGN_ORG}",
        headers=superuser_token_headers_async,
    )

    assert response.status_code == 200
    assert FOREIGN_GRADE in {grade["id"] for grade in response.json()}


@pytest.mark.asyncio
async def test_role_bundles_stay_superuser_only(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    admin = await _setup_admin(db_async)

    response = await async_client.get("/api/v1/hr/setup/roles", headers=_headers(admin))

    assert response.status_code == 403


@pytest.mark.asyncio
async def test_policy_update_scoped_to_department_organisation(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    admin = await _setup_admin(db_async)
    key = f"hr:{FOREIGN_DEPT}:leave"
    db_async.add(ApprovalPolicy(key=key, allow_self_approval=False))
    await db_async.commit()

    response = await async_client.put(
        f"/api/v1/hr/setup/policies/{key}",
        headers=_headers(admin),
        json={"allow_self_approval": True, "require_distinct_approvers": True},
    )

    assert response.status_code == 404
    policy = await db_async.get(ApprovalPolicy, key)
    await db_async.refresh(policy)
    assert policy.allow_self_approval is False


@pytest.mark.asyncio
async def test_balance_import_scoped_to_organisation(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    admin = await _setup_admin(db_async)

    response = await async_client.post(
        "/api/v1/hr/setup/staff/balances/import",
        headers=_headers(admin),
        json={
            "organisation_id": FOREIGN_ORG,
            "source": "HrPlus",
            "as_of": "2026-01-01",
            "csv": "employee_number,leave_type,balance\nX1,ANNUAL,1\n",
            "apply": True,
        },
    )

    assert response.status_code == 404


@pytest.mark.asyncio
async def test_offboard_refused_for_staff_in_other_organisation(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    admin = await _setup_admin(db_async)
    colleague = await make_user(db_async)
    await make_employee(db_async, user=colleague, department_id=FOREIGN_DEPT)
    db_async.add(
        StaffCredential(
            user_id=colleague.id,
            department_id=FOREIGN_DEPT,
            grade_id=FOREIGN_GRADE,
            number="FOR-1",
        )
    )
    await db_async.commit()

    response = await async_client.post(
        f"/api/v1/hr/setup/staff/{colleague.id}/offboard",
        headers=_headers(admin),
    )

    assert response.status_code == 404
    await db_async.refresh(colleague)
    assert colleague.is_active is True


@pytest.mark.asyncio
async def test_admin_cannot_claim_account_with_no_organisation(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    admin = await _setup_admin(db_async)
    stranger = await make_user(db_async)

    response = await async_client.put(
        f"/api/v1/hr/setup/staff/{stranger.id}",
        headers=_headers(admin),
        json={"department_id": OWN_DEPT, "grade_id": OWN_GRADE},
    )

    assert response.status_code == 403
    assert await db_async.get(StaffCredential, stranger.id) is None


@pytest.mark.asyncio
async def test_key_is_global_and_held_by_hr_admin_bundle() -> None:
    assert KEY not in ORGANISATION_BOUND_KEYS
    assert KEY in DEFAULT_ROLES["hr-admin"][1]


@pytest.mark.asyncio
async def test_seed_backfills_key_onto_existing_hr_admin_role(
    db_async: AsyncSession,
) -> None:
    # Deployed databases already have hr-admin without the key. The seed adds it
    # once, then an owner's later removal sticks.
    # Simulate a deployed database: an hr-admin role seeded before the key existed.
    role = (
        await db_async.execute(select(Role).where(Role.name == "hr-admin"))
    ).scalar_one_or_none()
    if role is None:
        role = Role(name="hr-admin", description="Deployed before hr.setup.manage")
        db_async.add(role)
        await db_async.flush()
    await db_async.refresh(role, ["permissions"])
    role.permissions = [p for p in role.permissions if p.key != KEY]
    marker = await db_async.get(SetupStep, f"bundle:hr-admin:{KEY}")
    if marker is not None:
        await db_async.delete(marker)
    await db_async.commit()

    await seed_permissions_and_roles_async(db_async)
    await db_async.refresh(role, ["permissions"])
    assert KEY in {p.key for p in role.permissions}

    role.permissions = [p for p in role.permissions if p.key != KEY]
    await db_async.commit()
    await seed_permissions_and_roles_async(db_async)
    await db_async.refresh(role, ["permissions"])
    assert KEY not in {p.key for p in role.permissions}


async def _own_colleague(db: AsyncSession) -> User:
    colleague = await make_user(db)
    await make_employee(db, user=colleague, department_id=OWN_DEPT)
    db.add(
        StaffCredential(
            user_id=colleague.id,
            department_id=OWN_DEPT,
            grade_id=OWN_GRADE,
            number=f"OWN-{str(colleague.id)[:6]}",
        )
    )
    await db.commit()
    return colleague


def _setup_requests(colleague: User) -> list[tuple[str, str, dict | None]]:
    base = "/api/v1/hr/setup"
    key = f"hr:{OWN_DEPT}:leave"
    return [
        ("POST", f"{base}/staff/{colleague.id}/offboard", None),
        (
            "PUT",
            f"{base}/staff/{colleague.id}",
            {"department_id": OWN_DEPT, "grade_id": OWN_GRADE},
        ),
        ("POST", f"{base}/staff/{colleague.id}/approve-registration", None),
        (
            "PUT",
            f"{base}/policies/{key}",
            {"allow_self_approval": False, "require_distinct_approvers": True},
        ),
        ("PUT", f"{base}/grades/{OWN_GRADE}", GRADE_BODY),
        ("GET", f"{base}/grades?organisation_id={OWN_ORG}", None),
        ("GET", f"{base}/staff?organisation_id={OWN_ORG}", None),
        ("GET", f"{base}/catalogue?department_id={OWN_DEPT}", None),
        ("POST", f"{base}/catalogue", {"department_id": OWN_DEPT}),
        ("GET", f"{base}/departments?organisation_id={OWN_ORG}", None),
        ("GET", f"{base}/policies?organisation_id={OWN_ORG}", None),
        (
            "POST",
            f"{base}/staff/{colleague.id}/balance",
            {"leave_type": "VACATION", "balance": "1.00", "reason": "Opening balance"},
        ),
        (
            "POST",
            f"{base}/staff/balances/import",
            {
                "organisation_id": OWN_ORG,
                "source": "HrPlus",
                "as_of": "2026-01-01",
                "csv": "employee_number,leave_type,balance\nX1,VACATION,1\n",
                "apply": False,
            },
        ),
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "scope", [RoleAssignmentScope.DEPARTMENT, RoleAssignmentScope.SELF]
)
async def test_scoped_setup_holder_is_refused_everywhere(
    async_client: AsyncClient, db_async: AsyncSession, scope: RoleAssignmentScope
) -> None:
    await _seed(db_async)
    admin = await _setup_admin(db_async, scope=scope)
    colleague = await _own_colleague(db_async)

    for method, path, body in _setup_requests(colleague):
        response = await async_client.request(
            method, path, headers=_headers(admin), json=body
        )
        assert response.status_code == 403, (scope, method, path)

    await db_async.refresh(colleague)
    assert colleague.is_active is True


@pytest.mark.asyncio
async def test_organisation_wide_setup_holder_is_not_refused(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    admin = await _setup_admin(db_async)
    colleague = await _own_colleague(db_async)
    db_async.add(ApprovalPolicy(key=f"hr:{OWN_DEPT}:leave", allow_self_approval=False))
    await db_async.commit()

    for method, path, body in _setup_requests(colleague):
        if path.endswith("/offboard"):
            continue  # last: it deactivates the target
        response = await async_client.request(
            method, path, headers=_headers(admin), json=body
        )
        assert response.status_code not in (403, 404), (method, path)

    offboard = await async_client.post(
        f"/api/v1/hr/setup/staff/{colleague.id}/offboard", headers=_headers(admin)
    )
    assert offboard.status_code == 200


@pytest.mark.asyncio
async def test_expired_setup_grant_is_refused_everywhere(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    admin = await _setup_admin(db_async)
    colleague = await _own_colleague(db_async)
    for grant in await db_async.scalars(
        select(UserRoleAssignment).where(UserRoleAssignment.user_id == admin.id)
    ):
        grant.effective_to = utc_now() - timedelta(minutes=1)
    await db_async.commit()

    for method, path, body in _setup_requests(colleague):
        response = await async_client.request(
            method, path, headers=_headers(admin), json=body
        )
        assert response.status_code in (403, 404), (method, path)

    await db_async.refresh(colleague)
    assert colleague.is_active is True


@pytest.mark.asyncio
async def test_setup_move_of_an_organisation_wide_role_holder_needs_hr_authority(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _seed(db_async)
    await make_department(db_async, "dept_setup_dest", organisation_id=OWN_ORG)
    db_async.add(
        Grade(
            id="GRADE_SETUP_DEST",
            department_id="dept_setup_dest",
            code="D",
            label="D",
            rank=1,
        )
    )
    await db_async.commit()
    admin = await _setup_admin(db_async)  # hr.setup.manage only, no employment key
    colleague = await _own_colleague(db_async)
    role, _ = await make_role_with_permission(db_async, "roster.view")
    wide = await assign_role(
        db_async, user=colleague, role=role, scope=RoleAssignmentScope.ALL
    )
    move = {"department_id": "dept_setup_dest", "grade_id": "GRADE_SETUP_DEST"}

    refused = await async_client.put(
        f"/api/v1/hr/setup/staff/{colleague.id}", headers=_headers(admin), json=move
    )
    assert refused.status_code == 403
    await db_async.refresh(wide)
    assert wide.effective_to is None

    hr_role, _ = await make_role_with_permission(
        db_async, "hr.employment.manage", *EMPLOYMENT_SPLIT_KEYS
    )
    await assign_role(db_async, user=admin, role=hr_role, scope=RoleAssignmentScope.ALL)
    allowed = await async_client.put(
        f"/api/v1/hr/setup/staff/{colleague.id}", headers=_headers(admin), json=move
    )
    assert allowed.status_code != 403, allowed.text
    await db_async.refresh(wide)
    assert wide.effective_to is not None


@pytest.mark.asyncio
async def test_setup_department_move_needs_the_transfer_key(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    """#3424 D3: the staff-setup route moves a person too, so it needs the key."""
    await _seed(db_async)
    await make_department(db_async, "dept_setup_dest2", organisation_id=OWN_ORG)
    db_async.add(
        Grade(
            id="GRADE_SETUP_DEST2",
            department_id="dept_setup_dest2",
            code="E",
            label="E",
            rank=1,
        )
    )
    await db_async.commit()
    admin = await _setup_admin(db_async)
    colleague = await _own_colleague(db_async)
    move = {"department_id": "dept_setup_dest2", "grade_id": "GRADE_SETUP_DEST2"}
    without, _ = await make_role_with_permission(db_async, "hr.employment.manage")
    await assign_role(db_async, user=admin, role=without, scope=RoleAssignmentScope.ALL)

    refused = await async_client.put(
        f"/api/v1/hr/setup/staff/{colleague.id}", headers=_headers(admin), json=move
    )
    assert refused.status_code == 403

    with_key, _ = await make_role_with_permission(db_async, "hr.employment.transfer")
    await assign_role(
        db_async, user=admin, role=with_key, scope=RoleAssignmentScope.ALL
    )
    allowed = await async_client.put(
        f"/api/v1/hr/setup/staff/{colleague.id}", headers=_headers(admin), json=move
    )
    assert allowed.status_code != 403, allowed.text


@pytest.mark.asyncio
async def test_setup_grade_change_in_the_same_department_needs_the_grade_key(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    """#4134: a same-department grade change has its own key, not only hr.setup.manage."""
    await _seed(db_async)
    db_async.add(
        Grade(id="GRADE_OWN_B", department_id=OWN_DEPT, code="B", label="B", rank=2)
    )
    await db_async.commit()
    colleague = await _own_colleague(db_async)
    employment = await db_async.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == colleague.id)
    )
    assert employment is not None
    employment.grade_id = OWN_GRADE
    await db_async.commit()
    admin = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, KEY)
    await assign_role(db_async, user=admin, role=role, scope=RoleAssignmentScope.ALL)
    change = {"department_id": OWN_DEPT, "grade_id": "GRADE_OWN_B"}
    same = {"department_id": OWN_DEPT, "grade_id": OWN_GRADE}

    # Saving the same grade (a baseline edit) needs no grade key.
    unchanged = await async_client.put(
        f"/api/v1/hr/setup/staff/{colleague.id}", headers=_headers(admin), json=same
    )
    assert unchanged.status_code != 403, unchanged.text

    refused = await async_client.put(
        f"/api/v1/hr/setup/staff/{colleague.id}", headers=_headers(admin), json=change
    )
    assert refused.status_code == 403
    await db_async.refresh(employment)
    assert employment.grade_id == OWN_GRADE

    with_key, _ = await make_role_with_permission(db_async, "hr.employment.grade")
    await assign_role(
        db_async, user=admin, role=with_key, scope=RoleAssignmentScope.ALL
    )
    allowed = await async_client.put(
        f"/api/v1/hr/setup/staff/{colleague.id}", headers=_headers(admin), json=change
    )
    assert allowed.status_code == 200, allowed.text
    await db_async.refresh(employment)
    assert employment.grade_id == "GRADE_OWN_B"
