import uuid

import pytest
import sqlalchemy as sa
from pydantic import BaseModel, ValidationError

from src.utils.datetime import utc_now
from src.workorders import schemas, service
from src.workorders.exceptions import WorkOrderConflictError
from src.workorders.models import WorkOrder, WorkOrderEvent, WorkOrderStatus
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


@pytest.mark.parametrize(
    ("model", "rest"),
    [
        (schemas.WorkOrderPause, {"version": 1}),
        (schemas.WorkOrderReason, {"version": 1}),
        (schemas.WorkOrderLineHide, {}),
    ],
)
def test_no_reason_is_longer_than_its_column(
    model: type[BaseModel], rest: dict[str, int]
) -> None:
    """The routes that write a reason into the history. A module's own longer note is
    kept as a line (``service.answer_again``), and the texts here are short."""
    column = WorkOrderEvent.__table__.c.reason.type
    assert isinstance(column, sa.String)
    assert column.length is not None
    model.model_validate({**rest, "reason": "x" * column.length})
    with pytest.raises(ValidationError):
        model.model_validate({**rest, "reason": "x" * (column.length + 1)})
    assert len(service.ASKED_AGAIN) <= column.length
