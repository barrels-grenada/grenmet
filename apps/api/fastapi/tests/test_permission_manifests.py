"""Permission keys come from the module manifests (#2883, ADR-0078 decision 2).

Each module declares the keys it owns in ``src/<module>/register.py``;
``src/auth/permissions.py`` only collects them. These tests check that one
module declares each key, that every key the code checks is declared, and that
a module left out of ``DOMAINS`` takes its keys with it without breaking
seeding or start-up, while its organisation keys stay denied by every global
check (fail closed). ``tests/auth/test_permission_catalogue_snapshot.py``
proves the move changed no key and no role.
"""

from __future__ import annotations

import ast
import json
import os
import subprocess
import sys
from collections import defaultdict
from collections.abc import Iterable
from pathlib import Path
from typing import Any

import pytest
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session, selectinload

from src.auth.models import Permission, Role
from src.auth.permissions import (
    ALL_PERMISSION_KEYS,
    DECLARED_PERMISSIONS,
    DEFAULT_ROLES,
    LATE_BUNDLE_KEYS,
    ORGANISATION_BOUND_KEYS,
    PERMISSIONS,
    seed_permissions_and_roles,
    seed_permissions_and_roles_async,
)
from src.database import engine
from src.domain_manifest import Domain, PermissionDef
from src.domains import DOMAINS, declared_domains, permission_catalogue
from src.organisations import role_bundles
from src.organisations.role_bundles import ROLE_BUNDLES
from src.setup_steps import SetupStep
from tests import permission_manifest_boot as boot_script

API_ROOT = Path(__file__).resolve().parents[1]
SRC = API_ROOT / "src"

# Calls whose positional arguments are permission keys.
_KEY_CALLS = frozenset(
    {
        "require_org_permission",
        "require_org_any_permission",
        "require_org_permission_or_staff",
        "require_global_permission",
        "require_global_permission_step_up",
    }
)
# Keyword arguments that hold a permission key or a tuple of them.
_KEY_KEYWORDS = frozenset({"permission_key", "permission_keys"})

# A product no other module depends on (#2873 audit).
SWITCHED_OFF = "janitorial"
# Organisation-bound and permissions-only, so it can leave DOMAINS today.
ORG_BOUND_OFF = "bookings"
ORG_BOUND_KEY = "bookings.agenda.read"


def _without(name: str) -> tuple[Domain, ...]:
    assert any(domain.name == name for domain in DOMAINS), name
    return tuple(domain for domain in DOMAINS if domain.name != name)


def _switched_off() -> Domain:
    return next(domain for domain in DOMAINS if domain.name == SWITCHED_OFF)


def _call_name(call: ast.Call) -> str:
    if isinstance(call.func, ast.Name):
        return call.func.id
    if isinstance(call.func, ast.Attribute):
        return call.func.attr
    return ""


def _strings(node: ast.AST) -> Iterable[str]:
    """A literal key, or the literal keys of a tuple, list or set."""
    items = node.elts if isinstance(node, ast.Tuple | ast.List | ast.Set) else [node]
    for item in items:
        if isinstance(item, ast.Constant) and isinstance(item.value, str):
            yield item.value


def _keys_checked_in_code(
    switched_off: Iterable[str] = (),
) -> dict[str, set[str]]:
    """Literal keys the code checks, with the files that check them.

    Files of the ``switched_off`` modules are skipped: their code is not running.
    """
    skipped = set(switched_off)
    used: dict[str, set[str]] = defaultdict(set)
    for path in SRC.rglob("*.py"):
        rel = path.relative_to(SRC).as_posix()
        if path.parent != SRC and path.relative_to(SRC).parts[0] in skipped:
            continue
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if not isinstance(node, ast.Call):
                continue
            values: list[ast.AST] = [
                kw.value for kw in node.keywords if kw.arg in _KEY_KEYWORDS
            ]
            if _call_name(node) in _KEY_CALLS:
                values.extend(node.args)
            for value in values:
                for key in _strings(value):
                    used[key].add(rel)
    return used


def _keys_used() -> dict[str, set[str]]:
    """Every key the code checks or a role bundle grants."""
    used = _keys_checked_in_code()
    for role_name, (_description, keys) in DEFAULT_ROLES.items():
        for key in keys:
            used[key].add(f"DEFAULT_ROLES[{role_name!r}]")
    for role_name, key in LATE_BUNDLE_KEYS:
        used[key].add(f"LATE_BUNDLE_KEYS[{role_name!r}]")
    for role_key, bundle in ROLE_BUNDLES.items():
        for key in bundle:
            used[key].add(f"ROLE_BUNDLES[{role_key!r}]")
    return used


