import uuid

import pytest

from src.utils.datetime import utc_now
from src.workorders.exceptions import WorkOrderConflictError
from src.workorders.models import WorkOrder, WorkOrderStatus
from src.workorders.transitions import move_order


@pytest.mark.parametrize("start", list(WorkOrderStatus))
@pytest.mark.parametrize("target", list(WorkOrderStatus))
def test_every_move(start: WorkOrderStatus, target: WorkOrderStatus) -> None:
    allowed = {
        "open": {"assigned", "cancelled"},
        "assigned": {"in_progress", "cancelled"},
        "in_progress": {"waiting", "done", "cancelled"},
        "waiting": {"in_progress", "cancelled"},
        "done": {"closed", "in_progress"},
        "closed": {"open"},
        "cancelled": set(),
    }
    order = WorkOrder(status=start.value)
    if target.value in allowed[start.value]:
        move_order(order, target, actor_id=uuid.uuid4(), at=utc_now())
        assert order.status == target.value
    else:
        with pytest.raises(WorkOrderConflictError):
            move_order(order, target, actor_id=uuid.uuid4(), at=utc_now())
        assert order.status == start.value
