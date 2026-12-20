"""HR setup routes that were superuser-only now sit behind global keys (#3424, slice 1).

``GET/PUT /hr/setup/workflows`` need ``hr.workflows.read`` / ``hr.workflows.manage`` and are
limited to the caller's organisations; ``PATCH /hr/organisations/{id}`` needs
``hr.organisations.update``, which also opens that organisation's change history.
A superuser keeps every one; no default role holds any of them.
"""

import uuid
from datetime import date

import httpx
import pytest
from cryptography.fernet import Fernet
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.config import auth_settings
from src.auth.models import RoleAssignmentScope, User
from src.hr.models import Organisation
from src.hr.workflow.models import (
    WorkflowStepTemplate,
    WorkflowTemplate,
    WorkflowType,
)
from tests.factories import (
    assign_role,
    make_department,
    make_role_with_permission,
    make_user,
)
from tests.hr.payroll_setup import headers_for

READ = "hr.workflows.read"
MANAGE = "hr.workflows.manage"
UPDATE = "hr.organisations.update"
OWN = "keys_own"
OTHER = "keys_other"


@pytest.fixture(autouse=True)
def totp_keys(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )


async def _organisation(db: AsyncSession, organisation_id: str) -> None:
    if await db.get(Organisation, organisation_id) is None:
        db.add(
            Organisation(
                id=organisation_id,
                code=organisation_id.upper(),
                name=organisation_id,
            )
        )
        await db.commit()


