"""Which steps one reader may take on a request or a found item now, so a screen
offers no other.

This only tells: every route still checks its own key and state. The two are held
together by ``tests/requests/test_steps.py``, which tries each step for real.
"""

from enum import Enum

from .models import (
    APPROVAL_KINDS,
    FoundItem,
    FoundItemState,
    RequestKind,
    RequestState,
    SenderRequest,
)
from .transitions import FOUND_ITEM_TRANSITIONS, REQUEST_TRANSITIONS, is_closed


class RequestStep(str, Enum):
    START = "start"
    WAIT = "wait"
    ASSIGN = "assign"
    NOTE = "note"
    COMPLETE = "complete"
    DECLINE = "decline"
    APPROVE = "approve"
    REJECT = "reject"
    REOPEN = "reopen"
    #: Match a found item to it, from the item.
    MATCH = "match"


_KEYS: dict[RequestStep, str] = {
    RequestStep.START: "requests.requests.progress",
    RequestStep.WAIT: "requests.requests.progress",
    RequestStep.ASSIGN: "requests.requests.assign",
    RequestStep.NOTE: "requests.notes.write",
    RequestStep.COMPLETE: "requests.requests.complete",
    RequestStep.DECLINE: "requests.requests.decline",
    RequestStep.APPROVE: "requests.requests.approve",
    RequestStep.REJECT: "requests.requests.approve",
    RequestStep.REOPEN: "requests.requests.reopen",
    RequestStep.MATCH: "requests.found_items.match",
}


def _possible(request: SenderRequest, *, own: bool) -> set[RequestStep]:
    """The steps the request itself allows, whoever asks."""
    known_sender = request.contact_removed_at is None
    steps = {RequestStep.NOTE} if known_sender else set()
    if is_closed(request):
        return steps | ({RequestStep.REOPEN} if known_sender else set())
    steps.add(RequestStep.ASSIGN)
    if request.kind == RequestKind.LOST_PROPERTY.value:
        steps.add(RequestStep.MATCH)
    moves = REQUEST_TRANSITIONS[request.state]
    if RequestState.IN_PROGRESS.value in moves:
        steps.add(RequestStep.START)
    if (
        request.kind != RequestKind.FOOTAGE.value
        and RequestState.WAITING_FOR_SENDER.value in moves
        and request.email is not None
    ):
        steps.add(RequestStep.WAIT)
    if RequestKind(request.kind) not in APPROVAL_KINDS:
        return steps | {RequestStep.COMPLETE, RequestStep.DECLINE}
    if own:
        return steps
    steps.add(RequestStep.REJECT)
    return steps | ({RequestStep.APPROVE} if known_sender else set())


def allowed(
    request: SenderRequest, held: frozenset[str], *, own: bool
) -> list[RequestStep]:
    """``held``: the reader's keys. ``own``: it was sent from the reader's address."""
    possible = _possible(request, own=own)
    return [step for step, key in _KEYS.items() if step in possible and key in held]


class FoundItemStep(str, Enum):
    EDIT = "edit"
    MATCH = "match"
    UNMATCH = "unmatch"
    HAND_OVER = "hand_over"
    DISPOSE = "dispose"


#: The key of each step, and the state it leads to; an edit leads to none.
_ITEM_STEPS: dict[FoundItemStep, tuple[str, FoundItemState | None]] = {
    FoundItemStep.EDIT: ("requests.found_items.write", None),
    FoundItemStep.MATCH: ("requests.found_items.match", FoundItemState.MATCHED),
    FoundItemStep.UNMATCH: ("requests.found_items.match", FoundItemState.STORED),
    FoundItemStep.HAND_OVER: (
        "requests.found_items.release",
        FoundItemState.HANDED_OVER,
    ),
    FoundItemStep.DISPOSE: ("requests.found_items.dispose", FoundItemState.DISPOSED),
}


def allowed_on_item(item: FoundItem, held: frozenset[str]) -> list[FoundItemStep]:
    moves = FOUND_ITEM_TRANSITIONS[item.state]
    # An item that can go nowhere has left, and is no longer edited either.
    return [
        step
        for step, (key, target) in _ITEM_STEPS.items()
        if key in held and (target.value in moves if target else bool(moves))
    ]
