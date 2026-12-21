"""Who may use the operations routes that are not probes."""

from typing import Annotated

from fastapi import Depends, Request

from src.auth.models import User
from src.dependencies import require_global_permission
from src.rate_limit import remember_account

_KeyHolder = Annotated[
    User, Depends(require_global_permission("operations.test_email.send"))
]


async def _limited_by_account(request: Request, sender: _KeyHolder) -> User:
    """The key holder, whose account also keys the route's rate limit."""
    remember_account(request, sender.id)
    return sender


TestEmailSender = Annotated[User, Depends(_limited_by_account)]
