"""The notification a new problem report sends (#2892). Registered at startup."""

from src.notifications import events
from src.notifications.events import EventDef

PROBLEM_REPORTED = "janitorial.problem_reported"


def register() -> None:
    events.register(
        EventDef(
            key=PROBLEM_REPORTED,
            label="New cleaning problem report",
            description="A cleaner or a visitor reported a problem in a building you supervise.",
            audience="Supervisors holding a grant for the area's building",
            title="Problem at {{ area }}",
            body="New report at {{ area }}: {{ category }}. Open the problem list to read it.",
            variables=("area", "category"),
            receivers=events.EVERYONE,
        )
    )
