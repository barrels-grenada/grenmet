"""Every ORM relationship refuses an accidental lazy load (#2598).

With ``AsyncSession`` a lazy ``select`` load fails with ``MissingGreenlet`` far
from the line that caused it. Each relationship must use ``lazy="raise"`` (or
``raise_on_sql``) or a deliberate eager strategy, and the query that needs the
data names it with ``selectinload`` / ``joinedload``.

Today's offenders are listed in
``tests/snapshots/relationship_lazy_allowlist.json`` as ``Class.attribute``.
The list may only shrink: a new offender fails, and so does an entry that no
longer offends (delete it).

``RELATIONSHIP_LAZY_UPDATE=1`` rewrites the list with stale entries removed and
never adds one.
"""

from __future__ import annotations

import json
import os
from pathlib import Path

from src import database  # noqa: F401  (imports every model module)
from src.orm import Base

ALLOWLIST = (
    Path(__file__).resolve().parent / "snapshots" / "relationship_lazy_allowlist.json"
)
SAFE_STRATEGIES = frozenset(
    {"raise", "raise_on_sql", "selectin", "joined", "subquery", "immediate"}
)


def _offenders() -> set[str]:
    Base.registry.configure()
    return {
        f"{mapper.class_.__module__}.{mapper.class_.__name__}.{rel.key}"
        for mapper in Base.registry.mappers
        for rel in mapper.relationships
        if rel.lazy not in SAFE_STRATEGIES
    }


def _allowed() -> set[str]:
    return set(json.loads(ALLOWLIST.read_text()))


def test_relationships_do_not_lazy_load() -> None:
    offenders = _offenders()
    allowed = _allowed()
    stale = allowed - offenders
    if os.environ.get("RELATIONSHIP_LAZY_UPDATE") == "1" and stale:
        ALLOWLIST.write_text(json.dumps(sorted(allowed - stale), indent=2) + "\n")
        return
    new = offenders - allowed
    assert not new, (
        'Set lazy="raise" on these relationships and load them with '
        f"selectinload/joinedload where needed: {sorted(new)}"
    )
    assert not stale, f"Remove these fixed entries from the allowlist: {sorted(stale)}"
