"""The case engine's notification catalogue (ADR-0069). Registered by the manifest.

Bodies carry the case reference, the action's title and its due date only.
"""

from src.notifications import events
from src.notifications.events import EventDef

ACTION_ASSIGNED = "cases.action_assigned"
ACTION_OVERDUE = "cases.action_overdue"
ACTION_OVERDUE_APPROVERS = "cases.action_overdue_approvers"
REPORT_ARRIVED = "cases.report_arrived"
REPORTS_WAITING = "cases.reports_waiting"
PLACE_BUSY = "cases.place_busy"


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
    # The words of a report come from a stranger and its name and contact are personal:
    # neither goes into a notice. The text says only that something waits.
    events.register(
        EventDef(
            key=REPORT_ARRIVED,
            label="Report waiting to be sorted",
            description="A report sent without sign-in arrived. Bell only unless you switch the email on. After ten in one hour, one notice says more are waiting.",
            audience="Members who may sort reports",
            title="A report is waiting to be sorted",
            body="A report sent without sign-in waits to be sorted.",
            variables=(),
            receivers=events.ORGANISATION_MEMBERS,
            default_email=False,
        )
    )
    events.register(
        EventDef(
            key=REPORTS_WAITING,
            label="More reports waiting to be sorted",
            description="More than ten reports arrived in one hour. One notice for the hour.",
            audience="Members who may sort reports",
            title="More reports are waiting",
            body="More reports sent without sign-in are waiting to be sorted.",
            variables=(),
            receivers=events.ORGANISATION_MEMBERS,
            default_email=False,
        )
    )
    events.register(
        EventDef(
            key=PLACE_BUSY,
            label="Many reports from one place",
            description="A place saved more than sixty reports in one clock hour. One notice for the place and the hour; nobody is stopped from reporting.",
            audience="Members who may sort reports",
            title="Many reports from one place",
            body="Many reports were sent in this hour from {{ place }}.",
            variables=("place",),
            receivers=events.ORGANISATION_MEMBERS,
            default_email=False,
        )
    )
