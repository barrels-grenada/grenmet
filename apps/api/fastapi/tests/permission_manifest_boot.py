"""Boot the whole app with some modules switched off and report what it sees.

Run by ``tests/test_permission_manifests.py`` in a fresh interpreter, because the
permission catalogue is computed when ``src.auth.permissions`` is first imported:

    python -m tests.permission_manifest_boot

It removes ``SWITCHED_OFF`` from ``DOMAINS`` before anything else imports it,
imports ``src.main`` and writes one JSON object to standard output. Nothing from
``src`` may be imported at the top of this file, or the catalogue would be built
with every module switched on.
"""

from __future__ import annotations

import asyncio
import json
import sys
import uuid
from collections.abc import Sequence

from fastapi.dependencies.models import Dependant
from fastapi.routing import APIRoute, iter_route_contexts

# A product no other module depends on, and an organisation-bound module with
# one of its organisation keys.
SWITCHED_OFF: tuple[str, ...] = ("janitorial", "bookings")
ORG_KEY = "bookings.agenda.read"
# An active staff key the fail-closed checks must still grant: the control that
# shows a False below comes from the organisation binding, not from a missing grant.
CONTROL_KEY = "user.manage"


def closure_keys(dependant: Dependant, declared: set[str]) -> set[str]:
    """Keys captured by the route's dependency builders (require_org_permission
    and friends keep their key in a closure), walked through every sub-dependency."""
    found: set[str] = set()
    for dependency in dependant.dependencies:
        for cell in getattr(dependency.call, "__closure__", None) or ():
            try:
                value = cell.cell_contents
            except ValueError:
                continue
            for item in value if isinstance(value, tuple) else (value,):
                if isinstance(item, str) and item in declared:
                    found.add(item)
        found |= closure_keys(dependency, declared)
    return found


def report(switched_off: Sequence[str], org_key: str) -> dict[str, object]:
    import src.domains as domains

    unknown = set(switched_off) - {d.name for d in domains.DOMAINS}
    if unknown:
        raise SystemExit(f"not registered modules: {sorted(unknown)}")
    domains.DOMAINS = tuple(d for d in domains.DOMAINS if d.name not in switched_off)

    from sqlalchemy.ext.asyncio import AsyncSession

    from src.auth import access, permissions, policy, role_configuration, roles
    from src.auth.models import Permission, Role, User
    from src.main import app

    declared = {p.key for p in permissions.DECLARED_PERMISSIONS}
    # Route -> (the module its endpoint lives in, the keys its dependencies check).
    route_keys: dict[str, tuple[str, list[str]]] = {}
    for context in iter_route_contexts(app.routes):
        route = context.original_route
        if isinstance(route, APIRoute):
            name = f"{sorted(route.methods or ())} {context.path}"
            module = route.endpoint.__module__.removeprefix("src.").partition(".")[0]
            route_keys[name] = (
                module,
                sorted(closure_keys(route.dependant, declared)),
            )

    keys = (org_key, CONTROL_KEY)
    superuser = User(id=uuid.uuid4(), is_superuser=True, is_active=True)
    staff = User(
        id=uuid.uuid4(),
        is_superuser=False,
        is_active=True,
        roles=[Role(name="r", permissions=[Permission(key=key) for key in keys])],
    )
    # A real session with no database behind it. The resolver is replaced by one
    # that grants both keys to the staff user, so only the organisation binding
    # can turn the organisation key down.
    unbound = AsyncSession()

    async def granted(session: AsyncSession, user: User) -> list[str]:
        assert session is unbound
        assert user is staff
        return list(keys)

    access.all_scope_permission_keys = granted

    async def role_checks() -> dict[str, bool]:
        return {
            key: await policy.has_role_permission(
                session=unbound, user=staff, permission_key=key
            )
            for key in keys
        }

    return {
        "active": sorted(permissions.ALL_PERMISSION_KEYS),
        "declared": sorted(declared),
        "paths": len(app.openapi()["paths"]),
        "route_keys": route_keys,
        "superuser": {
            key: policy.has_permission(current_user=superuser, permission_key=key)
            for key in keys
        },
        "staff": {
            key: policy.has_permission(current_user=staff, permission_key=key)
            for key in keys
        },
        "staff_role": asyncio.run(role_checks()),
        # The sets the staff role editor and the role guard read.
        "editor_hides": org_key in vars(roles)["ORGANISATION_BOUND_KEYS"],
        "guard_blocks": org_key in vars(role_configuration)["ORGANISATION_BOUND_KEYS"],
    }


if __name__ == "__main__":
    sys.stdout.write(json.dumps(report(SWITCHED_OFF, ORG_KEY)) + "\n")
