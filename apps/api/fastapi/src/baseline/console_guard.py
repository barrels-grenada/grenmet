"""The console step-up check for a change that ends roles (#3307, #3344).

Every function that ends a person's roles takes a required, keyword-only
``console_guard``: either a callable that raises (403) when an ended role is a
console role and step-up is missing, or ``TRUSTED`` for a caller that has no actor
to ask (the daily employment-end job) or that already checked the wider set itself.
Forgetting the argument is a type error, not a silent skip."""

import uuid
from collections.abc import Awaitable, Callable, Sequence

ConsoleGuard = Callable[[Sequence[uuid.UUID]], Awaitable[None]]


class Trusted:
    """Marker for a caller that needs no console step-up check. Use ``TRUSTED``."""

    __slots__ = ()


TRUSTED = Trusted()

ConsoleCheck = ConsoleGuard | Trusted


async def check_console_roles(
    console_guard: ConsoleCheck, role_ids: Sequence[uuid.UUID]
) -> None:
    """Run the guard on the roles a change ends; nothing to check when none end."""
    if isinstance(console_guard, Trusted) or not role_ids:
        return
    await console_guard(role_ids)
