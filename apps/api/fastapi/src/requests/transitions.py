"""Every state write of the requests tables (#1892).

A request that needs approval ends only through ``approve`` or ``reject`` in
``service.py``; the moves themselves are the same.
"""

from src.utils.datetime import utc_now

from .exceptions import RequestConflictError
from .models import (
    APPROVAL_KINDS,
    FoundItem,
    FoundItemState,
    RequestDecision,
    RequestKind,
    RequestState,
    SenderRequest,
)

_CLOSING = frozenset({RequestState.DONE.value, RequestState.DECLINED.value})

REQUEST_TRANSITIONS: dict[str, frozenset[str]] = {
    RequestState.NEW.value: frozenset(
        {RequestState.IN_PROGRESS.value, RequestState.WAITING_FOR_SENDER.value}
    )
    | _CLOSING,
    RequestState.IN_PROGRESS.value: frozenset({RequestState.WAITING_FOR_SENDER.value})
    | _CLOSING,
    RequestState.WAITING_FOR_SENDER.value: frozenset({RequestState.IN_PROGRESS.value})
    | _CLOSING,
    # Reopening only.
    RequestState.DONE.value: frozenset({RequestState.IN_PROGRESS.value}),
    RequestState.DECLINED.value: frozenset({RequestState.IN_PROGRESS.value}),
}
FOUND_ITEM_TRANSITIONS: dict[str, frozenset[str]] = {
    FoundItemState.STORED.value: frozenset(
        {
            FoundItemState.MATCHED.value,
            FoundItemState.HANDED_OVER.value,
            FoundItemState.DISPOSED.value,
        }
    ),
    # A matched item is unmatched before it can be disposed of.
    FoundItemState.MATCHED.value: frozenset(
        {FoundItemState.STORED.value, FoundItemState.HANDED_OVER.value}
    ),
    FoundItemState.HANDED_OVER.value: frozenset(),
    FoundItemState.DISPOSED.value: frozenset(),
}


def is_closed(request: SenderRequest) -> bool:
    return request.state in _CLOSING


def decision_of(request: SenderRequest) -> RequestDecision | None:
    if request.state == RequestState.DECLINED.value:
        return RequestDecision.DECLINED
    if request.state != RequestState.DONE.value:
        return None
    # An approval kind reaches ``done`` only through ``approve``.
    if RequestKind(request.kind) in APPROVAL_KINDS:
        return RequestDecision.APPROVED
    return RequestDecision.DONE


def move_request(request: SenderRequest, target: RequestState) -> None:
    if target.value not in REQUEST_TRANSITIONS.get(request.state, frozenset()):
        raise RequestConflictError(
            f"A request that is {request.state} cannot move to {target.value}"
        )
    now = utc_now()
    request.state = target.value
    request.state_changed_at = now
    request.closed_at = now if target.value in _CLOSING else None


def move_found_item(item: FoundItem, target: FoundItemState) -> None:
    if target.value not in FOUND_ITEM_TRANSITIONS.get(item.state, frozenset()):
        raise RequestConflictError(
            f"An item that is {item.state} cannot move to {target.value}"
        )
    item.state = target.value
