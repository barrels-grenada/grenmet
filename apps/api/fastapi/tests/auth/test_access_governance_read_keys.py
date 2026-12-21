"""Access governance reads behind global keys (#3424 slice 3).

Access reviews, role definitions, role holders, role assignments and the permission
catalogue were superuser-only. Each read now needs one elevated global key, and the
admin organisation picker needs ``organisations.platform.read``. A superuser holds every
key, so nothing changes for them; the new keys are in no default role.
"""

import uuid

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.models import RoleAssignmentScope
from src.auth.permissions import (
    ALL_PERMISSION_KEYS,
    DEFAULT_ROLES,
    TWO_STEP_PERMISSION_KEYS,
)
from tests.auth.test_sign_in_setup import encryption_keys as encryption_keys
from tests.auth.test_sign_in_setup import mfa_headers
from tests.factories import (
    assign_role,
    make_department,
    make_role_with_permission,
    make_user,
)

API = "/api/v1"
REVIEWS = "auth.access_reviews.read"
DEFINITIONS = "auth.role_definitions.read"
HOLDERS = "auth.role_holders.read"
ASSIGNMENTS = "auth.role_assignments.read"
CATALOGUE = "auth.permissions.read"
PICKER = "organisations.platform.read"
NEW_KEYS = frozenset({REVIEWS, DEFINITIONS, HOLDERS, ASSIGNMENTS, CATALOGUE})
# The write and organisation keys nearest to each read: none of them opens it.
NEIGHBOURS = (
    "auth.access_reviews.decide",
    "auth.roles.read",
    "auth.roles.update",
    "auth.permissions.create",
    "organisations.platform.manage",
    "user.roles.assign",
)
READS = (
    pytest.param("/auth/access-reviews", REVIEWS, id="access-reviews"),
    pytest.param("/auth/admin/roles", DEFINITIONS, id="role-definitions"),
    pytest.param("/auth/admin/roles/{role}", DEFINITIONS, id="role-definition"),
    pytest.param("/auth/admin/roles/{role}/holders", HOLDERS, id="role-holders"),
    pytest.param(
        "/auth/admin/role-assignments?user_id={person}",
        ASSIGNMENTS,
        id="role-assignments",
    ),
    pytest.param("/auth/permissions", CATALOGUE, id="permission-catalogue"),
    pytest.param("/auth/permissions/{permission}", CATALOGUE, id="permission"),
    pytest.param("/auth/admin/organisations", PICKER, id="organisation-picker"),
)


async def _url(db: AsyncSession, path: str) -> str:
    """The path with an existing role, permission and person filled in."""
    role, permissions = await make_role_with_permission(db, "roster.view")
    person = await make_user(db)
    return API + path.format(
        role=role.id, permission=permissions[0].id, person=person.id
    )


async def _headers(
    db: AsyncSession, *keys: str, verified: bool = True
) -> dict[str, str]:
    user = await make_user(db)
    if keys:
        role, _ = await make_role_with_permission(db, *keys)
        user.roles = [role]
        await db.commit()
    return await mfa_headers(db, user, verified=verified)


@pytest.mark.parametrize(("path", "key"), READS)
async def test_a_superuser_still_reads_it(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
    path: str,
    key: str,
) -> None:
    _ = key
    response = await async_client.get(
        await _url(db_async, path), headers=superuser_token_headers_async
    )
    assert response.status_code == 200, response.text


@pytest.mark.usefixtures("encryption_keys")
@pytest.mark.parametrize(("path", "key"), READS)
async def test_a_user_without_the_key_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession, path: str, key: str
) -> None:
    _ = key
    response = await async_client.get(
        await _url(db_async, path), headers=await _headers(db_async)
    )
    assert response.status_code == 403


@pytest.mark.usefixtures("encryption_keys")
@pytest.mark.parametrize(("path", "key"), READS)
async def test_a_user_with_only_that_key_reads_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession, path: str, key: str
) -> None:
    response = await async_client.get(
        await _url(db_async, path), headers=await _headers(db_async, key)
    )
    assert response.status_code == 200, response.text


@pytest.mark.usefixtures("encryption_keys")
@pytest.mark.parametrize(("path", "key"), READS)
async def test_every_neighbouring_key_together_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession, path: str, key: str
) -> None:
    others = sorted((NEW_KEYS | {PICKER, *NEIGHBOURS}) - {key})
    response = await async_client.get(
        await _url(db_async, path), headers=await _headers(db_async, *others)
    )
    assert response.status_code == 403


@pytest.mark.usefixtures("encryption_keys")
@pytest.mark.parametrize(("path", "key"), READS)
async def test_a_key_holder_without_an_mfa_session_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession, path: str, key: str
) -> None:
    response = await async_client.get(
        await _url(db_async, path),
        headers=await _headers(db_async, key, verified=False),
    )
    assert response.status_code == 403


@pytest.mark.usefixtures("encryption_keys")
@pytest.mark.parametrize(("path", "key"), READS)
async def test_a_department_scoped_grant_of_the_key_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession, path: str, key: str
) -> None:
    department = await make_department(db_async, f"dept_{uuid.uuid4().hex[:8]}")
    user = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, key)
    await assign_role(
        db_async,
        user=user,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department.id,
    )
    response = await async_client.get(
        await _url(db_async, path), headers=await mfa_headers(db_async, user)
    )
    assert response.status_code == 403


@pytest.mark.usefixtures("encryption_keys")
@pytest.mark.parametrize(
    ("path", "key"),
    [
        ("/auth/access-reviews", REVIEWS),
        ("/auth/admin/roles/{role}/holders", HOLDERS),
        ("/auth/admin/role-assignments?user_id={person}", ASSIGNMENTS),
    ],
)
async def test_a_read_that_shows_who_has_access_is_audited_without_people(
    async_client: httpx.AsyncClient, db_async: AsyncSession, path: str, key: str
) -> None:
    """ADR-0070: a Barrels person reading client staff leaves a ``people_read`` row."""
    reader = await make_user(db_async)
    role, _ = await make_role_with_permission(db_async, key)
    reader.roles = [role]
    await db_async.commit()
    response = await async_client.get(
        await _url(db_async, path), headers=await mfa_headers(db_async, reader)
    )
    assert response.status_code == 200, response.text
    entries = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.actor_user_id == reader.id,
                AuditEntry.action == "people_read",
            )
        )
    ).all()
    assert len(entries) == 1
    recorded = {change["field"]: change["new"] for change in entries[0].changes}
    assert recorded["acting_as"] == role.name
    assert isinstance(recorded["returned"], int)
    assert set(recorded) <= {
        "acting_as",
        "returned",
        "role_holders",
        "role_assignments",
    }


def test_the_new_keys_are_elevated_and_in_no_default_role() -> None:
    assert set(ALL_PERMISSION_KEYS) >= NEW_KEYS
    assert set(TWO_STEP_PERMISSION_KEYS) >= NEW_KEYS
    for role, (_, role_keys) in DEFAULT_ROLES.items():
        assert not NEW_KEYS & set(role_keys), role