def _undeclared(catalogue: Iterable[PermissionDef]) -> dict[str, list[str]]:
    declared = {p.key for p in catalogue}
    return {
        key: sorted(where)
        for key, where in sorted(_keys_used().items())
        if key not in declared
    }


def test_the_catalogue_is_the_manifests_keys() -> None:
    assert permission_catalogue(DOMAINS) == PERMISSIONS
    assert len(ALL_PERMISSION_KEYS) == len(PERMISSIONS)


def test_every_key_is_declared_by_exactly_one_manifest() -> None:
    owners: dict[str, list[str]] = defaultdict(list)
    for domain in DOMAINS:
        for permission in domain.permissions:
            owners[permission.key].append(domain.name)
    assert {key: names for key, names in owners.items() if len(names) > 1} == {}
    assert set(owners) == ALL_PERMISSION_KEYS


def test_keys_are_declared_only_in_manifests() -> None:
    """No hand-kept list again: ``PermissionDef(...)`` lives in register.py only."""
    outside = sorted(
        path.relative_to(SRC).as_posix()
        for path in SRC.rglob("*.py")
        if path.name != "register.py"
        and any(
            isinstance(node, ast.Call) and _call_name(node) == "PermissionDef"
            for node in ast.walk(ast.parse(path.read_text(encoding="utf-8")))
        )
    )
    assert outside == []


def test_a_key_declared_by_two_modules_fails() -> None:
    first = Domain("first", permissions=(PermissionDef("x.read", "Read x"),))
    second = Domain("second", permissions=(PermissionDef("x.read", "Read x too"),))
    with pytest.raises(ValueError, match="declared by 'first' and 'second'"):
        permission_catalogue((first, second))


def test_a_key_declared_twice_in_one_manifest_fails() -> None:
    twice = Domain(
        "first",
        permissions=(PermissionDef("x.read", "Read x"), PermissionDef("x.read", "x")),
    )
    with pytest.raises(ValueError, match="declared by 'first' and 'first'"):
        permission_catalogue((twice,))


def test_every_used_key_is_declared() -> None:
    assert _undeclared(PERMISSIONS) == {}, (
        "declare these keys in their module's manifest (src/<module>/register.py)"
    )


def test_a_used_key_left_undeclared_fails() -> None:
    """The scan above bites: a module's checked keys vanish with its manifest."""
    missing = _undeclared(permission_catalogue(_without(SWITCHED_OFF)))
    assert "janitorial.view" in missing
    assert any(where.startswith("janitorial/") for where in missing["janitorial.view"])


def test_switching_a_module_off_drops_only_its_keys() -> None:
    own = {p.key for p in _switched_off().permissions}
    assert own
    remaining = {p.key for p in permission_catalogue(_without(SWITCHED_OFF))}
    assert remaining == ALL_PERMISSION_KEYS - own


async def _role_keys(session: AsyncSession) -> dict[str, set[str]]:
    roles = (
        (
            await session.execute(
                select(Role)
                .where(Role.name.in_(DEFAULT_ROLES))
                .options(selectinload(Role.permissions))
            )
        )
        .scalars()
        .all()
    )
    return {role.name: {p.key for p in role.permissions} for role in roles}


def _expected_roles(known: set[str]) -> dict[str, set[str]]:
    expected: dict[str, set[str]] = {}
    for name, (_description, keys) in DEFAULT_ROLES.items():
        granted = set(keys) & known
        if keys and not granted:
            continue
        expected[name] = granted
    for name, key in LATE_BUNDLE_KEYS:
        if name in expected and key in known:
            expected[name].add(key)
    return expected


async def test_seeding_with_a_module_switched_off_and_back_on(
    db_async: AsyncSession,
) -> None:
    catalogue = permission_catalogue(_without(SWITCHED_OFF))
    known = {p.key for p in catalogue}
    await seed_permissions_and_roles_async(db_async, catalogue=catalogue)

    seeded = set((await db_async.execute(select(Permission.key))).scalars())
    assert seeded == known
    roles = await _role_keys(db_async)
    assert roles == _expected_roles(known)
    # A role made only of the module's keys waits for it instead of being empty.
    assert "janitorial-cleaner" not in roles

    # Back on: the waiting roles arrive with their keys.
    await seed_permissions_and_roles_async(db_async)
    seeded = set((await db_async.execute(select(Permission.key))).scalars())
    assert seeded == ALL_PERMISSION_KEYS
    roles = await _role_keys(db_async)
    assert roles["janitorial-cleaner"] == {"janitorial.work"}
    assert set(roles) == set(DEFAULT_ROLES)


