"""Turning self-approval on, or distinct approvers off, needs its own key and a step-up (#3905).

Both routes that write the two flags are covered: ``PUT /hr/setup/policies/{key}``
and ``PUT /hr/setup/workflows/{id}``. The safe direction needs only the ordinary
setup permission.
"""

import uuid

import pytest
from cryptography.fernet import Fernet
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.config import auth_settings
from src.auth.models import RoleAssignmentScope, User
from src.baseline.models import ApprovalPolicy
from src.hr.models import Organisation
from src.hr.workflow.models import (
    WorkflowStepTemplate,
    WorkflowTemplate,
    WorkflowType,
)
from src.staff.models import Department
from tests.auth.test_step_up import make_admin
from tests.factories import (
    assign_role,
    make_department,
    make_role_with_permission,
    make_user,
)
from tests.hr.payroll_setup import headers_for

pytestmark = pytest.mark.real_step_up

DEPT = "dept_policy_guard"
KEY = f"hr:{DEPT}:LEAVE_REQUEST"
URL = f"/api/v1/hr/setup/policies/{KEY}"
SETUP = "hr.setup.manage"
GUARD = "hr.approval_policy.weaken"
WEAK_SELF = {"allow_self_approval": True, "require_distinct_approvers": True}
WEAK_DISTINCT = {"allow_self_approval": False, "require_distinct_approvers": False}
SAFE = {"allow_self_approval": False, "require_distinct_approvers": True}


@pytest.fixture(autouse=True)
def totp_keys(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )


async def _policy(db: AsyncSession, *, weak: bool = False) -> None:
    await make_department(db, DEPT, organisation_id="gaa")
    db.add(
        ApprovalPolicy(
            key=KEY,
            allow_self_approval=weak,
            require_distinct_approvers=not weak,
        )
    )
    await db.commit()


async def _holder(db: AsyncSession, *keys: str) -> User:
    user = await make_user(db)
    role, _ = await make_role_with_permission(db, *keys)
    await assign_role(
        db,
        user=user,
        role=role,
        scope=RoleAssignmentScope.ALL,
        organisation_id="gaa",
    )
    return user


async def _flags(db: AsyncSession) -> tuple[bool, bool]:
    policy = await db.get(ApprovalPolicy, KEY)
    assert policy is not None
    await db.refresh(policy)
    return policy.allow_self_approval, policy.require_distinct_approvers


def _step_up_required(response) -> bool:
    return response.status_code == 403 and response.json().get("code") == (
        "step_up_required"
    )


@pytest.mark.parametrize("body", [WEAK_SELF, WEAK_DISTINCT])
async def test_weakening_is_refused_without_the_key(
    async_client: AsyncClient, db_async: AsyncSession, body: dict[str, bool]
) -> None:
    await _policy(db_async)
    user = await _holder(db_async, SETUP)
    headers = await headers_for(db_async, user, mfa=True)

    response = await async_client.put(URL, headers=headers, json=body)

    assert response.status_code == 403
    assert not _step_up_required(response)
    assert await _flags(db_async) == (False, True)


@pytest.mark.parametrize("body", [WEAK_SELF, WEAK_DISTINCT])
async def test_weakening_with_the_key_needs_a_step_up(
    async_client: AsyncClient, db_async: AsyncSession, body: dict[str, bool]
) -> None:
    await _policy(db_async)
    user = await _holder(db_async, SETUP, GUARD)
    headers = await headers_for(db_async, user, mfa=True, step_up=False)

    response = await async_client.put(URL, headers=headers, json=body)

    assert _step_up_required(response), response.text
    assert await _flags(db_async) == (False, True)


