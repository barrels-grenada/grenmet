"""Lift the ``audit_entry`` append-only trigger (#2920) inside a test fixture.

For tests only. Rehearsals of migrations older than ``auditappendonly20270105`` run
them on a database already at head; those steps changed audit rows before the
trigger existed, so the rehearsal lifts it on its own connection. Fixtures that
remove the rows a rehearsal wrote do the same. Application code never lifts it:
redaction goes through ``audit.service.redact_changes``.
"""

from collections.abc import Iterator
from contextlib import contextmanager

from sqlalchemy import Connection, text


@contextmanager
def audit_trigger_lifted(connection: Connection) -> Iterator[None]:
    """Disable the trigger for the block and enable it again afterwards."""
    connection.execute(
        text("ALTER TABLE audit_entry DISABLE TRIGGER audit_entry_append_only")
    )
    try:
        yield
    finally:
        connection.execute(
            text("ALTER TABLE audit_entry ENABLE TRIGGER audit_entry_append_only")
        )
