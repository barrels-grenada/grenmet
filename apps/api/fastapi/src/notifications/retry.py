"""How long a failing email is tried: about twelve hours, so a mail outlives a long
provider outage. ``usefulness`` ends it sooner.

The first pauses are 1, 2, 4 and 8 minutes for all mail. After that a warning or an
account mail is tried every 15 minutes, and other mail after pauses that double to four
hours.

The whole time must stay under a day. A try that timed out may have been accepted, and
only the idempotency key then stops a second copy; Resend keeps a key for 24 hours.
"""

from dataclasses import replace

from src import outbox

from . import usefulness

ORDINARY = outbox.RetryPolicy(max_attempts=11, max_pause_seconds=4 * 3600)
URGENT = outbox.RetryPolicy(max_attempts=52, max_pause_seconds=15 * 60)


def rule(message: outbox.OutboxMessage, rank: int) -> outbox.RetryPolicy:
    policy = ORDINARY if rank == outbox.ORDINARY else URGENT
    return replace(policy, until=usefulness.from_payload(message.payload))
