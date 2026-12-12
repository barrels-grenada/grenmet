"""``admin_service.delete_role`` records what it deleted (#2699).

The delete reads the role, checks that nobody holds it, then deletes it and writes
the ``role_delete`` entry from what it read. Without a row lock, an ``update_role``
that commits between the read and the delete leaves an entry naming the old name and
description. The delete now holds the row ``FOR UPDATE`` from the read to the commit.

Two real sessions run side by side. The interleaving is fixed by a hook at the holder
check (after the delete's read) and by ``wait_until_blocked_by``, which returns only
once the update is waiting on the delete's lock, so no test passes by timing alone.
"""

import asyncio
import uuid

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth import admin_service
from src.auth.admin_service import AUDIT_ENTITY
from src.auth.models import Role, User
from src.auth.schemas import RoleUpdate
from src.database import async_session_factory
from src.exceptions import NotFoundError
from tests.auth.test_session_reuse import wait_until_blocked_by
from tests.factories import make_user

TIMEOUT_SECONDS = 15


async def _entries(db: AsyncSession, role_id: uuid.UUID) -> list[AuditEntry]:
    db.expire_all()
    return list(
        await db.scalars(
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


async def test_an_update_racing_a_delete_waits_and_the_entry_names_what_was_deleted(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    admin = await make_user(db_async, superuser=True)
    admin_id = admin.id
    name = f"race-{uuid.uuid4().hex[:8]}"
    role = Role(name=name, description="before")
    db_async.add(role)
    await db_async.commit()
    role_id = role.id

    deleter = async_session_factory()
    updater = async_session_factory()
    update_task: asyncio.Task[None] | None = None
    holder_check = admin_service.ensure_role_deletable

    async def update_from_another_session() -> None:
        actor = await updater.get(User, admin_id)
        assert actor is not None
        await admin_service.update_role(
            updater,
            actor,
            role_id,
            RoleUpdate(name=f"{name}-renamed", description="after"),
        )

    async def update_arrives_after_the_read(
        session: AsyncSession, checked_id: uuid.UUID
    ) -> None:
        """Runs in the deleting session, after its read of the role and before the
        delete: the moment a concurrent update used to slip through."""
        nonlocal update_task
        deleter_pid = await session.scalar(select(func.pg_backend_pid()))
        assert deleter_pid is not None
        update_task = asyncio.create_task(update_from_another_session())
        waiter = asyncio.create_task(wait_until_blocked_by(db_async, deleter_pid))
        done, _ = await asyncio.wait(
            {update_task, waiter},
            timeout=TIMEOUT_SECONDS,
            return_when=asyncio.FIRST_COMPLETED,
        )
        if waiter not in done:
            waiter.cancel()
        assert update_task not in done, "the update must wait for the delete's lock"
        assert waiter in done
        await waiter
        await holder_check(session, checked_id)

    monkeypatch.setattr(
        admin_service, "ensure_role_deletable", update_arrives_after_the_read
    )
    try:
        actor = await deleter.get(User, admin_id)
        assert actor is not None
        await asyncio.wait_for(
            admin_service.delete_role(deleter, actor, role_id), timeout=TIMEOUT_SECONDS
        )
        assert update_task is not None
        # The queued update finds no role once the delete commits.
        with pytest.raises(NotFoundError):
            await asyncio.wait_for(update_task, timeout=TIMEOUT_SECONDS)
    finally:
        if update_task is not None and not update_task.done():
            update_task.cancel()
        await deleter.close()
        await updater.close()

    entries = await _entries(db_async, role_id)
    assert [e.action for e in entries] == ["role_delete"]
    assert _changes(entries[0]) == {
        "acting_as": (None, "superuser"),
        "name": (name, None),
        "description": ("before", None),
        "permission_keys": ([], None),
    }
    assert await db_async.scalar(select(Role.id).where(Role.id == role_id)) is None


async def test_delete_records_the_stored_values_not_a_copy_read_earlier(
    db_async: AsyncSession,
) -> None:
    """A role already loaded in the deleting session (an earlier read in the same
    request) is read again under the lock, so a change committed since is recorded."""
    admin = await make_user(db_async, superuser=True)
    admin_id = admin.id
    name = f"stale-{uuid.uuid4().hex[:8]}"
    role = Role(name=name, description="before")
    db_async.add(role)
    await db_async.commit()
    role_id = role.id

    async with async_session_factory() as deleter, async_session_factory() as updater:
        actor = await deleter.get(User, admin_id)
        assert actor is not None
        early = await deleter.get(Role, role_id)
        assert early is not None
        assert early.name == name
        other = await updater.get(User, admin_id)
        assert other is not None
        await admin_service.update_role(
            updater, other, role_id, RoleUpdate(name=f"{name}-renamed")
        )

        await admin_service.delete_role(deleter, actor, role_id)

    entries = await _entries(db_async, role_id)
    assert [e.action for e in entries] == ["role_update", "role_delete"]
    assert _changes(entries[1])["name"] == (f"{name}-renamed", None)
