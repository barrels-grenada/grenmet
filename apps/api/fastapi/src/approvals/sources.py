"""The registry of pending-approval sources (ADR-0077 hook).

approvals is a platform module and never imports a product. A product
installs one source from its manifest's registrations; the source returns
only what the caller may approve, already without the caller's own drafts.
"""

import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import datetime
from enum import Enum
from typing import TYPE_CHECKING

from sqlalchemy.ext.asyncio import AsyncSession

if TYPE_CHECKING:
    from src.organisations.dependencies import OrgContext


class ApprovalKind(str, Enum):
    TAF = "taf"
    AERODROME_WARNING = "aerodrome_warning"
    WIND_SHEAR_WARNING = "wind_shear_warning"
    CAP_ALERT = "cap_alert"


@dataclass(frozen=True)
class PendingApproval:
    """One draft waiting for someone other than its author. Datetimes are UTC."""

    kind: ApprovalKind
    id: str
    title: str
    author_id: uuid.UUID
    submitted_at: datetime
    link_path: str


#: (session, caller, limit) to at most limit items, newest first.
ApprovalSource = Callable[
    [AsyncSession, "OrgContext", int], Awaitable[list[PendingApproval]]
]

_sources: list[ApprovalSource] = []


def register_source(source: ApprovalSource) -> None:
    """Add a source; adding the same one again changes nothing."""
    if source not in _sources:
        _sources.append(source)


def sources() -> tuple[ApprovalSource, ...]:
    return tuple(_sources)
