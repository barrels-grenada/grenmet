"""The case engine's notification catalogue (ADR-0069). Registered by the manifest.

Bodies carry the case reference, the action's title and its due date only.
"""

from src.notifications import events
from src.notifications.events import EventDef

ACTION_ASSIGNED = "cases.action_assigned"
ACTION_OVERDUE = "cases.action_overdue"
ACTION_OVERDUE_APPROVERS = "cases.action_overdue_approvers"


def register() -> None:
    events.register(
        EventDef(
            key=ACTION_ASSIGNED,
            label="Corrective action assigned to you",
            description="You were made the owner of a corrective action.",
            audience="The owner of the corrective action",
            title="Action for {{ reference }}: {{ title }}",
            body="You own a corrective action for {{ reference }}, due {{ due }}: {{ title }}",
            variables=("reference", "title", "due"),
            receivers=events.ORGANISATION_MEMBERS,
            email_mutable=False,
        )
    )
    events.register(
        EventDef(
            key=ACTION_OVERDUE,
            label="Corrective action overdue",
            description="A corrective action you own is past its due date. Sent once a day until it is done.",
            audience="The owner of the corrective action",
            title="Overdue action for {{ reference }}: {{ title }}",
            body="Your corrective action for {{ reference }} was due {{ due }} and is not done: {{ title }}",
            variables=("reference", "title", "due"),
            receivers=events.ORGANISATION_MEMBERS,
            email_mutable=False,
        )
    )
    events.register(
        EventDef(
            key=ACTION_OVERDUE_APPROVERS,
            label="Corrective action still overdue",
            description="A corrective action has stayed overdue past the grace period. Sent once a day until it is done.",
            audience="Members who may verify corrective actions",
            title="Action still overdue for {{ reference }}: {{ title }}",
            body="A corrective action for {{ reference }} was due {{ due }} and is still not done: {{ title }}",
            variables=("reference", "title", "due"),
            receivers=events.ORGANISATION_MEMBERS,
            email_mutable=False,
        )
    )
