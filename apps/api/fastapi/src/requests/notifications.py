"""The notification a request's new assignee gets. It names no sender."""

from src.notifications import events
from src.notifications.events import EventDef

ASSIGNED = "requests.assigned"


def register() -> None:
    events.register(
        EventDef(
            key=ASSIGNED,
            label="Request assigned to you",
            description="You were given a request from the public to handle.",
            audience="The person the request is assigned to",
            title="Request {{ reference }}: {{ kind }}",
            body="A request was assigned to you: {{ kind }}, {{ reference }}.",
            variables=("reference", "kind"),
            receivers=events.ORGANISATION_MEMBERS,
            email_mutable=False,
        )
    )
