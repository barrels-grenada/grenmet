"""All status writes. The caller holds the order or schedule row lock."""

import uuid
from datetime import datetime

from .exceptions import WorkOrderConflictError
from .models import WorkOrder, WorkOrderSchedule, WorkOrderStatus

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
    order: WorkOrder,
    target: WorkOrderStatus,
    *,
    actor_id: uuid.UUID | None,
    at: datetime,
) -> None:
    """Move ``order`` and stamp what the move implies, at the time that counts.
    ``actor_id`` is ``None`` only when the asking module sends the work back."""
    if target.value not in TRANSITIONS[order.status]:
        raise WorkOrderConflictError("The work order cannot make that change")
    order.waiting_reason = None
    order.waiting_until = None
    order.waiting_since = at if target == WorkOrderStatus.WAITING else None
    if target == WorkOrderStatus.IN_PROGRESS and order.started_at is None:
        order.started_at = at
    if target == WorkOrderStatus.DONE:
        order.completed_by = actor_id
        order.completed_at = at
    elif target == WorkOrderStatus.CLOSED:
        order.closed_by = actor_id
        order.closed_at = at
    else:
        order.completed_by = None
        order.completed_at = None
        order.closed_by = None
        order.closed_at = None
    if target == WorkOrderStatus.OPEN:
        order.assigned_to = None
        order.team = None
        order.started_at = None
    order.status = target.value


# A PATCH may retain the current setting. Ending is permanent, even for edits
# which do not explicitly ask for a change of state.
SCHEDULE_TRANSITIONS = {
    "active": frozenset({"active", "paused", "ended"}),
    "paused": frozenset({"active", "paused", "ended"}),
    "ended": frozenset(),
}


def move_schedule(
    schedule: WorkOrderSchedule, *, active: bool | None, ended: bool
) -> None:
    current = "ended" if schedule.ended else "active" if schedule.active else "paused"
    enabled = schedule.active if active is None else active
    target = "ended" if ended else "active" if enabled else "paused"
    if target not in SCHEDULE_TRANSITIONS[current]:
        raise WorkOrderConflictError("The schedule has ended")
    schedule.active = target == "active"
    schedule.ended = target == "ended"
