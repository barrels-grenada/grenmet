"""The permission catalogue and every default role's keys, frozen (#2883).

Permission keys moved from one hand-kept list into the module manifests. This
snapshot proves the move changed nothing: the same keys with the same binding,
entitlement, risk, grant-only and audit-reads flags (ADR-0080, S1) and description, and every default role granting the same keys, both as the
code describes them and as the seeder writes them to the database.

A deliberate change (a new key, a new role, a key added to a role) rewrites the
snapshot with ``PERMISSION_CATALOGUE_UPDATE=1``; the review then sees exactly
which keys and roles changed.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from src.auth.models import Permission, Role
from src.auth.permissions import (
    DEFAULT_ROLES,
    DEPARTMENT_AUTHORITY_KEYS,
    EVENTS_OPS_KEYS,
    LATE_BUNDLE_KEYS,
    ORGANISATION_BOUND_KEYS,
    PERMISSIONS,
    seed_permissions_and_roles_async,
)

SNAPSHOT = (
    Path(__file__).resolve().parents[1] / "snapshots" / "permission_catalogue.json"
)


def _role_keys() -> dict[str, list[str]]:
    """Each default role's effective keys: its bundle plus its late keys."""
    keys = {name: set(bundle) for name, (_description, bundle) in DEFAULT_ROLES.items()}
    for role_name, key in LATE_BUNDLE_KEYS:
        keys[role_name].add(key)
    return {name: sorted(found) for name, found in sorted(keys.items())}


def _current() -> dict[str, Any]:
    return {
        "permissions": {
            p.key: {
                "binding": p.binding,
                "entitlement": p.entitlement_key,
                "risk": p.risk,
                "grant_only": p.grant_only,
                "audit_reads": p.audit_reads,
                "description": p.description,
            }
            for p in sorted(PERMISSIONS, key=lambda p: p.key)
        },
        "roles": {
            name: {"description": DEFAULT_ROLES[name][0], "keys": keys}
            for name, keys in _role_keys().items()
        },
        "late_bundle_keys": [list(pair) for pair in LATE_BUNDLE_KEYS],
        "events_ops_keys": list(EVENTS_OPS_KEYS),
        "department_authority_keys": list(DEPARTMENT_AUTHORITY_KEYS),
    }


def _text() -> str:
    return json.dumps(_current(), indent=2) + "\n"


def _snapshot() -> dict[str, Any]:
    if os.environ.get("PERMISSION_CATALOGUE_UPDATE") == "1":
        SNAPSHOT.write_text(_text(), encoding="utf-8")
    snapshot: dict[str, Any] = json.loads(SNAPSHOT.read_text(encoding="utf-8"))
    return snapshot


def test_catalogue_and_role_keys_match_the_snapshot() -> None:
    snapshot = _snapshot()
    current = _current()
    assert len(PERMISSIONS) == len(current["permissions"]), "a key is listed twice"
    for part in ("permissions", "roles"):
        added = sorted(set(current[part]) - set(snapshot[part]))
        removed = sorted(set(snapshot[part]) - set(current[part]))
        changed = sorted(
            name
            for name in set(current[part]) & set(snapshot[part])
            if current[part][name] != snapshot[part][name]
        )
        assert not any((added, removed, changed)), (
            f"{part} changed: added {added}, removed {removed}, changed {changed}. "
            "If deliberate, rerun with PERMISSION_CATALOGUE_UPDATE=1."
        )
    assert current == snapshot


def test_the_snapshot_is_the_file_an_update_writes() -> None:
    """A file joined by hand can hold the same facts in another order. The next
    update would then show changes nobody made."""
    _snapshot()
    assert SNAPSHOT.read_text(encoding="utf-8") == _text(), (
        "Rerun with PERMISSION_CATALOGUE_UPDATE=1."
    )


def test_organisation_bound_keys_match_the_snapshot() -> None:
    bound = {
        key
        for key, entry in _snapshot()["permissions"].items()
        if entry["binding"] == "organisation"
    }
    assert bound == ORGANISATION_BOUND_KEYS


async def test_seeded_roles_hold_the_snapshot_keys(db_async: AsyncSession) -> None:
    await seed_permissions_and_roles_async(db_async)
    snapshot = _snapshot()
    seeded_keys = set((await db_async.execute(select(Permission.key))).scalars())
    assert seeded_keys == set(snapshot["permissions"])
    roles = (
        (
            await db_async.execute(
                select(Role)
                .where(Role.name.in_(snapshot["roles"]))
                .options(selectinload(Role.permissions))
            )
        )
        .scalars()
        .all()
    )
    seeded = {role.name: sorted(p.key for p in role.permissions) for role in roles}
    assert seeded == {name: entry["keys"] for name, entry in snapshot["roles"].items()}
