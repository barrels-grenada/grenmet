"""The notifications of maintenance (ADR-0067). Registered by the manifest.

Bodies carry the number and the title of the order only.
"""

from src.notifications import events
from src.notifications.events import EventDef

FINDING_ACCEPTED = "workorders.finding_accepted"


def register() -> None:
    events.register(
        EventDef(
            key=FINDING_ACCEPTED,
            label="Finding of a work order accepted",
            description="The finding a work order was made for was accepted as it is, so the work may not be needed any more.",
            audience="Who has the order; without a person, members who may cancel it",
            title="Finding accepted: {{ number }}",
            body="The finding behind {{ number }} was accepted as it is. Check if the work is still needed: {{ title }}",
            variables=("number", "title"),
            receivers=events.ORGANISATION_MEMBERS,
        )
    )
