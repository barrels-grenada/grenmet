"""Only status writer after submission. Callers lock before moving."""

from datetime import datetime

from src.exceptions import AppException
from src.utils.timezones import GRENADA, utc_to_local

from .models import AccessPass, PassInvalidReason, PassStatus

TRANSITIONS: dict[str, frozenset[str]] = {
    "submitted": frozenset({"changes_requested", "approved", "refused"}),
    "changes_requested": frozenset({"submitted"}),
    "approved": frozenset({"issued", "refused"}),
    "issued": frozenset({"lost", "revoked", "returned", "expired", "replaced"}),
    "lost": frozenset(),
    "revoked": frozenset(),
    "returned": frozenset(),
    "expired": frozenset({"returned"}),
    "replaced": frozenset({"returned"}),
    "refused": frozenset(),
}


class PassConflict(AppException):
    def __init__(self, message: str = "This pass cannot make that transition") -> None:
        super().__init__(message, 409)


def move_pass(row: AccessPass, target: PassStatus) -> None:
    if target.value not in TRANSITIONS.get(row.status, frozenset()):
        raise PassConflict()
    row.status = target.value
    row.version = (row.version or 1) + 1


_ENDED_AS = {
    PassStatus.LOST.value: PassInvalidReason.LOST,
    PassStatus.REVOKED.value: PassInvalidReason.REVOKED,
    PassStatus.EXPIRED.value: PassInvalidReason.ENDED,
    PassStatus.RETURNED.value: PassInvalidReason.RETURNED,
    PassStatus.REPLACED.value: PassInvalidReason.REPLACED,
}


def invalid_reason(
    row: AccessPass, now: datetime, *, left: bool
) -> PassInvalidReason | None:
    """Why the pass is not valid; ``None`` for a valid pass or one not yet begun."""
    if row.status in _ENDED_AS:
        return _ENDED_AS[row.status]
    if row.valid_to is not None and row.valid_to < utc_to_local(now, GRENADA).date():
        return PassInvalidReason.ENDED
    return PassInvalidReason.LEFT if left else None


def is_valid(row: AccessPass, now: datetime, *, left: bool = False) -> bool:
    today = utc_to_local(now, GRENADA).date()
    return (
        row.status == PassStatus.ISSUED
        and not left
        and row.valid_from is not None
        and row.valid_to is not None
        and row.valid_from <= today <= row.valid_to
    )
