"""Only status writer after submission. Callers lock before moving."""

from datetime import datetime

from src.exceptions import AppException
from src.utils.timezones import GRENADA, utc_to_local

from .models import AccessPass, PassStatus

TRANSITIONS: dict[str, frozenset[str]] = {
    "submitted": frozenset({"changes_requested", "approved", "refused"}),
    "changes_requested": frozenset({"submitted"}),
    "approved": frozenset({"issued", "refused"}),
    "issued": frozenset({"lost", "revoked", "returned", "expired", "replaced"}),
    "lost": frozenset(),
    "revoked": frozenset(),
    "returned": frozenset(),
    "expired": frozenset(),
    "replaced": frozenset(),
    "refused": frozenset(),
}


class PassConflict(AppException):
    def __init__(self, message: str = "This pass cannot make that transition") -> None:
        super().__init__(message, 409)


def move_pass(row: AccessPass, target: PassStatus) -> None:
    if target.value not in TRANSITIONS.get(row.status, frozenset()):
        raise PassConflict()
    row.status = target.value


def is_valid(row: AccessPass, now: datetime) -> bool:
    today = utc_to_local(now, GRENADA).date()
    return (
        row.status == PassStatus.ISSUED
        and row.valid_from is not None
        and row.valid_to is not None
        and row.valid_from <= today <= row.valid_to
    )