def test_every_manifest_on_disk_is_declared() -> None:
    on_disk = sorted(path.parent.name for path in SRC.glob("*/register.py"))
    assert [domain.name for domain in declared_domains()] == on_disk
    # Every manifest is registered today; switching one off is deliberate.
    assert sorted(domain.name for domain in DOMAINS) == on_disk
    assert permission_catalogue(declared_domains()) == DECLARED_PERMISSIONS


def test_bindings_come_from_every_declared_manifest() -> None:
    """A key keeps its binding whether or not its module is switched on."""
    assert {
        p.key for p in DECLARED_PERMISSIONS if p.binding == "organisation"
    } == ORGANISATION_BOUND_KEYS
    off = next(d for d in DOMAINS if d.name == ORG_BOUND_OFF)
    own_org = {p.key for p in off.permissions if p.binding == "organisation"}
    assert ORG_BOUND_KEY in own_org
    active_org = {
        p.key
        for p in permission_catalogue(_without(ORG_BOUND_OFF))
        if p.binding == "organisation"
    }
    assert not own_org & active_org
    assert own_org <= ORGANISATION_BOUND_KEYS


@pytest.mark.parametrize("switched_off", [(), (SWITCHED_OFF,), (ORG_BOUND_OFF,)])
def test_active_code_checks_only_active_keys(switched_off: tuple[str, ...]) -> None:
    """Code that runs checks only keys a registered module declares."""
    active = {
        p.key
        for p in permission_catalogue(d for d in DOMAINS if d.name not in switched_off)
    }
    missing = {
        key: sorted(where)
        for key, where in _keys_checked_in_code(switched_off).items()
        if key not in active
    }
    assert missing == {}


async def test_a_partly_seeded_role_is_topped_up_when_its_module_returns(
    db_async: AsyncSession,
) -> None:
    role_name, missing = "console-developer", "feature_flags.manage"
    bundle = set(DEFAULT_ROLES[role_name][1])
    assert missing in bundle
    marker = f"role-pending:{role_name}:{missing}"

    await seed_permissions_and_roles_async(
        db_async, catalogue=permission_catalogue(_without("feature_flags"))
    )
    assert (await _role_keys(db_async))[role_name] == bundle - {
        k for k in bundle if k.startswith("feature_flags.")
    }
    assert await db_async.get(SetupStep, marker) is not None

    await seed_permissions_and_roles_async(db_async)
    assert (await _role_keys(db_async))[role_name] == bundle
    assert await db_async.get(SetupStep, marker) is None

    # Topped up once: an owner's later removal sticks.
    role = (
        (
            await db_async.execute(
                select(Role)
                .where(Role.name == role_name)
                .options(selectinload(Role.permissions))
            )
        )
        .scalars()
        .one()
    )
    role.permissions = [p for p in role.permissions if p.key != missing]
    await db_async.commit()
    await seed_permissions_and_roles_async(db_async)
    assert (await _role_keys(db_async))[role_name] == bundle - {missing}


def _role_keys_sync(session: Session) -> dict[str, set[str]]:
    roles = session.scalars(
        select(Role)
        .where(Role.name.in_(DEFAULT_ROLES))
        .options(selectinload(Role.permissions))
    ).all()
    return {role.name: {p.key for p in role.permissions} for role in roles}


async def test_the_sync_seeder_tops_up_a_partly_seeded_role_when_its_module_returns(
    db_async: AsyncSession,
) -> None:
    """Twin of the test above for ``seed_permissions_and_roles`` (sync)."""
    role_name, missing = "console-developer", "feature_flags.manage"
    bundle = set(DEFAULT_ROLES[role_name][1])
    assert missing in bundle
    marker = f"role-pending:{role_name}:{missing}"
    # db_async cleared and seeded the database; release it for the sync session.
    await db_async.commit()

    def run() -> None:
        with Session(engine) as session:
            seed_permissions_and_roles(
                session, catalogue=permission_catalogue(_without("feature_flags"))
            )
            assert _role_keys_sync(session)[role_name] == bundle - {
                k for k in bundle if k.startswith("feature_flags.")
            }
            assert session.get(SetupStep, marker) is not None

            seed_permissions_and_roles(session)
            assert _role_keys_sync(session)[role_name] == bundle
            assert session.get(SetupStep, marker) is None

            # Topped up once: an owner's later removal sticks.
            role = session.scalars(
                select(Role)
                .where(Role.name == role_name)
                .options(selectinload(Role.permissions))
            ).one()
            role.permissions = [p for p in role.permissions if p.key != missing]
            session.commit()
            seed_permissions_and_roles(session)
            assert _role_keys_sync(session)[role_name] == bundle - {missing}

    await run_in_threadpool(run)


