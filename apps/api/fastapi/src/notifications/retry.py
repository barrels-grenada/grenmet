"""How long a failing email is tried: about twelve hours, so a mail outlives a long
provider outage. ``usefulness`` ends it sooner.

The first pauses are 1, 2, 4 and 8 minutes for all mail. After that a warning or an
account mail is tried every 15 minutes, and other mail after pauses that double to four
hours.

The whole time must stay under a day. A try that timed out may have been accepted, and
only the idempotency key then stops a second copy; Resend keeps a key for 24 hours.
The pauses alone cannot promise that: a stopped worker, or a queue too long for a run,
puts a try off. The first try saves a cutoff in the message before sending
(``KEY_WINDOW``), and ``usefulness`` refuses a try after it.

A warning has no last moment. One still in force after a day of failures goes out,
because a second copy does less harm than none.

A server from before this module gives up at five attempts. After a rollback it takes no
``notification_delivery`` with more, as with any mail that used up its attempts there.
"""

from dataclasses import replace
from datetime import timedelta

from src import outbox
from src.utils.datetime import utc_now

from . import usefulness

ORDINARY = outbox.RetryPolicy(max_attempts=11, max_pause_seconds=4 * 3600)
URGENT = outbox.RetryPolicy(max_attempts=52, max_pause_seconds=15 * 60)
KEY_WINDOW = timedelta(hours=23)


def rule(message: outbox.OutboxMessage, rank: int) -> outbox.RetryPolicy:
    policy = ORDINARY if rank == outbox.ORDINARY else URGENT
    until = usefulness.from_payload(message.payload)
    if rank == outbox.WARNING or message.attempts > 0:
        return replace(policy, until=until)
    last = utc_now() + KEY_WINDOW
    if until is not None and until <= last:
        return replace(policy, until=until)
    return replace(policy, until=last, remember=usefulness.entry(last))
