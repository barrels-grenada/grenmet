"""The moves of a warning's status (ADR-0079). Every status write is here.

Draft to checked (a second person has read it), checked to issued (sent), issued
to cancelled (withdrawn early), expired (``valid_to`` passed) or superseded (an
amendment of it was issued). Nothing goes back: a changed warning is a new draft;
amending an issued one drafts a new warning that supersedes it. A draft can be
discarded by its drafter. A TAF (#4101) follows the same moves, ``cancelled``
meaning withdrawn by a CNL and ``superseded`` replaced by an AMD. The row lock taken in ``service.py``
settles concurrent moves; this guard refuses the moves that are never allowed and
holds the two-person rule when the organisation turns it on (#4115).
"""

import uuid

from src.utils.datetime import utc_now

from .exceptions import SecondPersonError, WarningConflictError
from .models import AviationWarning, Taf, TafMessageType, TafStatus, WarningStatus

# Expand step of #4115: the two_person check constraints stay until the contract
# migration drops them, so the database still refuses an issuer who also checked.
# Refuse cleanly here (409) so the constraint never surfaces as a 500.
_SELF_ISSUE_PENDING = (
    "Issuing your own check is not available yet: it becomes available after "
    "the follow-up database migration. Ask another forecaster to issue it."
)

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


def check_warning(
    warning: AviationWarning,
    *,
    actor_id: uuid.UUID,
    require_second_person: bool = True,
) -> None:
    """Record the check. With the rule on, the drafter cannot check their own warning."""
    _require_move(warning, WarningStatus.CHECKED)
    if require_second_person and actor_id == warning.drafted_by:
        raise SecondPersonError(
            "A warning must be checked by someone who did not draft it"
        )
    warning.checked_by = actor_id
    warning.checked_at = utc_now()
    warning.status = WarningStatus.CHECKED.value


def issue_warning(
    warning: AviationWarning,
    *,
    actor_id: uuid.UUID,
    require_second_person: bool = True,
) -> None:
    """Issue a checked warning. With the rule on, the checker cannot also issue it."""
    _require_move(warning, WarningStatus.ISSUED)
    if warning.checked_by is None:
        raise WarningConflictError("A warning cannot be issued without a check")
    if require_second_person and actor_id == warning.checked_by:
        raise SecondPersonError(
            "A warning must be issued by someone who did not check it"
        )
    if actor_id == warning.checked_by:
        raise WarningConflictError(_SELF_ISSUE_PENDING)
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


TAF_TRANSITIONS: dict[str, frozenset[str]] = {
    TafStatus.DRAFT.value: frozenset(
        {TafStatus.CHECKED.value, TafStatus.DISCARDED.value}
    ),
    # Discarded only once it can no longer be issued (``service_taf.discard_taf``).
    TafStatus.CHECKED.value: frozenset(
        {TafStatus.ISSUED.value, TafStatus.DISCARDED.value}
    ),
    TafStatus.ISSUED.value: frozenset(
        {TafStatus.CANCELLED.value, TafStatus.SUPERSEDED.value}
    ),
    TafStatus.CANCELLED.value: frozenset(),
    TafStatus.SUPERSEDED.value: frozenset(),
    TafStatus.DISCARDED.value: frozenset(),
}

_TAF_REFUSALS: dict[TafStatus, str] = {
    TafStatus.DRAFT: "A TAF never goes back to draft",
    TafStatus.CHECKED: "Only a draft TAF can be checked",
    TafStatus.ISSUED: "Only a checked TAF can be issued",
    TafStatus.CANCELLED: "Only an issued TAF can be cancelled",
    TafStatus.SUPERSEDED: "Only an issued TAF can be superseded",
    TafStatus.DISCARDED: "A TAF that was issued or set aside cannot be discarded",
}


def _require_taf_move(taf: Taf, target: TafStatus) -> None:
    if target.value not in TAF_TRANSITIONS.get(taf.status, frozenset()):
        raise WarningConflictError(_TAF_REFUSALS[target])


def check_taf(
    taf: Taf, *, actor_id: uuid.UUID, require_second_person: bool = True
) -> None:
    """Record the check. With the rule on, the drafter cannot check their own TAF."""
    _require_taf_move(taf, TafStatus.CHECKED)
    if require_second_person and actor_id == taf.drafted_by:
        raise SecondPersonError("A TAF must be checked by someone who did not draft it")
    taf.checked_by = actor_id
    taf.checked_at = utc_now()
    taf.status = TafStatus.CHECKED.value


def issue_taf(
    taf: Taf, *, actor_id: uuid.UUID, require_second_person: bool = True
) -> None:
    """Issue a checked TAF. With the rule on, the checker cannot also issue it. Records the
    lead time: minutes from issue to the start of validity."""
    _require_taf_move(taf, TafStatus.ISSUED)
    if taf.checked_by is None:
        raise WarningConflictError("A TAF cannot be issued without a check")
    if require_second_person and actor_id == taf.checked_by:
        raise SecondPersonError("A TAF must be issued by someone who did not check it")
    if actor_id == taf.checked_by:
        raise WarningConflictError(_SELF_ISSUE_PENDING)
    now = utc_now()
    taf.issued_by = actor_id
    taf.issued_at = now
    taf.lead_time_minutes = int((taf.valid_from - now).total_seconds() // 60)
    taf.status = TafStatus.ISSUED.value


def cancel_taf(taf: Taf, *, actor_id: uuid.UUID, reason: str) -> Taf:
    """Withdraw an issued TAF. Returns the CNL message, which is issued at once
    (a cancellation has no draft stage) and kept as its own archived row."""
    _require_taf_move(taf, TafStatus.CANCELLED)
    taf.status = TafStatus.CANCELLED.value
    now = utc_now()
    return Taf(
        organisation_id=taf.organisation_id,
        message_type=TafMessageType.CANCELLATION.value,
        aerodrome=taf.aerodrome,
        valid_from=taf.valid_from,
        valid_to=taf.valid_to,
        forecast={},
        status=TafStatus.ISSUED.value,
        supersedes_id=taf.id,
        reason=reason,
        drafted_by=actor_id,
        issued_by=actor_id,
        issued_at=now,
        lead_time_minutes=None,
    )


def supersede_taf(taf: Taf) -> None:
    """The issued TAF an issued AMD replaces."""
    _require_taf_move(taf, TafStatus.SUPERSEDED)
    taf.status = TafStatus.SUPERSEDED.value


def discard_taf(taf: Taf, *, actor_id: uuid.UUID) -> None:
    """Set a TAF aside. Only its drafter may, as only its drafter may edit it."""
    _require_taf_move(taf, TafStatus.DISCARDED)
    if actor_id != taf.drafted_by:
        raise SecondPersonError("Only the person who drafted a TAF can discard it")
    taf.status = TafStatus.DISCARDED.value
