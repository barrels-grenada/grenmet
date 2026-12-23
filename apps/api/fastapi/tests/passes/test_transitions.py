from datetime import UTC, date, datetime
from itertools import product

import pytest

from src.passes.models import AccessPass, PassStatus
from src.passes.transitions import PassConflict, is_valid, move_pass

ALLOWED = {
    "submitted": {"changes_requested", "approved", "refused"},
    "changes_requested": {"submitted"},
    "approved": {"issued", "refused"},
    "issued": {"expired", "lost", "revoked", "returned", "replaced"},
}


@pytest.mark.parametrize(("source", "target"), product(PassStatus, repeat=2))
def test_every_move(source: PassStatus, target: PassStatus) -> None:
    row = AccessPass(status=source.value)
    if target.value in ALLOWED.get(source.value, set()):
        move_pass(row, target)
        assert row.status == target.value
    else:
        with pytest.raises(PassConflict):
            move_pass(row, target)
        assert row.status == source.value


@pytest.mark.parametrize("status", PassStatus)
def test_only_issued_within_local_dates(status: PassStatus) -> None:
    day = date(2027, 1, 1)
    row = AccessPass(status=status.value, valid_from=day, valid_to=day)
    issued = status == PassStatus.ISSUED
    assert not is_valid(
        row, datetime(2027, 1, 1, 3, 59, 59, tzinfo=UTC).replace(tzinfo=None)
    )
    assert (
        is_valid(row, datetime(2027, 1, 1, 4, tzinfo=UTC).replace(tzinfo=None))
        == issued
    )
    assert (
        is_valid(row, datetime(2027, 1, 2, 3, 59, 59, tzinfo=UTC).replace(tzinfo=None))
        == issued
    )
    assert not is_valid(row, datetime(2027, 1, 2, 4, tzinfo=UTC).replace(tzinfo=None))
