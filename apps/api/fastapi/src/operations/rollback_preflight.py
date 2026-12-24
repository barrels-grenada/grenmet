"""Check every configured history before prestart migrates any database.

An unknown revision passes only when the main database holds a matching
record of a newer, compatible release. Prestart skips those histories.
Otherwise report all incompatible databases together and exit before upgrades.
"""

import logging
import sys
from collections.abc import Iterable, Sequence
from dataclasses import dataclass

from sqlalchemy import Connection

from src.config import settings
from src.operations import histories, schema_release

logger = logging.getLogger(__name__)
RUNBOOK_SECTION = "docs/operations/release-runbook.md (Rollback / redeploy)"


@dataclass(frozen=True)
class Observed:
    """What one database holds, and what this image ships for its history."""

    history: histories.History
    current: frozenset[str]
    known: frozenset[str]
    accepted_ahead: bool

    @property
    def unknown(self) -> frozenset[str]:
        return self.current - self.known


def refusals(observed: Iterable[Observed]) -> list[Observed]:
    """The databases ahead of this image that prestart cannot migrate past."""
    return [o for o in observed if o.unknown and not o.accepted_ahead]


def refusal_message(refused: Sequence[Observed]) -> str:
    lines = [
        "Refusing to start: these databases are ahead of this image. A newer release "
        "has already migrated them, so this image is older than their schema. "
        "Nothing was migrated.",
    ]
    for observed in refused:
        revisions = ", ".join(sorted(observed.current))
        unknown = ", ".join(sorted(observed.unknown))
        lines.append(
            f"  - {observed.history.name}: at revision(s) {revisions}; "
            f"unknown to this image: {unknown}"
        )
    lines.append(
        "To recover, roll forward to a release that knows these revisions, or restore "
        f"the database(s) from backup as described in {RUNBOOK_SECTION}."
    )
    return "\n".join(lines)


def observe(
    connection: Connection, history: histories.History, current: frozenset[str]
) -> Observed:
    """Check one database's revisions against the record on the main connection."""
    if history == histories.MAIN:
        known = schema_release._known_revisions()
        accepted = bool(current - known) and schema_release.ahead(connection)
    else:
        known = history.known()
        accepted = bool(current - known) and schema_release.history_ahead(
            connection, history, current
        )
    return Observed(history, current, known, accepted)


def main() -> int:
    with histories.connect(str(settings.SQLALCHEMY_DATABASE_URI)) as connection:
        current = histories.current_revisions(connection, histories.MAIN.version_table)
        observed = [observe(connection, histories.MAIN, current)]
        observed.extend(
            observe(connection, history, revisions)
            for history, revisions in histories.other_revisions()
        )
    refused = refusals(observed)
    if refused:
        sys.stderr.write(refusal_message(refused) + "\n")
        return 1
    logger.info("Schema preflight passed for %d database(s)", len(observed))
    return 0


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    sys.exit(main())
