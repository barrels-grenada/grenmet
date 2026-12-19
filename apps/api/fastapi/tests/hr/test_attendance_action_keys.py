"""Clock points and terminal punches have their own keys (#3424).

``roster.manage`` stays required; ``attendance.sites.manage`` and
``attendance.terminals.manage`` are required as well. Default roles holding
``roster.manage`` hold both, and migration ``attendancekeysplits20270103`` copies
existing roles and audits each grant.
"""

import uuid
from types import ModuleType

import pytest
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import Connection, delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.models import (
    Permission,
    Role,
    RoleAssignmentScope,
    RolePermissionLink,
    User,
)
from src.auth.permissions import ATTENDANCE_SPLIT_KEYS, DEFAULT_ROLES, LATE_BUNDLE_KEYS
from src.exceptions import AppException
from src.hr.attendance import clock_service, terminal_service
from tests.audit_triggers import audit_trigger_lifted
from tests.factories import (
    assign_role,
    make_department,
    make_role_with_permission,
    make_user,
)


def _bundle_keys() -> dict[str, set[str]]:
    keys = {name: set(bundle) for name, (_d, bundle) in DEFAULT_ROLES.items()}
    for role_name, key in LATE_BUNDLE_KEYS:
        keys[role_name].add(key)
    return keys


def test_every_default_role_holding_roster_manage_holds_the_attendance_keys() -> None:
    holders = {n: k for n, k in _bundle_keys().items() if "roster.manage" in k}
    assert "hr-admin" in holders
    for name, keys in holders.items():
        assert set(ATTENDANCE_SPLIT_KEYS) <= keys, name


def test_no_default_role_holds_an_attendance_key_without_roster_manage() -> None:
    for name, keys in _bundle_keys().items():
        if keys & set(ATTENDANCE_SPLIT_KEYS):
            assert "roster.manage" in keys, name


async def _manager(db: AsyncSession, department_id: str, *keys: str) -> User:
    manager = await make_user(db)
    role, _ = await make_role_with_permission(db, *keys)
    await assign_role(
        db,
        user=manager,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department_id,
    )
    return manager


async def test_clock_points_need_the_sites_key(db_async: AsyncSession) -> None:
    department = await make_department(db_async, "att_keys_sites")
    editor = await _manager(db_async, department.id, "roster.manage")

    with pytest.raises(AppException) as refused:
        await clock_service.create_site(
            session=db_async,
            current_user=editor,
            department_id=department.id,
            name="Gate",
        )
    assert refused.value.status_code == 403
    with pytest.raises(AppException) as refused:
        await clock_service.list_sites(
            session=db_async, current_user=editor, department_id=department.id
        )
    assert refused.value.status_code == 403

    # The new key alone is not enough: roster.manage is still required.
    only_new = await _manager(db_async, department.id, "attendance.sites.manage")
    with pytest.raises(AppException) as refused:
        await clock_service.list_sites(
            session=db_async, current_user=only_new, department_id=department.id
        )
    assert refused.value.status_code == 403

    both = await _manager(
        db_async, department.id, "roster.manage", "attendance.sites.manage"
    )
    site, _token = await clock_service.create_site(
        session=db_async, current_user=both, department_id=department.id, name="Gate"
    )
    assert [
        row.id
        for row in await clock_service.list_sites(
            session=db_async, current_user=both, department_id=department.id
        )
    ] == [site.id]
    await clock_service.rotate_site(
        session=db_async, current_user=both, site_id=site.id
    )
    deactivated = await clock_service.set_site_active(
        session=db_async, current_user=both, site_id=site.id, active=False
    )
    assert deactivated.is_active is False

    # The terminals key does not stand in for the sites key.
    wrong = await _manager(
        db_async, department.id, "roster.manage", "attendance.terminals.manage"
    )
    with pytest.raises(AppException) as refused:
        await clock_service.rotate_site(
            session=db_async, current_user=wrong, site_id=site.id
        )
    assert refused.value.status_code == 403


async def test_terminal_routes_need_the_terminals_key(db_async: AsyncSession) -> None:
    department = await make_department(db_async, "att_keys_terminals")
    editor = await _manager(db_async, department.id, "roster.manage")

    with pytest.raises(AppException) as refused:
        await terminal_service.list_mappings(
            session=db_async, current_user=editor, department_id=department.id
        )
    assert refused.value.status_code == 403
    with pytest.raises(AppException) as refused:
        await terminal_service.reprocess(
            session=db_async, current_user=editor, department_id=department.id
        )
    assert refused.value.status_code == 403
    with pytest.raises(AppException) as refused:
        await terminal_service.remove_mapping(
            session=db_async, current_user=editor, terminal_user_id=uuid.uuid4()
        )
    assert refused.value.status_code == 403

    wrong = await _manager(
        db_async, department.id, "roster.manage", "attendance.sites.manage"
    )
    with pytest.raises(AppException) as refused:
        await terminal_service.list_mappings(
            session=db_async, current_user=wrong, department_id=department.id
        )
    assert refused.value.status_code == 403

    allowed = await _manager(
        db_async, department.id, "roster.manage", "attendance.terminals.manage"
    )
    assert (
        await terminal_service.list_mappings(
            session=db_async, current_user=allowed, department_id=department.id
        )
        == []
    )
    with pytest.raises(AppException) as missing:
        await terminal_service.remove_mapping(
            session=db_async, current_user=allowed, terminal_user_id=uuid.uuid4()
        )
    assert missing.value.status_code == 404


