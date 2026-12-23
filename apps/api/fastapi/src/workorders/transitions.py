"""All status writes. The caller holds the work order row lock."""

import uuid

from src.utils.datetime import utc_now

from .exceptions import WorkOrderConflictError
from .models import WorkOrder, WorkOrderStatus

TRANSITIONS: dict[str, frozenset[str]] = {
    "open": frozenset({"assigned", "cancelled"}),
    "assigned": frozenset({"in_progress", "cancelled"}),
    "in_progress": frozenset({"waiting", "done", "cancelled"}),
    "waiting": frozenset({"in_progress", "cancelled"}),
    # Back to in_progress needs the close key and a reason (``service.send_back``).
    "done": frozenset({"closed", "in_progress"}),
    "closed": frozenset({"open"}),
    "cancelled": frozenset(),
}


def move_order(
    order: WorkOrder, target: WorkOrderStatus, *, actor_id: uuid.UUID
) -> None:
    """Move ``order`` and stamp what the move implies."""
    if target.value not in TRANSITIONS[order.status]:
        raise WorkOrderConflictError("The work order cannot make that change")
    order.waiting_reason = None
    order.waiting_until = None
    if target == WorkOrderStatus.DONE:
        order.completed_by = actor_id
        order.completed_at = utc_now()
    elif target == WorkOrderStatus.CLOSED:
        order.closed_by = actor_id
        order.closed_at = utc_now()
    else:
        order.completed_by = None
        order.completed_at = None
        order.closed_by = None
        order.closed_at = None
    if target == WorkOrderStatus.OPEN:
        order.assigned_to = None
        order.team = None
    order.status = target.value
