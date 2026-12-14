"""Role definition writes behind global keys (#3424 B3).

``POST/PATCH/DELETE /auth/admin/roles`` were superuser-only with a step-up. Each now
needs one elevated global key; a superuser holds every one, so nothing changes for them,
and nobody else holds the keys until a superuser grants them.
"""

import uuid

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import Role
from src.auth.permissions import (
    ALL_PERMISSION_KEYS,
    DEFAULT_ROLES,
    TWO_STEP_PERMISSION_KEYS,
)
from tests.auth.test_sign_in_setup import encryption_keys as encryption_keys
from tests.auth.test_sign_in_setup import mfa_headers
from tests.factories import make_role_with_permission, make_user

BASE = "/api/v1/auth/admin/roles"
MISSING = "00000000-0000-4000-8000-000000000b30"
CREATE = "auth.roles.create"
UPDATE = "auth.roles.update"
DELETE = "auth.roles.delete"
ACTIONS = (
    ("create", "POST", BASE, CREATE, {"name": "key-test-role"}),
    ("update", "PATCH", f"{BASE}/{MISSING}", UPDATE, {"name": "key-test-renamed"}),
    ("delete", "DELETE", f"{BASE}/{MISSING}", DELETE, None),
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


@pytest.mark.parametrize(("name", "method", "path", "key", "body"), ACTIONS)
async def test_superuser_still_reaches_the_action(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
    name: str,
    method: str,
    path: str,
    key: str,
    body: dict | None,
) -> None:
    _ = key
    response = await async_client.request(
        method, path, headers=superuser_token_headers_async, json=body
    )
    assert response.status_code not in (401, 403), name


@pytest.mark.usefixtures("encryption_keys")
@pytest.mark.parametrize(("name", "method", "path", "key", "body"), ACTIONS)
async def test_a_user_without_the_key_is_refused(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    name: str,
    method: str,
    path: str,
    key: str,
    body: dict | None,
) -> None:
    _ = key
    response = await async_client.request(
        method, path, headers=await _headers(db_async), json=body
    )
    assert response.status_code == 403, name


@pytest.mark.usefixtures("encryption_keys")
@pytest.mark.parametrize(("name", "method", "path", "key", "body"), ACTIONS)
async def test_a_holder_of_the_key_reaches_it(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    name: str,
    method: str,
    path: str,
    key: str,
    body: dict | None,
) -> None:
    response = await async_client.request(
        method, path, headers=await _headers(db_async, key), json=body
    )
    assert response.status_code not in (401, 403), name


@pytest.mark.usefixtures("encryption_keys")
@pytest.mark.parametrize(("name", "method", "path", "key", "body"), ACTIONS)
async def test_a_key_for_another_action_is_refused(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    name: str,
    method: str,
    path: str,
    key: str,
    body: dict | None,
) -> None:
    other = next(k for k in (CREATE, UPDATE, DELETE) if k != key)
    response = await async_client.request(
        method, path, headers=await _headers(db_async, other), json=body
    )
    assert response.status_code == 403, name


@pytest.mark.usefixtures("encryption_keys")
@pytest.mark.parametrize(("name", "method", "path", "key", "body"), ACTIONS)
async def test_a_key_holder_without_an_mfa_session_is_refused(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    name: str,
    method: str,
    path: str,
    key: str,
    body: dict | None,
) -> None:
    headers = await _headers(db_async, key, verified=False)
    response = await async_client.request(method, path, headers=headers, json=body)
    assert response.status_code == 403, name


def test_the_keys_are_declared_elevated_and_in_no_default_role() -> None:
    keys = {CREATE, UPDATE, DELETE}
    assert keys <= set(ALL_PERMISSION_KEYS)
    assert keys <= set(TWO_STEP_PERMISSION_KEYS)
    for role, (_, role_keys) in DEFAULT_ROLES.items():
        assert not keys & set(role_keys), role


async def _named_role(db: AsyncSession, name: str) -> uuid.UUID:
    """The seeded role of that name, or a stand-in with it."""
    role = await db.scalar(select(Role).where(Role.name == name))
    if role is None:
        role = Role(name=name)
        db.add(role)
        await db.commit()
    return role.id


async def _plain_role(db: AsyncSession) -> uuid.UUID:
    role = Role(name=f"plain-{uuid.uuid4().hex[:8]}")
    db.add(role)
    await db.commit()
    return role.id


@pytest.mark.usefixtures("encryption_keys")
@pytest.mark.parametrize(
    "name", ["events-member", "staff", "department-manager", "Console-Anything"]
)
async def test_a_key_holder_cannot_create_a_reserved_name(
    async_client: httpx.AsyncClient, db_async: AsyncSession, name: str
) -> None:
    headers = await _headers(db_async, CREATE)
    response = await async_client.post(BASE, headers=headers, json={"name": name})
    assert response.status_code == 403


@pytest.mark.usefixtures("encryption_keys")
async def test_a_key_holder_cannot_rename_to_a_reserved_name(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    role_id = await _plain_role(db_async)
    headers = await _headers(db_async, UPDATE)
    response = await async_client.patch(
        f"{BASE}/{role_id}", headers=headers, json={"name": "events-member"}
    )
    assert response.status_code == 403


@pytest.mark.usefixtures("encryption_keys")
async def test_a_key_holder_cannot_rename_a_seeded_role(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    role_id = await _named_role(db_async, "events-member")
    headers = await _headers(db_async, UPDATE)
    response = await async_client.patch(
        f"{BASE}/{role_id}", headers=headers, json={"name": "renamed-away"}
    )
    assert response.status_code == 403
    role = await db_async.scalar(select(Role).where(Role.id == role_id))
    assert role is not None
    await db_async.refresh(role)
    assert role.name == "events-member"


@pytest.mark.usefixtures("encryption_keys")
async def test_a_key_holder_cannot_delete_a_seeded_role(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    role_id = await _named_role(db_async, "events-member")
    headers = await _headers(db_async, DELETE)
    response = await async_client.delete(f"{BASE}/{role_id}", headers=headers)
    assert response.status_code == 403
    assert await db_async.scalar(select(Role.id).where(Role.id == role_id)) is not None


@pytest.mark.usefixtures("encryption_keys")
async def test_a_key_holder_can_rename_and_delete_an_ordinary_role(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    role_id = await _plain_role(db_async)
    renamed = await async_client.patch(
        f"{BASE}/{role_id}",
        headers=await _headers(db_async, UPDATE),
        json={"name": f"plain-{uuid.uuid4().hex[:8]}"},
    )
    assert renamed.status_code == 200
    deleted = await async_client.delete(
        f"{BASE}/{role_id}", headers=await _headers(db_async, DELETE)
    )
    assert deleted.status_code == 204


async def test_a_superuser_may_still_use_reserved_names(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
) -> None:
    plain = await _plain_role(db_async)
    renamed = await async_client.patch(
        f"{BASE}/{plain}",
        headers=superuser_token_headers_async,
        json={"name": "department-manager"},
    )
    assert renamed.status_code in (200, 409, 400, 422)
    assert renamed.status_code != 403
    created = await async_client.post(
        BASE, headers=superuser_token_headers_async, json={"name": "console-test-x"}
    )
    assert created.status_code == 201
    seeded = await _named_role(db_async, "events-member")
    patched = await async_client.patch(
        f"{BASE}/{seeded}",
        headers=superuser_token_headers_async,
        json={"description": "d"},
    )
    assert patched.status_code == 200


async def _notified_role(db: AsyncSession) -> Role:
    """A role a notification setting lists as a recipient."""
    from src.notifications.models import NotificationSetting

    role = Role(name=f"notified-{uuid.uuid4().hex[:8]}")
    db.add(role)
    db.add(
        NotificationSetting(
            organisation_id="gaa",
            event_key=f"test.event.{uuid.uuid4().hex[:6]}",
            enabled=True,
            email_enabled=False,
            recipient_roles=[role.name],
        )
    )
    await db.commit()
    return role


@pytest.mark.usefixtures("encryption_keys")
async def test_a_key_holder_cannot_rename_or_delete_a_notification_recipient_role(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    role = await _notified_role(db_async)
    renamed = await async_client.patch(
        f"{BASE}/{role.id}",
        headers=await _headers(db_async, UPDATE),
        json={"name": "somewhere-else"},
    )
    deleted = await async_client.delete(
        f"{BASE}/{role.id}", headers=await _headers(db_async, DELETE)
    )
    assert renamed.status_code == 403
    assert deleted.status_code == 403


@pytest.mark.usefixtures("encryption_keys")
async def test_a_key_holder_cannot_take_a_notification_recipient_name(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    role = await _notified_role(db_async)
    plain = await _plain_role(db_async)
    renamed = await async_client.patch(
        f"{BASE}/{plain}",
        headers=await _headers(db_async, UPDATE),
        json={"name": role.name},
    )
    assert renamed.status_code == 403


@pytest.mark.usefixtures("encryption_keys")
async def test_a_superuser_may_still_rename_a_notification_recipient_role(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
) -> None:
    role = await _notified_role(db_async)
    response = await async_client.patch(
        f"{BASE}/{role.id}",
        headers=superuser_token_headers_async,
        json={"name": f"renamed-{uuid.uuid4().hex[:6]}"},
    )
    assert response.status_code == 200


@pytest.mark.usefixtures("encryption_keys")
async def test_a_key_holder_may_still_edit_an_unlisted_role(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    role_id = await _plain_role(db_async)
    response = await async_client.patch(
        f"{BASE}/{role_id}",
        headers=await _headers(db_async, UPDATE),
        json={"description": "edited"},
    )
    assert response.status_code == 200


# Permission creation ------------------------------------------------------------

PERMISSIONS = "/api/v1/auth/permissions"
PERMISSION_BODY = {
    "action": "read",
    "entity": "b3-widget",
    "access": "own",
    "description": "B3 key test",
}


async def test_superuser_still_creates_a_permission(
    async_client: httpx.AsyncClient, superuser_token_headers_async: dict[str, str]
) -> None:
    response = await async_client.post(
        PERMISSIONS, headers=superuser_token_headers_async, json=PERMISSION_BODY
    )
    assert response.status_code == 201


@pytest.mark.usefixtures("encryption_keys")
async def test_a_holder_of_auth_permissions_create_creates_a_permission(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers = await _headers(db_async, "auth.permissions.create")
    response = await async_client.post(
        PERMISSIONS, headers=headers, json=PERMISSION_BODY
    )
    assert response.status_code not in (401, 403)


@pytest.mark.usefixtures("encryption_keys")
async def test_neither_superuser_nor_key_is_refused_a_permission_create(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    for headers in (
        await _headers(db_async),
        await _headers(db_async, UPDATE),
        await _headers(db_async, "auth.permissions.create", verified=False),
    ):
        response = await async_client.post(
            PERMISSIONS, headers=headers, json=PERMISSION_BODY
        )
        assert response.status_code == 403


@pytest.mark.usefixtures("encryption_keys")
async def test_the_key_does_not_open_the_permission_reads(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers = await _headers(db_async, "auth.permissions.create")
    assert (await async_client.get(PERMISSIONS, headers=headers)).status_code == 403


def test_the_permission_create_key_is_elevated_and_in_no_default_role() -> None:
    key = "auth.permissions.create"
    assert key in ALL_PERMISSION_KEYS
    assert key in TWO_STEP_PERMISSION_KEYS
    for role, (_, role_keys) in DEFAULT_ROLES.items():
        assert key not in role_keys, role
