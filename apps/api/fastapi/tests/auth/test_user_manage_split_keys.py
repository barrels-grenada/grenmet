"""Account administration has one key per action, split from user.manage (#3424, D2).

Nobody who could act before loses it: every default role holding ``user.manage``
holds each split key (the migration copies existing roles,
``tests/test_user_manage_splits_migration.py``). A role holding one split key does
exactly that action, a role holding only ``user.manage`` no longer reaches them,
and each split key keeps ``user.manage``'s two-step requirement.
"""

import pytest
from cryptography.fernet import Fernet
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload
from sqlalchemy.orm.attributes import set_committed_value

from src.auth import privileged_mfa, service, totp
from src.auth.access import effective_roles
from src.auth.config import auth_settings
from src.auth.models import Role, RoleAssignmentScope, User
from src.auth.permissions import (
    DECLARED_PERMISSIONS,
    DEFAULT_ROLES,
    LATE_BUNDLE_KEYS,
    TWO_STEP_PERMISSION_KEYS,
    USER_MANAGE_SPLIT_KEYS,
    seed_permissions_and_roles_async,
)
from src.auth.schemas import UserRoleAssignmentCreate
from src.exceptions import AppException
from src.hr import service as hr_service
from src.hr.schemas import DepartmentCreate
from src.utils.datetime import utc_now
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_supervised_pair,
    make_user,
)

BROAD = "user.manage"
CREATE = "user.accounts.create"
DEACTIVATE = "user.accounts.deactivate"
ASSIGN = "user.roles.assign"
SETUP = "user.sign_in_setup.issue"
DEPARTMENTS = "hr.departments.manage"
SETUP_URL = "/api/v1/auth/onboarding/{user_id}/sign-in-setup"
ISSUE = {"identity_confirmed": True, "reason": "Work mailbox not live yet"}


@pytest.fixture(autouse=True)
def encryption_keys(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )


def _bundle_keys() -> dict[str, set[str]]:
    keys = {name: set(bundle) for name, (_d, bundle) in DEFAULT_ROLES.items()}
    for role_name, key in LATE_BUNDLE_KEYS:
        keys[role_name].add(key)
    return keys


def test_the_split_keys_are_the_five_in_the_key_split_table() -> None:
    assert set(USER_MANAGE_SPLIT_KEYS) == {
        CREATE,
        DEACTIVATE,
        ASSIGN,
        SETUP,
        DEPARTMENTS,
    }


def test_every_default_role_holding_user_manage_holds_each_split_key() -> None:
    holders = {n: k for n, k in _bundle_keys().items() if BROAD in k}
    assert {"hr-admin", "department-manager"} <= set(holders)
    for name, keys in holders.items():
        assert set(USER_MANAGE_SPLIT_KEYS) <= keys, name


def test_no_default_role_holds_a_split_key_without_user_manage() -> None:
    for name, keys in _bundle_keys().items():
        if keys & set(USER_MANAGE_SPLIT_KEYS):
            assert BROAD in keys, name


def test_each_split_key_keeps_the_two_step_requirement_of_user_manage() -> None:
    risk = {p.key: p.risk for p in DECLARED_PERMISSIONS}
    for key in USER_MANAGE_SPLIT_KEYS:
        assert risk[key] == risk[BROAD], key
        assert key in TWO_STEP_PERMISSION_KEYS, key


@pytest.mark.parametrize("key", USER_MANAGE_SPLIT_KEYS)
async def test_a_holder_of_one_split_key_must_use_two_step_sign_in(
    db_async: AsyncSession, key: str
) -> None:
    holder, _employee, _dept, _role = await make_supervised_pair(db_async, key)
    assert await privileged_mfa.is_privileged(db_async, holder)
    assert await service.holds_user_admin_key(db_async, holder)


# --- user.roles.assign --------------------------------------------------------


async def _grantor(db: AsyncSession, *keys: str) -> tuple[User, User, Role]:
    """A department-scoped grantor holding ``keys`` plus every staff key."""
    await seed_permissions_and_roles_async(db)
    department = await make_department(db, "split-keys-met")
    grantor, target = await make_user(db), await make_user(db)
    for user in (grantor, target):
        await make_employee(db, user=user, department_id=department.id)
    role, _ = await make_role_with_permission(db, *keys, *DEFAULT_ROLES["staff"][1])
    await assign_role(
        db,
        user=grantor,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department.id,
    )
    set_committed_value(grantor, "roles", await effective_roles(db, grantor))
    staff = await db.scalar(
        select(Role).where(Role.name == "staff").options(selectinload(Role.permissions))
    )
    assert staff is not None
    return grantor, target, staff


async def test_role_assign_key_alone_delegates_the_staff_role(
    db_async: AsyncSession,
) -> None:
    grantor, target, staff = await _grantor(db_async, ASSIGN)
    grant = await service.create_user_role_assignment(
        session=db_async,
        current_user=grantor,
        assignment_in=UserRoleAssignmentCreate(user_id=target.id, role_id=staff.id),
    )
    assert grant.authority_assignment_id is not None
    assert [r.name for r in await effective_roles(db_async, target)] == ["staff"]


