"""All status writes. The caller holds the work order row lock."""

from .exceptions import WorkOrderConflictError
from .models import WorkOrder, WorkOrderStatus

TRANSITIONS: dict[str, frozenset[str]] = {
    "open": frozenset({"assigned", "cancelled"}),
    # A second assignment corrects the first before work starts.
    "assigned": frozenset({"assigned", "in_progress", "cancelled"}),
    "in_progress": frozenset({"waiting", "done", "cancelled"}),
    "waiting": frozenset({"in_progress", "cancelled"}),
    "done": frozenset({"closed"}),
    "closed": frozenset({"open"}),
    "cancelled": frozenset(),
}


def move_order(order: WorkOrder, target: WorkOrderStatus) -> None:
    if target.value not in TRANSITIONS[order.status]:
        raise WorkOrderConflictError("The work order cannot make that change")
    if target == WorkOrderStatus.OPEN:
        order.assigned_to = None
        order.team = None
    order.status = target.value
