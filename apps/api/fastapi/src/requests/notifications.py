"""What the bell says about requests. Never a sender and never the kind: a person who
may not see assistance requests must not learn of one from a notice or its email."""

from src.notifications import events
from src.notifications.events import EventDef

ASSIGNED = "requests.assigned"
RECEIVED = "requests.received"
MANY_RECEIVED = "requests.many_received"


def register() -> None:
    events.register(
        EventDef(
            key=RECEIVED,
            label="Request received",
            description="A website request is ready to read.",
            audience="People who can read the request",
            title="Request received",
            body="Check the requests inbox.",
            variables=(),
            receivers=events.ORGANISATION_MEMBERS,
            default_email=False,
            fixed_text=True,
        )
    )
    events.register(
        EventDef(
            key=ASSIGNED,
            label="Request assigned to you",
            description="You were given a request from the public to handle.",
            audience="The person the request is assigned to",
            title="Request {{ reference }}",
            body="A request was assigned to you: {{ reference }}.",
            variables=("reference",),
            receivers=events.ORGANISATION_MEMBERS,
            email_mutable=False,
        )
    )
    events.register(
        EventDef(
            key=MANY_RECEIVED,
            label="Many requests at once",
            description="The website forms bring in far more requests than usual.",
            audience="Everybody who can read the requests inbox",
            title="Many requests in the past hour",
            body=(
                "More than {{ count }} requests arrived in the past hour. The forms "
                "stay open and emails go out more slowly. Look at the inbox."
            ),
            variables=("count",),
            receivers=events.ORGANISATION_MEMBERS,
        )
    )
