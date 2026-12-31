"""Two stand-in readers of the work order event, so publishing writes outbox rows.

``integration_events.publish`` writes one row per consumer and none without one."""

import pytest

from src import integration_events
from src.domain_manifest import Domain, EventConsumer
from src.domains import DOMAINS
from src.integration_events import EventCatalogue, IntegrationEvent
from src.workorders import outbox_handlers  # noqa: F401  (registers the topic)

EVENT = "workorders.order_changed"
TOPIC = f"event:orderspy:{EVENT}"
SECOND_TOPIC = f"event:orderspytwo:{EVENT}"


async def noop(_session: object, _event: IntegrationEvent) -> None:
    """Handler path only; these tests never drain the event."""


@pytest.fixture(autouse=True)
def order_consumers(monkeypatch: pytest.MonkeyPatch) -> None:
    readers = (
        Domain(name=name, consumes=(EventConsumer(EVENT, f"{__name__}:noop"),))
        for name in ("orderspy", "orderspytwo")
    )
    found = EventCatalogue.from_domains((*DOMAINS, *readers))
    monkeypatch.setattr(integration_events, "catalogue", lambda: found)
