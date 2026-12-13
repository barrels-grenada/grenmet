"""The legacy ``/auth/roles`` writes are audited like the admin routes (#2580).

Until ADR-0070 retires the legacy routes, every role create, update and delete
through them writes the same ``admin_console`` audit entry as
``/auth/admin/roles``, in the same transaction as the change.
"""

import uuid

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.audit.models import AuditEntry
from src.auth.admin_service import AUDIT_ENTITY
from src.auth.models import Permission, Role, UserRoleLink
from src.auth.permissions import seed_permissions_and_roles_async
from tests.factories import make_user
from tests.organisations.support import headers_for

pytestmark = pytest.mark.mfa_step_up_gate

LEGACY = "/api/v1/auth/roles"


class _AuditDown(RuntimeError):
    pass


async def _audit_fails(*_args: object, **_kwargs: object) -> None:
    raise _AuditDown


@pytest.fixture(autouse=True)
async def _seeded(db_async: AsyncSession) -> None:
    await seed_permissions_and_roles_async(db_async)


async def _new_role(
    db_async: AsyncSession, *, permission_keys: tuple[str, ...] = ()
) -> tuple[uuid.UUID, str]:
    name = f"audit-{uuid.uuid4().hex[:8]}"
    role = Role(name=name, description="to be removed")
    if permission_keys:
        role.permissions = list(
            await db_async.scalars(
                select(Permission).where(Permission.key.in_(permission_keys))
            )
        )
    db_async.add(role)
    await db_async.commit()
    return role.id, name


async def _entries(
    db_async: AsyncSession, role_id: uuid.UUID | str
) -> list[AuditEntry]:
    db_async.expire_all()
    return list(
        await db_async.scalars(
            select(AuditEntry)
            .where(
                AuditEntry.entity_type == AUDIT_ENTITY,
                AuditEntry.entity_id == str(role_id),
            )
            .order_by(AuditEntry.created_at)
        )
    )


def _changes(entry: AuditEntry) -> dict[str, tuple[object, object]]:
    return {c["field"]: (c["old"], c["new"]) for c in entry.changes}


async def _role_exists(db_async: AsyncSession, role_id: uuid.UUID) -> bool:
    db_async.expire_all()
    return (
        await db_async.scalar(select(Role.id).where(Role.id == role_id))
    ) is not None


async def test_legacy_delete_writes_one_entry_that_can_rebuild_the_role(
    async_client: httpx.AsyncClient, db_async: AsyncSession, mfa_admin
) -> None:
    admin, headers = await mfa_admin()
    admin_id = admin.id
    keys = tuple(sorted(await db_async.scalars(select(Permission.key).limit(2))))
    assert len(keys) == 2
    role_id, name = await _new_role(db_async, permission_keys=keys)

    deleted = await async_client.delete(f"{LEGACY}/{role_id}", headers=headers)

    assert deleted.status_code == 204, deleted.text
    assert not await _role_exists(db_async, role_id)
    entries = await _entries(db_async, role_id)
    assert [e.action for e in entries] == ["role_delete"]
    entry = entries[0]
    assert entry.actor_user_id == admin_id
    assert (entry.record_type, entry.record_id) == (AUDIT_ENTITY, str(role_id))
    assert _changes(entry) == {
        "acting_as": (None, "superuser"),
        "name": (name, None),
        "description": ("to be removed", None),
        "permission_keys": (list(keys), None),
    }
    assert not any(c["sensitive"] for c in entry.changes)


async def test_refused_legacy_deletes_write_no_entry(
    async_client: httpx.AsyncClient, db_async: AsyncSession, mfa_admin
) -> None:
    _, headers = await mfa_admin()
    outsider = await make_user(db_async)
    holder = await make_user(db_async)
    role_id, _ = await _new_role(db_async)
    held_id, _ = await _new_role(db_async)
    db_async.add(UserRoleLink(user_id=holder.id, role_id=held_id))
    await db_async.commit()
    missing_id = uuid.uuid4()

    forbidden = await async_client.delete(
        f"{LEGACY}/{role_id}", headers=headers_for(outsider)
    )
    missing = await async_client.delete(f"{LEGACY}/{missing_id}", headers=headers)
    in_use = await async_client.delete(f"{LEGACY}/{held_id}", headers=headers)

    assert [forbidden.status_code, missing.status_code, in_use.status_code] == [
        403,
        404,
        400,
    ], [forbidden.text, missing.text, in_use.text]
    assert missing.json()["detail"] == "Role not found"
    assert await _role_exists(db_async, role_id)
    assert await _role_exists(db_async, held_id)
    for refused_id in (role_id, missing_id, held_id):
        assert await _entries(db_async, refused_id) == []
    assert (
        await db_async.scalar(
            select(AuditEntry.id).where(AuditEntry.action == "role_delete")
        )
    ) is None