async def _template(db: AsyncSession, organisation_id: str) -> uuid.UUID:
    await _organisation(db, organisation_id)
    department = await make_department(
        db, f"dept_{organisation_id}", organisation_id=organisation_id
    )
    role, _ = await make_role_with_permission(db, "roster.view")
    template = WorkflowTemplate(
        department_id=department.id,
        workflow_type=WorkflowType.LEAVE_REQUEST,
        name=f"Leave {organisation_id}",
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


async def _holder(db: AsyncSession, *keys: str) -> User:
    user = await make_user(db)
    await _organisation(db, OWN)
    if keys:
        role, _ = await make_role_with_permission(db, *keys)
        await assign_role(
            db,
            user=user,
            role=role,
            scope=RoleAssignmentScope.ALL,
            organisation_id=OWN,
        )
    return user


async def _body(db: AsyncSession, template_id: uuid.UUID) -> dict[str, object]:
    step = (
        await db.execute(
            select(WorkflowStepTemplate).where(
                WorkflowStepTemplate.workflow_template_id == template_id
            )
        )
    ).scalar_one()
    return {
        "name": "Renamed leave",
        "allow_self_approval": False,
        "require_distinct_approvers": True,
        "steps": [
            {
                "step_order": 1,
                "required_role_id": str(step.required_role_id),
                "label": "Manager review",
                "purpose": "REVIEW",
                "is_required": True,
            }
        ],
    }


def _first_step(body: dict[str, object]) -> dict[str, object]:
    steps = body["steps"]
    assert isinstance(steps, list)
    return dict(steps[0])


LIST = "/api/v1/hr/setup/workflows"


async def test_superuser_reads_every_organisations_workflows(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    own = await _template(db_async, OWN)
    other = await _template(db_async, OTHER)
    admin = await make_user(db_async, superuser=True)
    response = await async_client.get(
        LIST, headers=await headers_for(db_async, admin, mfa=True)
    )
    assert response.status_code == 200, response.text
    ids = {item["template"]["id"] for item in response.json()}
    assert {str(own), str(other)} <= ids


async def test_holder_reads_only_their_organisations_workflows(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    own = await _template(db_async, OWN)
    other = await _template(db_async, OTHER)
    user = await _holder(db_async, READ)
    response = await async_client.get(
        LIST, headers=await headers_for(db_async, user, mfa=True)
    )
    assert response.status_code == 200, response.text
    ids = {item["template"]["id"] for item in response.json()}
    assert str(own) in ids
    assert str(other) not in ids


async def test_read_needs_the_key_and_a_two_step_session(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    await _template(db_async, OWN)
    plain = await _holder(db_async)
    refused = await async_client.get(
        LIST, headers=await headers_for(db_async, plain, mfa=True)
    )
    assert refused.status_code == 403
    manage_only = await _holder(db_async, MANAGE)
    assert (
        await async_client.get(
            LIST, headers=await headers_for(db_async, manage_only, mfa=True)
        )
    ).status_code == 403
    holder = await _holder(db_async, READ)
    assert (
        await async_client.get(LIST, headers=await headers_for(db_async, holder))
    ).status_code == 403


async def test_superuser_saves_a_workflow(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    template_id = await _template(db_async, OWN)
    admin = await make_user(db_async, superuser=True)
    response = await async_client.put(
        f"{LIST}/{template_id}",
        headers=await headers_for(db_async, admin, mfa=True),
        json=await _body(db_async, template_id),
    )
    assert response.status_code == 200, response.text


async def test_holder_saves_their_own_organisations_workflow(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    template_id = await _template(db_async, OWN)
    user = await _holder(db_async, MANAGE)
    response = await async_client.put(
        f"{LIST}/{template_id}",
        headers=await headers_for(db_async, user, mfa=True),
        json=await _body(db_async, template_id),
    )
    assert response.status_code == 200, response.text
    assert response.json()["template"]["name"] == "Renamed leave"


async def test_holder_cannot_save_another_organisations_workflow(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    other = await _template(db_async, OTHER)
    user = await _holder(db_async, MANAGE)
    response = await async_client.put(
        f"{LIST}/{other}",
        headers=await headers_for(db_async, user, mfa=True),
        json=await _body(db_async, other),
    )
    assert response.status_code == 403, response.text
    template = await db_async.get(WorkflowTemplate, other)
    await db_async.refresh(template)
    assert template is not None
    assert template.name == f"Leave {OTHER}"


async def test_non_holder_and_read_only_holder_cannot_save(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    template_id = await _template(db_async, OWN)
    body = await _body(db_async, template_id)
    for keys in ((), (READ,), ("hr.setup.manage", "workflow.template.manage")):
        user = await _holder(db_async, *keys)
        response = await async_client.put(
            f"{LIST}/{template_id}",
            headers=await headers_for(db_async, user, mfa=True),
            json=body,
        )
        assert response.status_code == 403, (keys, response.text)


async def test_weakening_still_needs_the_guard_key_for_a_workflow_holder(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    template_id = await _template(db_async, OWN)
    user = await _holder(db_async, MANAGE)
    body = {**await _body(db_async, template_id), "allow_self_approval": True}
    response = await async_client.put(
        f"{LIST}/{template_id}",
        headers=await headers_for(db_async, user, mfa=True),
        json=body,
    )
    assert response.status_code == 403, response.text


async def test_no_default_role_holds_the_new_keys() -> None:
    from src.auth.permissions import DEFAULT_ROLES, LATE_BUNDLE_KEYS

    new = {READ, MANAGE, UPDATE}
    assert all(not new & set(bundle) for _d, bundle in DEFAULT_ROLES.values())
    assert all(key not in new for _role, key in LATE_BUNDLE_KEYS)


# --- organisation rename and history ---------------------------------------


async def test_superuser_renames_an_organisation(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    await _organisation(db_async, OWN)
    admin = await make_user(db_async, superuser=True)
    response = await async_client.patch(
        f"/api/v1/hr/organisations/{OWN}",
        headers=await headers_for(db_async, admin, mfa=True),
        json={"name": "Renamed by admin"},
    )
    assert response.status_code == 200, response.text


async def test_holder_renames_and_reads_the_history(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    await _organisation(db_async, OWN)
    user = await _holder(db_async, UPDATE)
    headers = await headers_for(db_async, user, mfa=True)
    response = await async_client.patch(
        f"/api/v1/hr/organisations/{OWN}", headers=headers, json={"name": "Renamed"}
    )
    assert response.status_code == 200, response.text
    assert response.json()["name"] == "Renamed"
    history = await async_client.get(
        f"/api/v1/audit/organisation/{OWN}", headers=headers
    )
    assert history.status_code == 200, history.text


async def test_non_holder_cannot_rename_or_read_the_history(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    await _organisation(db_async, OWN)
    for keys in ((), ("hr.organisations.create", "hr.setup.manage")):
        user = await _holder(db_async, *keys)
        headers = await headers_for(db_async, user, mfa=True)
        renamed = await async_client.patch(
            f"/api/v1/hr/organisations/{OWN}", headers=headers, json={"name": "No"}
        )
        assert renamed.status_code == 403, (keys, renamed.text)
        history = await async_client.get(
            f"/api/v1/audit/organisation/{OWN}", headers=headers
        )
        assert history.status_code == 403, (keys, history.text)


async def test_holder_without_two_step_cannot_rename(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    await _organisation(db_async, OWN)
    user = await _holder(db_async, UPDATE)
    response = await async_client.patch(
        f"/api/v1/hr/organisations/{OWN}",
        headers=await headers_for(db_async, user),
        json={"name": "No"},
    )
    assert response.status_code == 403


# --- strict organisation limit, assignees, MFA on history (review of #4485) ---


async def _also_in_other_organisation(db: AsyncSession, user: User) -> None:
    """Weak ties to OTHER that must not count: a self-scope staff role and a training row."""
    await _organisation(db, OTHER)
    role, _ = await make_role_with_permission(db, "roster.view")
    await assign_role(
        db, user=user, role=role, scope=RoleAssignmentScope.SELF, organisation_id=OTHER
    )
    from src.hr.training.models import TrainingRecord

    department = await make_department(db, f"dept_{OTHER}", organisation_id=OTHER)
    db.add(
        TrainingRecord(
            user_id=user.id,
            organisation_id=OTHER,
            department_id=department.id,
            course_name="Fire safety",
            provider="Provider",
            completed_on=date(2026, 1, 1),
            result="completed",
            created_by=user.id,
        )
    )
    await db.commit()


async def test_weak_ties_to_another_organisation_do_not_widen_workflows(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    own = await _template(db_async, OWN)
    other = await _template(db_async, OTHER)
    user = await _holder(db_async, READ, MANAGE)
    await _also_in_other_organisation(db_async, user)
    headers = await headers_for(db_async, user, mfa=True)
    listed = await async_client.get(LIST, headers=headers)
    ids = {item["template"]["id"] for item in listed.json()}
    assert str(own) in ids
    assert str(other) not in ids
    saved = await async_client.put(
        f"{LIST}/{other}", headers=headers, json=await _body(db_async, other)
    )
    assert saved.status_code == 403, saved.text


async def test_department_scoped_key_holder_gets_no_workflows(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    template_id = await _template(db_async, OWN)
    user = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, READ, MANAGE)
    await assign_role(
        db_async,
        user=user,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=f"dept_{OWN}",
        organisation_id=OWN,
    )
    headers = await headers_for(db_async, user, mfa=True)
    listed = await async_client.get(LIST, headers=headers)
    assert listed.status_code == 403 or listed.json() == []
    saved = await async_client.put(
        f"{LIST}/{template_id}",
        headers=headers,
        json=await _body(db_async, template_id),
    )
    assert saved.status_code == 403


async def test_a_named_approver_must_belong_to_the_organisation(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    template_id = await _template(db_async, OWN)
    user = await _holder(db_async, MANAGE)
    outsider = await make_user(db_async)
    body = await _body(db_async, template_id)
    body["steps"] = [
        {
            **_first_step(body),
            "required_role_id": None,
            "required_user_id": str(outsider.id),
        }
    ]
    response = await async_client.put(
        f"{LIST}/{template_id}",
        headers=await headers_for(db_async, user, mfa=True),
        json=body,
    )
    assert response.status_code == 400, response.text


async def test_a_named_approver_in_the_organisation_is_accepted(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    template_id = await _template(db_async, OWN)
    user = await _holder(db_async, MANAGE)
    insider = await _holder(db_async, "roster.view")
    body = await _body(db_async, template_id)
    body["steps"] = [
        {
            **_first_step(body),
            "required_role_id": None,
            "required_user_id": str(insider.id),
        }
    ]
    response = await async_client.put(
        f"{LIST}/{template_id}",
        headers=await headers_for(db_async, user, mfa=True),
        json=body,
    )
    assert response.status_code == 200, response.text


async def test_rename_and_history_are_limited_to_the_holders_organisations(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    await _organisation(db_async, OTHER)
    user = await _holder(db_async, UPDATE)
    await _also_in_other_organisation(db_async, user)
    headers = await headers_for(db_async, user, mfa=True)
    renamed = await async_client.patch(
        f"/api/v1/hr/organisations/{OTHER}", headers=headers, json={"name": "No"}
    )
    assert renamed.status_code == 403, renamed.text
    history = await async_client.get(
        f"/api/v1/audit/organisation/{OTHER}", headers=headers
    )
    assert history.status_code == 403, history.text


async def test_history_needs_a_two_step_session_for_a_holder(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    await _organisation(db_async, OWN)
    user = await _holder(db_async, UPDATE)
    response = await async_client.get(
        f"/api/v1/audit/organisation/{OWN}", headers=await headers_for(db_async, user)
    )
    assert response.status_code == 403, response.text
