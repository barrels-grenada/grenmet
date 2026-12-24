"""A deploy never changes what a role gives to the people who already hold it (owner,
23 Dec 2026): new permissions are given one by one, through a role of their own.

``snapshots/role_bundle_keys.json`` holds the keys of the released roles. A new role is
free; add it there once it is released. Changing a line there is a decision about
everybody who holds the role."""

import json
from pathlib import Path

from src.organisations.role_bundles import ROLE_BUNDLES

SNAPSHOT = Path(__file__).parents[1] / "snapshots" / "role_bundle_keys.json"


def test_no_released_role_gives_other_keys_than_before() -> None:
    released: dict[str, list[str]] = json.loads(SNAPSHOT.read_text(encoding="utf-8"))
    changed = {
        role: {
            "added": sorted(ROLE_BUNDLES.get(role, frozenset()) - set(keys)),
            "gone": sorted(set(keys) - ROLE_BUNDLES.get(role, frozenset())),
        }
        for role, keys in released.items()
        if ROLE_BUNDLES.get(role) != frozenset(keys)
    }
    assert changed == {}
    assert len(released) >= 74
