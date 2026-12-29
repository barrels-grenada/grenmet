"""Give the aviationmet events a consumer, so publishing writes outbox rows.

``integration_events.publish`` writes one row per consumer and nothing when no
module consumes the event (the picture that will is #2887 slice 1). The tests
add a stand-in consumer for every aviationmet event."""

from datetime import timedelta

import pytest

from src import integration_events
from src.aviationmet import taf_schedule
from src.aviationmet.register import DOMAIN
from src.domain_manifest import Domain, EventConsumer
from src.domains import DOMAINS
from src.integration_events import EventCatalogue, IntegrationEvent

CONSUMER = "spy"


async def noop(_session: object, _event: IntegrationEvent) -> None:
    """Handler path only; these tests never drain the outbox."""


@pytest.fixture(autouse=True)
def taf_issue_open_all_day(
    request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch
) -> None:
    """These tests issue TAFs at the time they run. ``test_taf_code_rules.py`` tests the
    earliest time of issue."""
    if request.path.name != "test_taf_code_rules.py":
        monkeypatch.setitem(
            taf_schedule._LEADS,
            taf_schedule.TafIssueTime.UNDECIDED,
            (timedelta(hours=24), timedelta(hours=1)),
        )


@pytest.fixture(autouse=True)
def aviationmet_consumer(monkeypatch: pytest.MonkeyPatch) -> EventCatalogue:
    spy = Domain(
        name=CONSUMER,
        consumes=tuple(
            EventConsumer(event.name, f"{__name__}:noop") for event in DOMAIN.events
        ),
    )
    found = EventCatalogue.from_domains((*DOMAINS, spy))
    monkeypatch.setattr(integration_events, "catalogue", lambda: found)
    return found
