"""The moves of a warning's status (ADR-0079). Every status write is here.

Draft to checked (a second person has read it), checked to issued (sent), issued
to cancelled (withdrawn early), expired (``valid_to`` passed) or superseded (an
amendment of it was issued). Nothing goes back: a changed warning is a new draft;
amending an issued one drafts a new warning that supersedes it. A draft can be
discarded by its drafter. The row lock taken in ``service.py``
settles concurrent moves; this guard refuses the moves that are never allowed and
holds the two-person rule.
"""

import uuid

from src.utils.datetime import utc_now

from .exceptions import SecondPersonError, WarningConflictError
from .models import AviationWarning, WarningStatus

WARNING_TRANSITIONS: dict[str, frozenset[str]] = {
    WarningStatus.DRAFT.value: frozenset(
        {WarningStatus.CHECKED.value, WarningStatus.DISCARDED.value}
    ),
    WarningStatus.CHECKED.value: frozenset({WarningStatus.ISSUED.value}),
    WarningStatus.ISSUED.value: frozenset(
        {
            WarningStatus.CANCELLED.value,
            WarningStatus.EXPIRED.value,
            WarningStatus.SUPERSEDED.value,
        }
    ),
    WarningStatus.CANCELLED.value: frozenset(),
    WarningStatus.EXPIRED.value: frozenset(),
    WarningStatus.SUPERSEDED.value: frozenset(),
    WarningStatus.DISCARDED.value: frozenset(),
}

_REFUSALS: dict[WarningStatus, str] = {
    WarningStatus.DRAFT: "A warning never goes back to draft",
    WarningStatus.CHECKED: "Only a draft can be checked",
    WarningStatus.ISSUED: "Only a checked warning can be issued",
    WarningStatus.CANCELLED: "Only an issued warning can be cancelled",
    WarningStatus.EXPIRED: "Only an issued warning can expire",
    WarningStatus.SUPERSEDED: "Only an issued warning can be superseded",
    WarningStatus.DISCARDED: "Only a draft can be discarded",
}


def _require_move(warning: AviationWarning, target: WarningStatus) -> None:
    if target.value not in WARNING_TRANSITIONS.get(warning.status, frozenset()):
        raise WarningConflictError(_REFUSALS[target])


def check_warning(warning: AviationWarning, *, actor_id: uuid.UUID) -> None:
    """Record the second-person check. The drafter cannot check their own warning."""
    _require_move(warning, WarningStatus.CHECKED)
    if actor_id == warning.drafted_by:
        raise SecondPersonError(
            "A warning must be checked by someone who did not draft it"
        )
    warning.checked_by = actor_id
    warning.checked_at = utc_now()
    warning.status = WarningStatus.CHECKED.value


def issue_warning(warning: AviationWarning, *, actor_id: uuid.UUID) -> None:
    """Issue a checked warning. The checker cannot also be the issuer."""
    _require_move(warning, WarningStatus.ISSUED)
    if warning.checked_by is None:
        raise WarningConflictError("A warning cannot be issued without a check")
    if actor_id == warning.checked_by:
        raise SecondPersonError(
            "A warning must be issued by someone who did not check it"
        )
    warning.issued_by = actor_id
    warning.issued_at = utc_now()
    warning.status = WarningStatus.ISSUED.value


def cancel_warning(
    warning: AviationWarning, *, actor_id: uuid.UUID, reason: str | None
) -> None:
    _require_move(warning, WarningStatus.CANCELLED)
    warning.cancelled_by = actor_id
    warning.cancelled_at = utc_now()
    warning.cancel_reason = reason
    warning.status = WarningStatus.CANCELLED.value


def expire_warning(warning: AviationWarning) -> None:
    _require_move(warning, WarningStatus.EXPIRED)
    warning.status = WarningStatus.EXPIRED.value


def supersede_warning(warning: AviationWarning) -> None:
    """The warning an issued amendment replaces."""
    _require_move(warning, WarningStatus.SUPERSEDED)
    warning.status = WarningStatus.SUPERSEDED.value


def discard_warning(warning: AviationWarning, *, actor_id: uuid.UUID) -> None:
    """Set a draft aside. Only its drafter may, as only its drafter may edit it."""
    _require_move(warning, WarningStatus.DISCARDED)
    if actor_id != warning.drafted_by:
        raise SecondPersonError("Only the person who drafted a warning can discard it")
    warning.status = WarningStatus.DISCARDED.value
