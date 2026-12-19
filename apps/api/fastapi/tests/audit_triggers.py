"""Lift the ``audit_entry`` append-only trigger (#2920) inside a test fixture.

For tests only. Rehearsals of migrations older than ``auditappendonly20270105`` run
them on a database already at head; those steps changed audit rows before the
trigger existed, so the rehearsal lifts it on its own connection. Fixtures that
remove the rows a rehearsal wrote, or age rows to move them out of a time window,
do the same. Application code never lifts it: redaction goes through
``audit.service.redact_changes``.
"""

from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager, contextmanager

from sqlalchemy import Connection, text
from sqlalchemy.ext.asyncio import AsyncSession

DISABLE = "ALTER TABLE audit_entry DISABLE TRIGGER audit_entry_append_only"
ENABLE = "ALTER TABLE audit_entry ENABLE TRIGGER audit_entry_append_only"


@contextmanager
def audit_trigger_lifted(connection: Connection) -> Iterator[None]:
    """Disable the trigger for the block and enable it again afterwards."""
    connection.execute(text(DISABLE))
    try:
        yield
    finally:
        connection.execute(text(ENABLE))


@asynccontextmanager
async def audit_trigger_lifted_session(session: AsyncSession) -> AsyncIterator[None]:
    """The same on a test session: flush inside the block; it commits on the way out."""
    await session.execute(text(DISABLE))
    try:
        yield
    finally:
        await session.execute(text(ENABLE))
        await session.commit()
