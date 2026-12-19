"""Where weather outlooks and tracked tropical systems meet (#3001, ADR-0077).

Both are products and products never import one another, so they cooperate here:

* ``wxproducts`` calls ``record_revision`` inside the transaction that saves an
  outlook revision; the ``tropical_systems`` module registers the recorder that
  writes the derived tracked-system entries (and refuses a bad link, speed or
  closed system with a 422). With no recorder registered nothing is recorded.
* ``tropical_systems`` asks ``current_outlook`` for the outlook the public tracker
  must agree with; ``wxproducts`` registers the source. With no source the answer
  is "none".

Both are installed from the owning manifest's ``registrations``.
"""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession


@dataclass(frozen=True)
class CurrentOutlook:
    """The most recently issued current published outlook."""

    product_id: UUID
    revision: int


#: ``(session, kind=, product_id=, revision=, action=, content=, created_at=)``.
RevisionRecorder = Callable[..., Awaitable[None]]
CurrentOutlookSource = Callable[[AsyncSession], Awaitable[CurrentOutlook | None]]

_recorders: list[RevisionRecorder] = []
_current_outlook: CurrentOutlookSource | None = None


def register_revision_recorder(recorder: RevisionRecorder) -> None:
    """Add a recorder; the same function twice is one."""
    if recorder not in _recorders:
        _recorders.append(recorder)


def register_current_outlook(source: CurrentOutlookSource) -> None:
    """Install the one source of the current outlook."""
    global _current_outlook
    if _current_outlook is not None and _current_outlook is not source:
        raise ValueError("A current outlook source is already registered")
    _current_outlook = source


async def record_revision(
    session: AsyncSession,
    *,
    kind: str,
    product_id: UUID,
    revision: int,
    action: str,
    content: dict[str, Any],
    created_at: datetime,
) -> None:
    """Run every recorder in the caller's transaction, in registration order."""
    for recorder in _recorders:
        await recorder(
            session,
            kind=kind,
            product_id=product_id,
            revision=revision,
            action=action,
            content=content,
            created_at=created_at,
        )


async def current_outlook(session: AsyncSession) -> CurrentOutlook | None:
    if _current_outlook is None:
        return None
    return await _current_outlook(session)