async def test_weakening_is_allowed_with_the_key_and_a_step_up_and_audited(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _policy(db_async)
    user = await _holder(db_async, SETUP, GUARD)
    headers = await headers_for(db_async, user, mfa=True)

    response = await async_client.put(URL, headers=headers, json=WEAK_SELF)

    assert response.status_code == 200, response.text
    assert await _flags(db_async) == (True, True)
    entry = (
        await db_async.execute(
            select(AuditEntry).where(AuditEntry.record_type == "approval.policy")
        )
    ).scalar_one()
    details = entry.changes[0]["new"]
    assert entry.actor_user_id == user.id
    assert details["before"] == {
        "allow_self_approval": False,
        "require_distinct_approvers": True,
    }
    assert details["after"] == {
        "allow_self_approval": True,
        "require_distinct_approvers": True,
    }


async def test_a_code_given_in_operations_does_not_weaken_a_policy(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    """It is for Janitor access alone (#5225); the same code in GMS Admin does."""
    await _policy(db_async)
    ops = await make_admin(db_async, app_name="ops", stepped_up=True)
    refused = await async_client.put(URL, headers=ops.headers, json=WEAK_SELF)
    assert _step_up_required(refused), refused.text
    assert await _flags(db_async) == (False, True)
    portal = await make_admin(db_async, app_name="gaa-admin", stepped_up=True)
    saved = await async_client.put(URL, headers=portal.headers, json=WEAK_SELF)
    assert saved.status_code == 200, saved.text


async def test_superuser_holds_the_key_but_still_steps_up(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _policy(db_async)
    superuser = await make_user(db_async, superuser=True)
    plain = await headers_for(db_async, superuser, mfa=True, step_up=False)

    refused = await async_client.put(URL, headers=plain, json=WEAK_SELF)
    assert _step_up_required(refused), refused.text

    fresh = await headers_for(db_async, superuser, mfa=True)
    allowed = await async_client.put(URL, headers=fresh, json=WEAK_SELF)
    assert allowed.status_code == 200, allowed.text


async def test_the_safe_direction_needs_only_the_setup_permission(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _policy(db_async, weak=True)
    user = await _holder(db_async, SETUP)
    headers = await headers_for(db_async, user)

    response = await async_client.put(URL, headers=headers, json=SAFE)

    assert response.status_code == 200, response.text
    assert await _flags(db_async) == (False, True)
    entry = (
        await db_async.execute(
            select(AuditEntry).where(AuditEntry.record_type == "approval.policy")
        )
    ).scalar_one()
    assert entry.changes[0]["new"]["before"]["allow_self_approval"] is True
    assert entry.changes[0]["new"]["after"]["allow_self_approval"] is False


async def test_an_unchanged_weak_policy_can_be_saved_without_the_key(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _policy(db_async, weak=True)
    user = await _holder(db_async, SETUP)
    headers = await headers_for(db_async, user)

    response = await async_client.put(
        URL,
        headers=headers,
        json={"allow_self_approval": True, "require_distinct_approvers": False},
    )

    assert response.status_code == 200, response.text


async def _refusals(db: AsyncSession) -> list[AuditEntry]:
    return list(
        (
            await db.execute(
                select(AuditEntry).where(
                    AuditEntry.record_type == "approval.policy.refused"
                )
            )
        )
        .scalars()
        .all()
    )


async def test_a_key_held_in_another_organisation_does_not_reach_the_policy(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _policy(db_async)
    db_async.add(Organisation(id="policy_org_b", code="pob", name="Org B"))
    await db_async.commit()
    user = await make_user(db_async)
    setup_role, _ = await make_role_with_permission(db_async, SETUP)
    guard_role, _ = await make_role_with_permission(db_async, GUARD)
    await assign_role(
        db_async,
        user=user,
        role=setup_role,
        scope=RoleAssignmentScope.ALL,
        organisation_id="gaa",
    )
    await assign_role(
        db_async,
        user=user,
        role=guard_role,
        scope=RoleAssignmentScope.ALL,
        organisation_id="policy_org_b",
    )
    headers = await headers_for(db_async, user, mfa=True)

    response = await async_client.put(URL, headers=headers, json=WEAK_SELF)

    # The same 404 as an unknown organisation: the key does not reach this one.
    assert response.status_code == 404, response.text
    assert not _step_up_required(response)
    assert await _flags(db_async) == (False, True)
    assert len(await _refusals(db_async)) == 1


async def test_a_step_up_from_another_session_does_not_count(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _policy(db_async)
    user = await _holder(db_async, SETUP, GUARD)
    # Session one stepped up; the request comes from session two, which did not.
    await headers_for(db_async, user, mfa=True)
    other = await headers_for(db_async, user, mfa=True, step_up=False)

    response = await async_client.put(URL, headers=other, json=WEAK_SELF)

    assert _step_up_required(response), response.text
    assert await _flags(db_async) == (False, True)


async def test_refused_attempts_to_weaken_are_audited(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _policy(db_async)
    no_key = await _holder(db_async, SETUP)
    no_step_up = await _holder(db_async, SETUP, GUARD)

    first = await async_client.put(
        URL,
        headers=await headers_for(db_async, no_key, mfa=True),
        json=WEAK_SELF,
    )
    second = await async_client.put(
        URL,
        headers=await headers_for(db_async, no_step_up, mfa=True, step_up=False),
        json=WEAK_DISTINCT,
    )

    assert first.status_code == 403
    assert _step_up_required(second)
    entries = await _refusals(db_async)
    assert {entry.actor_user_id for entry in entries} == {no_key.id, no_step_up.id}
    details = {entry.actor_user_id: entry.changes[0]["new"] for entry in entries}
    assert details[no_key.id]["after"]["allow_self_approval"] is True
    assert details[no_step_up.id]["after"]["require_distinct_approvers"] is False
    assert details[no_step_up.id]["refused_status"] == 403
    assert await _flags(db_async) == (False, True)


async def test_a_permitted_or_safe_save_writes_no_refusal(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _policy(db_async, weak=True)
    user = await _holder(db_async, SETUP)

    response = await async_client.put(
        URL, headers=await headers_for(db_async, user), json=SAFE
    )

    assert response.status_code == 200, response.text
    assert await _refusals(db_async) == []


async def test_no_default_role_holds_the_key() -> None:
    from src.auth.permissions import DEFAULT_ROLES, LATE_BUNDLE_KEYS

    assert all(GUARD not in bundle for _d, bundle in DEFAULT_ROLES.values())
    assert all(key != GUARD for _role, key in LATE_BUNDLE_KEYS)


# --- the workflow configuration route --------------------------------------


async def _template(db: AsyncSession) -> uuid.UUID:
    if await db.get(Department, DEPT) is None:
        await make_department(db, DEPT, organisation_id="gaa")
    role, _ = await make_role_with_permission(db, "roster.view")
    template = WorkflowTemplate(
        department_id=DEPT, workflow_type=WorkflowType.LEAVE_REQUEST, name="Leave"
    )
    db.add(template)
    await db.flush()
    db.add(
        WorkflowStepTemplate(
            workflow_template_id=template.id,
            step_order=1,
            required_role_id=role.id,
            required_scope=RoleAssignmentScope.DEPARTMENT,
        )
    )
    await db.commit()
    return template.id


async def _workflow_body(
    db: AsyncSession, template_id: uuid.UUID, **flags: bool
) -> dict[str, object]:
    step = (
        await db.execute(
            select(WorkflowStepTemplate).where(
                WorkflowStepTemplate.workflow_template_id == template_id
            )
        )
    ).scalar_one()
    return {
        "name": "Leave",
        "steps": [
            {
                "step_order": 1,
                "required_role_id": str(step.required_role_id),
                "label": "Manager review",
                "purpose": "REVIEW",
                "is_required": True,
            }
        ],
        **flags,
    }


async def test_workflow_route_weakening_needs_a_step_up(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    template_id = await _template(db_async)
    superuser = await make_user(db_async, superuser=True)
    body = await _workflow_body(db_async, template_id, allow_self_approval=True)
    url = f"/api/v1/hr/setup/workflows/{template_id}"

    plain = await headers_for(db_async, superuser, mfa=True, step_up=False)
    refused = await async_client.put(url, headers=plain, json=body)
    assert _step_up_required(refused), refused.text
    assert await db_async.get(ApprovalPolicy, KEY) is None

    fresh = await headers_for(db_async, superuser, mfa=True)
    allowed = await async_client.put(url, headers=fresh, json=body)
    assert allowed.status_code == 200, allowed.text
    policy = await db_async.get(ApprovalPolicy, KEY)
    assert policy is not None
    assert policy.allow_self_approval is True
    entry = (
        await db_async.execute(
            select(AuditEntry).where(AuditEntry.record_type == "approval.policy")
        )
    ).scalar_one()
    assert entry.changes[0]["new"]["before"]["allow_self_approval"] is False
    assert entry.changes[0]["new"]["after"]["allow_self_approval"] is True


async def test_workflow_route_distinct_approvers_off_needs_a_step_up(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    template_id = await _template(db_async)
    superuser = await make_user(db_async, superuser=True)
    body = await _workflow_body(db_async, template_id, require_distinct_approvers=False)
    plain = await headers_for(db_async, superuser, mfa=True, step_up=False)

    refused = await async_client.put(
        f"/api/v1/hr/setup/workflows/{template_id}", headers=plain, json=body
    )

    assert _step_up_required(refused), refused.text


async def test_workflow_route_safe_direction_needs_no_step_up(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    template_id = await _template(db_async)
    db_async.add(
        ApprovalPolicy(
            key=KEY, allow_self_approval=True, require_distinct_approvers=False
        )
    )
    await db_async.commit()
    superuser = await make_user(db_async, superuser=True)
    body = await _workflow_body(db_async, template_id)
    headers = await headers_for(db_async, superuser)

    response = await async_client.put(
        f"/api/v1/hr/setup/workflows/{template_id}", headers=headers, json=body
    )

    assert response.status_code == 200, response.text
    assert await _flags(db_async) == (False, True)


async def test_workflow_route_refuses_a_non_superuser(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    template_id = await _template(db_async)
    user = await _holder(db_async, SETUP, GUARD)
    body = await _workflow_body(db_async, template_id, allow_self_approval=True)
    headers = await headers_for(db_async, user, mfa=True)

    response = await async_client.put(
        f"/api/v1/hr/setup/workflows/{template_id}", headers=headers, json=body
    )

    assert response.status_code == 403
    assert await db_async.get(ApprovalPolicy, KEY) is None


@pytest.mark.parametrize("route", ["policies", "workflows"])
async def test_a_portal_session_is_asked_too(
    async_client: AsyncClient, db_async: AsyncSession, route: str
) -> None:
    """Neither route exempts a GMS portal session (#2274)."""
    superuser = await make_user(db_async, superuser=True)
    body: dict[str, object] = dict(WEAK_SELF)
    url = URL
    if route == "policies":
        await _policy(db_async)
    else:
        template_id = await _template(db_async)
        body = await _workflow_body(db_async, template_id, allow_self_approval=True)
        url = f"/api/v1/hr/setup/workflows/{template_id}"

    plain = await headers_for(
        db_async, superuser, mfa=True, step_up=False, app_name="gaa-admin"
    )
    refused = await async_client.put(url, headers=plain, json=body)
    assert _step_up_required(refused), refused.text

    fresh = await headers_for(db_async, superuser, mfa=True, app_name="gaa-admin")
    allowed = await async_client.put(url, headers=fresh, json=body)
    assert allowed.status_code == 200, allowed.text
    assert (await _flags(db_async))[0] is True