def _boot_with_modules_off(tmp_path: Path) -> dict[str, Any]:
    """Boot the whole app in one fresh interpreter with ``boot_script.SWITCHED_OFF``
    removed from ``DOMAINS`` (``tests/permission_manifest_boot.py``) and return its
    report. One start-up costs several seconds, so every boot check shares it."""
    result = subprocess.run(
        [sys.executable, "-m", "tests.permission_manifest_boot"],
        cwd=tmp_path,
        env={**os.environ, "PYTHONPATH": str(API_ROOT)},
        capture_output=True,
        text=True,
        timeout=180,
        check=False,
    )
    assert result.returncode == 0, result.stderr[-4000:]
    report: dict[str, Any] = json.loads(result.stdout.strip().splitlines()[-1])
    return report


def test_the_app_boots_and_fails_closed_with_modules_switched_off(
    tmp_path: Path,
) -> None:
    """Janitorial (a product) and bookings (organisation-bound) off, in one boot.

    The app starts without their keys; every mounted route checks only keys that
    boot keeps active; and bookings' organisation keys stay denied by the global
    checks, hidden from the staff role editor and blocked by the role guard.
    """
    assert boot_script.SWITCHED_OFF == (SWITCHED_OFF, ORG_BOUND_OFF)
    assert boot_script.ORG_KEY == ORG_BOUND_KEY == "bookings.agenda.read"
    boot = _boot_with_modules_off(tmp_path)
    off = {
        p.key
        for d in DOMAINS
        if d.name in boot_script.SWITCHED_OFF
        for p in d.permissions
    }
    assert ORG_BOUND_KEY in off
    assert "janitorial.view" in off

    # It starts, with exactly the switched-off modules' keys gone.
    active = set(boot["active"])
    assert active == ALL_PERMISSION_KEYS - off
    assert set(boot["declared"]) == {p.key for p in DECLARED_PERMISSIONS}
    assert boot["paths"] > 0

    # Every mounted route outside the switched-off modules checks keys this boot
    # keeps active. Their own routes are skipped like their files are in
    # test_active_code_checks_only_active_keys: this boot narrows DOMAINS after
    # ordered_mounts() bound the full list, so their routers stay mounted
    # (switching a module off for real also takes its keys out of MOUNT_ORDER).
    route_keys: dict[str, tuple[str, list[str]]] = boot["route_keys"]
    running = {
        route: set(keys)
        for route, (module, keys) in route_keys.items()
        if module not in boot_script.SWITCHED_OFF
    }
    checked = set().union(*running.values())
    assert "opslog.entries.read" in checked, "the dependency walk found nothing"
    assert {
        route: sorted(keys - active) for route, keys in running.items() if keys - active
    } == {}, "these routes check keys of a switched-off module"

    # Fail closed. The control key (an active staff key) is granted by the same
    # user, role and stubbed role resolver, so each False comes from the binding.
    control = boot_script.CONTROL_KEY
    assert control in active
    assert control not in ORGANISATION_BOUND_KEYS
    for check in ("superuser", "staff", "staff_role"):
        assert boot[check] == {ORG_BOUND_KEY: False, control: True}, check
    assert boot["editor_hides"] is True
    assert boot["guard_blocks"] is True


#: Products whose roles nobody can give out yet. Do not add to this list.
_WITHOUT_TEAM_MANAGE = {"rewards"}


def test_every_product_with_a_role_bundle_declares_team_manage() -> None:
    """Without ``<product>.team.manage`` nobody can give out that product's roles:
    ``grants.required_keys`` asks for it."""
    products = {
        role_bundles.product_of_key(key)
        for bundle in role_bundles.ROLE_BUNDLES.values()
        for key in bundle
    }
    missing = sorted(
        f"{product}.team.manage"
        for product in products - _WITHOUT_TEAM_MANAGE
        if f"{product}.team.manage" not in ALL_PERMISSION_KEYS
    )
    assert not missing, (
        f"Declare {', '.join(missing)}: add a PermissionDef with "
        "binding='organisation' and the product's entitlement to its register.py"
    )