async def test_legacy_delete_and_its_entry_roll_back_together(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    mfa_admin,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, headers = await mfa_admin()
    keys = tuple(await db_async.scalars(select(Permission.key).limit(1)))
    role_id, _ = await _new_role(db_async, permission_keys=keys)
    monkeypatch.setattr(audit_service, "record_change", _audit_fails)

    with pytest.raises(_AuditDown):
        await async_client.delete(f"{LEGACY}/{role_id}", headers=headers)

    assert await _role_exists(db_async, role_id)
    assert await _entries(db_async, role_id) == []
    kept = await db_async.scalar(
        select(Role).where(Role.id == role_id).execution_options(populate_existing=True)
    )
    assert kept is not None
    await db_async.refresh(kept, attribute_names=["permissions"])
    assert [p.key for p in kept.permissions] == list(keys)


async def test_legacy_create_and_update_are_audited(
    async_client: httpx.AsyncClient, db_async: AsyncSession, mfa_admin
) -> None:
    admin, headers = await mfa_admin()
    admin_id = admin.id
    name = f"audit-{uuid.uuid4().hex[:8]}"

    created = await async_client.post(
        LEGACY, headers=headers, json={"name": name, "description": "first"}
    )
    assert created.status_code == 201, created.text
    assert created.json()["name"] == name
    role_id = created.json()["id"]
    updated = await async_client.patch(
        f"{LEGACY}/{role_id}", headers=headers, json={"description": "second"}
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["description"] == "second"
    assert updated.json()["name"] == name

    entries = await _entries(db_async, role_id)
    assert [e.action for e in entries] == ["role_create", "role_update"]
    assert {e.actor_user_id for e in entries} == {admin_id}
    assert _changes(entries[0]) == {
        "acting_as": (None, "superuser"),
        "name": (None, name),
        "description": (None, "first"),
    }
    assert _changes(entries[1]) == {
        "acting_as": (None, "superuser"),
        "description": ("first", "second"),
    }


async def test_legacy_update_of_a_missing_role_is_404_without_an_entry(
    async_client: httpx.AsyncClient, db_async: AsyncSession, mfa_admin
) -> None:
    _, headers = await mfa_admin()
    missing_id = uuid.uuid4()

    missing = await async_client.patch(
        f"{LEGACY}/{missing_id}", headers=headers, json={"description": "x"}
    )

    assert missing.status_code == 404, missing.text
    assert missing.json()["detail"] == "Role not found"
    assert await _entries(db_async, missing_id) == []


async def test_legacy_create_and_update_roll_back_with_a_failed_entry(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    mfa_admin,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, headers = await mfa_admin()
    role_id, _ = await _new_role(db_async)
    new_name = f"gone-{uuid.uuid4().hex[:8]}"
    monkeypatch.setattr(audit_service, "record_change", _audit_fails)

    with pytest.raises(_AuditDown):
        await async_client.post(LEGACY, headers=headers, json={"name": new_name})
    with pytest.raises(_AuditDown):
        await async_client.patch(
            f"{LEGACY}/{role_id}", headers=headers, json={"description": "changed"}
        )

    db_async.expire_all()
    assert await db_async.scalar(select(Role).where(Role.name == new_name)) is None
    still = await db_async.get(Role, role_id)
    assert still is not None
    assert still.description == "to be removed"
    assert await _entries(db_async, role_id) == []


async def test_a_duplicate_name_on_legacy_create_is_409_without_an_entry(
    async_client: httpx.AsyncClient, db_async: AsyncSession, mfa_admin
) -> None:
    """Pinned (#2699): the unique violation is answered by the shared 409 handler."""
    _, headers = await mfa_admin()
    _, taken = await _new_role(db_async)

    duplicate = await async_client.post(LEGACY, headers=headers, json={"name": taken})

    assert duplicate.status_code == 409, duplicate.text
    db_async.expire_all()
    assert (
        len(list(await db_async.scalars(select(Role).where(Role.name == taken)))) == 1
    )
    assert (
        await db_async.scalar(
            select(AuditEntry.id).where(AuditEntry.action == "role_create")
        )
    ) is None


async def test_a_duplicate_name_on_legacy_update_is_409_without_an_entry(
    async_client: httpx.AsyncClient, db_async: AsyncSession, mfa_admin
) -> None:
    _, headers = await mfa_admin()
    _, taken = await _new_role(db_async)
    role_id, name = await _new_role(db_async)

    duplicate = await async_client.patch(
        f"{LEGACY}/{role_id}", headers=headers, json={"name": taken}
    )

    assert duplicate.status_code == 409, duplicate.text
    assert await _entries(db_async, role_id) == []
    kept = await db_async.get(Role, role_id)
    assert kept is not None
    assert kept.name == name
