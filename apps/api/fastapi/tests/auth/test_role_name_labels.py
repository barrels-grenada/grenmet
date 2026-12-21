"""Role names the audit log uses as its own labels are refused (#3424).

``acting_role`` writes the actor's role names in ``acting_as``, separated by commas, or
the label ``superuser`` or ``none``. A role may not be called by a label, whoever names it.
"""

import uuid

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import admin_service
from src.auth.apps import all_apps
from src.auth.constants import ERROR_ROLE_NAME_RESERVED
from src.auth.delegation import DEPARTMENT_AUTHORITY_ROLES
from src.auth.models import Role, User
from src.auth.permissions import DEFAULT_ROLES
from tests.auth.test_sign_in_setup import encryption_keys as encryption_keys
from tests.auth.test_sign_in_setup import mfa_headers
from tests.factories import make_role_with_permission, make_user

ROUTES = ("/api/v1/auth/admin/roles", "/api/v1/auth/roles")
RESERVED = (
    "superuser",
    "SuperUser",
    "  superuser  ",
    "super user",
    "super-user",
    "superuser\u200b",
    "superuser\ufe0f",
    "superuser\x07",
    "\u3164superuser",
    "\uff53uperuser",
    "none",
    "None ",
    "duty-officer,superuser",
    "superuser\uff0cduty-officer",
)
ALLOWED = ("superuser-support", "supervisor", "nonessential", "duty, officer")


async def _named(db: AsyncSession, name: str) -> uuid.UUID:
    role = Role(name=name)
    db.add(role)
    await db.commit()
    return role.id


async def _stored_name(db: AsyncSession, role_id: uuid.UUID) -> str | None:
    return await db.scalar(select(Role.name).where(Role.id == role_id))


@pytest.mark.parametrize("route", ROUTES)
@pytest.mark.parametrize("name", RESERVED)
async def test_nobody_creates_a_role_named_like_an_audit_label(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
    route: str,
    name: str,
) -> None:
    response = await async_client.post(
        route, headers=superuser_token_headers_async, json={"name": name}
    )
    assert response.status_code == 400, response.text
    assert response.json() == {"detail": ERROR_ROLE_NAME_RESERVED}
    assert await db_async.scalar(select(Role.id).where(Role.name == name)) is None


@pytest.mark.parametrize("route", ROUTES)
@pytest.mark.parametrize("name", RESERVED)
async def test_nobody_renames_a_role_to_an_audit_label(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
    route: str,
    name: str,
) -> None:
    before = f"plain-{uuid.uuid4().hex[:8]}"
    role_id = await _named(db_async, before)
    response = await async_client.patch(
        f"{route}/{role_id}", headers=superuser_token_headers_async, json={"name": name}
    )
    assert response.status_code == 400, response.text
    assert await _stored_name(db_async, role_id) == before


@pytest.mark.usefixtures("encryption_keys")
async def test_a_key_holder_is_refused_too(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    holder = await make_user(db_async)
    role, _ = await make_role_with_permission(
        db_async, "auth.roles.create", "auth.roles.update"
    )
    holder.roles = [role]
    await db_async.commit()
    headers = await mfa_headers(db_async, holder)
    own_name = role.name
    created = await async_client.post(
        ROUTES[0], headers=headers, json={"name": "Superuser"}
    )
    renamed = await async_client.patch(
        f"{ROUTES[0]}/{role.id}", headers=headers, json={"name": "Superuser"}
    )
    assert (created.status_code, renamed.status_code) == (400, 400)
    assert await _stored_name(db_async, role.id) == own_name


@pytest.mark.parametrize("name", ALLOWED)
async def test_a_name_that_only_contains_a_label_is_allowed(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
    name: str,
) -> None:
    response = await async_client.post(
        ROUTES[0], headers=superuser_token_headers_async, json={"name": name}
    )
    assert response.status_code == 201, response.text


@pytest.mark.parametrize("stored", ["none", "none "])
async def test_an_existing_role_with_a_label_name_can_be_edited_and_renamed_away(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
    stored: str,
) -> None:
    """The admin form always sends the name, trimmed, so an unchanged one must not be
    refused."""
    role_id = await _named(db_async, stored)
    described = await async_client.patch(
        f"{ROUTES[0]}/{role_id}",
        headers=superuser_token_headers_async,
        json={"name": "none", "description": "kept"},
    )
    assert described.status_code == 200, described.text
    assert await _stored_name(db_async, role_id) == "none"
    renamed = await async_client.patch(
        f"{ROUTES[0]}/{role_id}",
        headers=superuser_token_headers_async,
        json={"name": f"plain-{uuid.uuid4().hex[:8]}"},
    )
    assert renamed.status_code == 200, renamed.text


def test_no_role_the_code_creates_has_a_label_name() -> None:
    names = {*DEFAULT_ROLES, *DEPARTMENT_AUTHORITY_ROLES}
    names |= {app.default_role for app in all_apps() if app.default_role}
    for name in names:
        admin_service._require_not_an_audit_label(name)


def test_the_labels_the_audit_log_writes_are_the_reserved_ones() -> None:
    superuser = User(email="a@example.com", username="a", is_superuser=True)
    nobody = User(email="b@example.com", username="b", is_superuser=False, roles=[])
    written = {admin_service.acting_role(superuser), admin_service.acting_role(nobody)}
    assert written == admin_service.AUDIT_LABELS


def test_a_long_list_of_roles_is_visibly_cut() -> None:
    """A cut must not leave a shorter name that reads as a whole one."""
    actor = User(email="c@example.com", username="c", is_superuser=False)
    actor.roles = [Role(name="a" * 90), Role(name="superuser-support")]
    label = admin_service.acting_role(actor)
    assert len(label) == 100
    assert label.endswith("…")
