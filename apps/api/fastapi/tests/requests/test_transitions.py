"""The two transition tables, every pair of states (#1892)."""

import pytest

from src.requests.exceptions import RequestConflictError
from src.requests.models import FoundItem, FoundItemState, RequestState, SenderRequest
from src.requests.transitions import move_found_item, move_request

OPEN = {
    ("new", "in_progress"),
    ("new", "waiting_for_sender"),
    ("in_progress", "waiting_for_sender"),
    ("waiting_for_sender", "in_progress"),
}
CLOSE = {
    (state, end)
    for state in ("new", "in_progress", "waiting_for_sender")
    for end in ("done", "declined")
}
REOPEN = {("done", "in_progress"), ("declined", "in_progress")}
ITEM_MOVES = {
    ("stored", "matched"),
    ("stored", "handed_over"),
    ("stored", "disposed"),
    ("matched", "stored"),
    ("matched", "handed_over"),
}


@pytest.mark.parametrize("target", list(RequestState))
@pytest.mark.parametrize("state", list(RequestState))
def test_a_request_moves_only_as_the_table_says(
    state: RequestState, target: RequestState
) -> None:
    request = SenderRequest(state=state.value)
    if (state.value, target.value) in OPEN | CLOSE | REOPEN:
        move_request(request, target)
        assert request.state == target.value
        assert (request.closed_at is not None) == ((state.value, target.value) in CLOSE)
        return
    with pytest.raises(RequestConflictError):
        move_request(request, target)
    assert request.state == state.value


@pytest.mark.parametrize("target", list(FoundItemState))
@pytest.mark.parametrize("state", list(FoundItemState))
def test_a_found_item_moves_only_as_the_table_says(
    state: FoundItemState, target: FoundItemState
) -> None:
    item = FoundItem(state=state.value)
    if (state.value, target.value) in ITEM_MOVES:
        move_found_item(item, target)
        assert item.state == target.value
        return
    with pytest.raises(RequestConflictError):
        move_found_item(item, target)
    assert item.state == state.value
