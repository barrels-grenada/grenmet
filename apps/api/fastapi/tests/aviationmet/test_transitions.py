"""The warning status table and the two-person rule (src/aviationmet/transitions.py)."""

import uuid
from collections.abc import Callable
from datetime import timedelta

import pytest

from src.aviationmet import transitions
from src.aviationmet.exceptions import SecondPersonError, WarningConflictError
from src.aviationmet.models import AviationWarning, WarningStatus
from src.utils.datetime import utc_now

DRAFTER = uuid.uuid4()
CHECKER = uuid.uuid4()
ISSUER = uuid.uuid4()


def _warning(status: WarningStatus) -> AviationWarning:
    warning = AviationWarning(
        status=status.value,
        drafted_by=DRAFTER,
        valid_from=utc_now(),
        valid_to=utc_now() + timedelta(hours=2),
    )
    if status is not WarningStatus.DRAFT:
        warning.checked_by = CHECKER
    return warning


def test_every_status_has_a_row() -> None:
    assert set(transitions.WARNING_TRANSITIONS) == {s.value for s in WarningStatus}


MOVES: dict[WarningStatus, Callable[[AviationWarning], None]] = {
    WarningStatus.CHECKED: lambda w: transitions.check_warning(w, actor_id=CHECKER),
    WarningStatus.ISSUED: lambda w: transitions.issue_warning(w, actor_id=ISSUER),
    WarningStatus.CANCELLED: lambda w: transitions.cancel_warning(
        w, actor_id=ISSUER, reason=None
    ),
    WarningStatus.EXPIRED: transitions.expire_warning,
    WarningStatus.SUPERSEDED: transitions.supersede_warning,
    WarningStatus.DISCARDED: lambda w: transitions.discard_warning(w, actor_id=DRAFTER),
}


@pytest.mark.parametrize(
    ("start", "target"),
    [
        (start, target)
        for start in WarningStatus
        for target in MOVES
        if target.value not in transitions.WARNING_TRANSITIONS[start.value]
    ],
)
def test_every_illegal_move_is_refused(
    start: WarningStatus, target: WarningStatus
) -> None:
    warning = _warning(start)
    with pytest.raises(WarningConflictError):
        MOVES[target](warning)
    assert warning.status == start.value


@pytest.mark.parametrize(
    ("start", "target"),
    [
        (WarningStatus.DRAFT, WarningStatus.CHECKED),
        (WarningStatus.CHECKED, WarningStatus.ISSUED),
        (WarningStatus.ISSUED, WarningStatus.CANCELLED),
        (WarningStatus.ISSUED, WarningStatus.EXPIRED),
        (WarningStatus.ISSUED, WarningStatus.SUPERSEDED),
        (WarningStatus.DRAFT, WarningStatus.DISCARDED),
    ],
)
def test_legal_moves(start: WarningStatus, target: WarningStatus) -> None:
    warning = _warning(start)
    MOVES[target](warning)
    assert warning.status == target.value


def test_drafter_cannot_check_own_warning() -> None:
    warning = _warning(WarningStatus.DRAFT)
    with pytest.raises(SecondPersonError):
        transitions.check_warning(warning, actor_id=DRAFTER)
    assert warning.status == "draft"
    assert warning.checked_by is None


def test_checker_cannot_issue() -> None:
    warning = _warning(WarningStatus.CHECKED)
    with pytest.raises(SecondPersonError):
        transitions.issue_warning(warning, actor_id=CHECKER)
    assert warning.status == "checked"
    assert warning.issued_by is None
