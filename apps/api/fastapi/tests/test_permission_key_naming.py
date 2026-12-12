"""Permission key naming ratchet (ADR-0080 decision 3, slice S1).

A new key is ``<entitlement>.<resource>.<action>``: lower case, exactly three
parts, the first part the key's entitlement (the module or product that owns it),
and no scope in the name (``.self``, ``.department``, ``.own``, ``.all``): scope
belongs to the grant, not the key. Existing keys keep their names (renames would
touch stored roles, web gating and the catalogue snapshot for no safety gain), so
today's nonconforming keys are listed in
``tests/snapshots/permission_key_naming_baseline.json``.

The list may only shrink: a new key that does not conform fails, and so does a
listed key that now conforms or no longer exists (delete the entry).
``PERMISSION_NAMING_UPDATE=1`` rewrites the list with stale entries removed and
never adds one. Every organisation key must also declare its entitlement. The
two-part API key scopes of platform products (``bookings.read``, ADR-0029) are the
one exemption, so they are not in the list.
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path

from src.auth.permissions import DECLARED_PERMISSIONS, PERMISSIONS
from src.domain_manifest import PermissionDef
from src.organisations.api_key_scopes import ACCESS_LEVELS
from src.organisations.entitlements import PRODUCTS

BASELINE = (
    Path(__file__).resolve().parent
    / "snapshots"
    / ("permission_key_naming_baseline.json")
)
PART = re.compile(r"^[a-z][a-z0-9_-]*$")
SCOPE_WORDS = frozenset({"self", "own", "department", "all"})


def nonconformity(permission: PermissionDef) -> str | None:
    """Why the key breaks the naming rule, or ``None`` when it conforms."""
    parts = permission.key.split(".")
    if (
        len(parts) == 2
        and parts[0] in PRODUCTS
        and parts[1] in ACCESS_LEVELS
        and permission.binding == "organisation"
    ):
        # The API key scope of a platform product, ``<product>.<read|write>``: its
        # vocabulary is fixed by ADR-0029 (``api_key_scopes``), so it stays two parts.
        return None
    if len(parts) != 3:
        return f"{len(parts)} parts, not 3"
    if not all(PART.match(part) for part in parts):
        return "a part is not lower case letters, digits, '_' and '-'"
    if parts[0] != permission.entitlement_key:
        return f"first part is not its entitlement {permission.entitlement_key!r}"
    if parts[-1] in SCOPE_WORDS:
        return f"scope {parts[-1]!r} in the key"
    return None


def test_a_global_two_part_product_key_is_not_exempt() -> None:
    product, level = sorted(PRODUCTS)[0], sorted(ACCESS_LEVELS)[0]
    key = f"{product}.{level}"
    held_by_organisation = PermissionDef(
        key=key, description="x", binding="organisation"
    )
    held_globally = PermissionDef(key=key, description="x", binding="global")
    assert nonconformity(held_by_organisation) is None
    assert nonconformity(held_globally) == "2 parts, not 3"


def _current() -> dict[str, str]:
    return {
        p.key: reason
        for p in sorted(DECLARED_PERMISSIONS, key=lambda p: p.key)
        if (reason := nonconformity(p))
    }


def _baseline() -> list[str]:
    if os.environ.get("PERMISSION_NAMING_UPDATE") == "1":
        kept = sorted(set(json.loads(BASELINE.read_text("utf-8"))) & set(_current()))
        BASELINE.write_text(json.dumps(kept, indent=2) + "\n", encoding="utf-8")
    found: list[str] = json.loads(BASELINE.read_text("utf-8"))
    return found


def test_new_keys_follow_the_naming_rule() -> None:
    new = {k: r for k, r in _current().items() if k not in set(_baseline())}
    assert not new, (
        "New permission keys must be <entitlement>.<resource>.<action> with no scope "
        f"in the name (ADR-0080 decision 3): {new}"
    )


def test_the_baseline_only_shrinks() -> None:
    stale = sorted(set(_baseline()) - set(_current()))
    assert not stale, (
        f"These keys conform or no longer exist; delete them from {BASELINE.name} "
        f"(PERMISSION_NAMING_UPDATE=1 does it): {stale}"
    )
    assert _baseline() == sorted(_baseline()), "keep the baseline sorted"


def test_every_organisation_key_declares_its_entitlement() -> None:
    missing = [
        p.key
        for p in DECLARED_PERMISSIONS
        if p.binding == "organisation" and not p.entitlement
    ]
    assert not missing, f"declare entitlement=... on: {missing}"


def test_the_declared_entitlement_matches_the_first_segment_today() -> None:
    """The resolver used the first segment before S1; declaring it changed nothing."""
    differing = {
        p.key: p.entitlement_key
        for p in DECLARED_PERMISSIONS
        if p.entitlement_key != p.key.partition(".")[0]
    }
    assert not differing, (
        "An entitlement that differs from the key's first segment is a new "
        f"decision for a later slice, not S1: {differing}"
    )


def test_the_active_catalogue_is_part_of_the_declared_one() -> None:
    assert {p.key for p in PERMISSIONS} <= {p.key for p in DECLARED_PERMISSIONS}
