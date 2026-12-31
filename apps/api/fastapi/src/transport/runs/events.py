"""What other modules hear about a bus run: ids only, never a person."""

from src.models import BaseModel


class RunEvent(BaseModel):
    run_id: int
    trip_id: int
    route_id: int
    stop_id: int | None = None