async def test_user_manage_alone_no_longer_delegates_roles(
    db_async: AsyncSession,
) -> None:
    grantor, target, staff = await _grantor(db_async, BROAD)
    with pytest.raises(AppException):
        await service.create_user_role_assignment(
            session=db_async,
            current_user=grantor,
            assignment_in=UserRoleAssignmentCreate(user_id=target.id, role_id=staff.id),
        )


@pytest.mark.parametrize("key", [BROAD, SETUP, DEPARTMENTS, CREATE])
async def test_the_role_assignment_routes_refuse_other_account_keys(
    async_client, db_async: AsyncSession, key: str
) -> None:
    holder, employee, _dept, _role = await make_supervised_pair(db_async, key)
    response = await async_client.get(
        "/api/v1/auth/role-assignments",
        params={"user_id": str(employee.id)},
        headers=await _headers(db_async, holder),
    )
    assert response.status_code == 403, response.text


# --- user.sign_in_setup.issue -------------------------------------------------


async def _headers(db: AsyncSession, user: User, *, verified: bool = True) -> dict:
    """Bearer headers; the authenticator is enrolled, MFA passed when ``verified``."""
    user.totp_secret = totp.encrypt_secret(totp.generate_secret())
    user.totp_enabled = True
    await db.commit()
    stored, _ = await service.create_session(
        session=db,
        user=user,
        app_name=None,
        enforce_approval=False,
        mfa_verified_at=utc_now() if verified else None,
    )
    token, _ = service.issue_access_token_for_user(user=user, db_session=stored)
    return {"Authorization": f"Bearer {token}"}


async def test_sign_in_setup_key_alone_issues_a_link(
    async_client, db_async: AsyncSession
) -> None:
    issuer, employee, _dept, _role = await make_supervised_pair(db_async, SETUP)
    response = await async_client.post(
        SETUP_URL.format(user_id=employee.id),
        headers=await _headers(db_async, issuer),
        json=ISSUE,
    )
    assert response.status_code == 201, response.text


@pytest.mark.parametrize("key", [BROAD, ASSIGN, DEPARTMENTS])
async def test_other_account_keys_cannot_issue_a_sign_in_setup_link(
    async_client, db_async: AsyncSession, key: str
) -> None:
    holder, employee, _dept, _role = await make_supervised_pair(db_async, key)
    response = await async_client.post(
        SETUP_URL.format(user_id=employee.id),
        headers=await _headers(db_async, holder),
        json=ISSUE,
    )
    assert response.status_code == 403, response.text


async def test_sign_in_setup_key_still_needs_an_mfa_verified_session(
    async_client, db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", "disabled")
    issuer, employee, _dept, _role = await make_supervised_pair(db_async, SETUP)
    response = await async_client.post(
        SETUP_URL.format(user_id=employee.id),
        headers=await _headers(db_async, issuer, verified=False),
        json=ISSUE,
    )
    assert response.status_code == 403
    assert "Sign in again" in response.text


@pytest.mark.parametrize("key", [ASSIGN, CREATE, DEPARTMENTS])
async def test_a_holder_of_a_split_key_is_never_set_up_by_another_manager(
    async_client, db_async: AsyncSession, key: str
) -> None:
    issuer, employee, _dept, _role = await make_supervised_pair(db_async, SETUP, key)
    target_role, _ = await make_role_with_permission(db_async, key)
    await assign_role(db_async, user=employee, role=target_role)
    response = await async_client.post(
        SETUP_URL.format(user_id=employee.id),
        headers=await _headers(db_async, issuer),
        json=ISSUE,
    )
    assert response.status_code == 403, response.text


# --- hr.departments.manage ----------------------------------------------------


async def _org_admin(db: AsyncSession, *keys: str) -> User:
    admin = await make_user(db)
    department = await make_department(db, "split-keys-hr")
    await make_employee(db, user=admin, department_id=department.id)
    role, _ = await make_role_with_permission(db, *keys)
    await assign_role(
        db, user=admin, role=role, scope=RoleAssignmentScope.ALL, organisation_id="gaa"
    )
    return admin


async def test_departments_key_alone_creates_a_department(
    db_async: AsyncSession,
) -> None:
    admin = await _org_admin(db_async, DEPARTMENTS)
    department = await hr_service.create_department(
        session=db_async,
        current_user=admin,
        payload=DepartmentCreate(
            id="dept_split_keys", name="Split keys", organisation_id="gaa"
        ),
    )
    assert department.organisation_id == "gaa"


@pytest.mark.parametrize("key", [BROAD, ASSIGN, SETUP])
async def test_other_account_keys_cannot_create_a_department(
    db_async: AsyncSession, key: str
) -> None:
    admin = await _org_admin(db_async, key)
    with pytest.raises(AppException):
        await hr_service.create_department(
            session=db_async,
            current_user=admin,
            payload=DepartmentCreate(
                id="dept_split_refused", name="Refused", organisation_id="gaa"
            ),
        )


# --- user.manage keeps listing and reading accounts in scope ------------------


async def test_user_manage_alone_still_lists_accounts_in_scope(
    async_client, db_async: AsyncSession
) -> None:
    manager, employee, _dept, _role = await make_supervised_pair(db_async, BROAD)
    response = await async_client.get(
        "/api/v1/auth/users", headers=await _headers(db_async, manager)
    )
    assert response.status_code == 200, response.text
    assert str(employee.id) in {row["id"] for row in response.json()["data"]}