REVISION = "attendancekeysplits20270103"


@pytest.fixture
def migration() -> ModuleType:
    target = ScriptDirectory.from_config(Config("alembic.ini")).get_revision(REVISION)
    assert target is not None
    assert target.down_revision == "capreadkeys20261217"
    return target.module


def _run(connection: Connection, migration: ModuleType, name: str) -> None:
    context = MigrationContext.configure(connection)
    # The downgrade removes its audit rows; it runs before audit_entry refuses that
    # (auditappendonly20270105 is downgraded first, #2920).
    with Operations.context(context), audit_trigger_lifted(connection):
        getattr(migration, name)()


async def _held(db: AsyncSession, role_id: uuid.UUID) -> set[str]:
    rows = await db.execute(
        select(Permission.key)
        .join(RolePermissionLink, RolePermissionLink.permission_id == Permission.id)
        .where(RolePermissionLink.role_id == role_id)
    )
    return set(rows.scalars())


async def _grant_count(db: AsyncSession) -> int:
    return (
        await db.scalar(
            select(func.count())
            .select_from(AuditEntry)
            .where(
                AuditEntry.action == "MIGRATION_GRANT",
                AuditEntry.record_type == "role_permission",
                AuditEntry.record_id.in_(ATTENDANCE_SPLIT_KEYS),
            )
        )
    ) or 0


async def test_migration_copies_roster_manage_holders_once_and_audits(
    db_async: AsyncSession, migration: ModuleType
) -> None:
    holder, _ = await make_role_with_permission(db_async, "roster.manage")
    other, _ = await make_role_with_permission(db_async, "roster.view")
    holder_id, other_id = holder.id, other.id
    # Start from the state before the migration: no role holds the new keys.
    new_ids = select(Permission.id).where(Permission.key.in_(ATTENDANCE_SPLIT_KEYS))
    await db_async.execute(
        delete(RolePermissionLink).where(RolePermissionLink.permission_id.in_(new_ids))
    )
    await db_async.commit()
    before = await _grant_count(db_async)
    holders = set(
        (
            await db_async.execute(
                select(RolePermissionLink.role_id)
                .join(Permission, Permission.id == RolePermissionLink.permission_id)
                .where(Permission.key == "roster.manage")
            )
        ).scalars()
    )
    assert holder_id in holders

    connection = await db_async.connection()
    await connection.run_sync(_run, migration, "upgrade")
    db_async.expire_all()

    for role_id in holders:
        assert set(ATTENDANCE_SPLIT_KEYS) <= await _held(db_async, role_id)
    assert not set(ATTENDANCE_SPLIT_KEYS) & await _held(db_async, other_id)
    assert await _grant_count(db_async) - before == len(holders) * len(
        ATTENDANCE_SPLIT_KEYS
    )
    audited = (
        (
            await db_async.execute(
                select(AuditEntry).where(
                    AuditEntry.action == "MIGRATION_GRANT",
                    AuditEntry.entity_type == "role",
                    AuditEntry.entity_id == str(holder_id),
                )
            )
        )
        .scalars()
        .all()
    )
    assert {entry.record_id for entry in audited} == set(ATTENDANCE_SPLIT_KEYS)

    # A re-run changes nothing.
    await connection.run_sync(_run, migration, "upgrade")
    db_async.expire_all()
    assert await _grant_count(db_async) - before == len(holders) * len(
        ATTENDANCE_SPLIT_KEYS
    )
    count = await db_async.scalar(
        select(func.count())
        .select_from(Permission)
        .where(Permission.key.in_(ATTENDANCE_SPLIT_KEYS))
    )
    assert count == len(ATTENDANCE_SPLIT_KEYS)

    await connection.run_sync(_run, migration, "downgrade")
    db_async.expire_all()
    assert not set(ATTENDANCE_SPLIT_KEYS) & await _held(db_async, holder_id)
    assert await _grant_count(db_async) == 0
    assert (await db_async.execute(select(Role).where(Role.id == holder_id))).first()
