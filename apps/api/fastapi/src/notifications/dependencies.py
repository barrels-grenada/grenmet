"""Dependency aliases for the notifications routes."""

from typing import Annotated

from fastapi import Depends, Request

from src.auth.models import User
from src.dependencies import CurrentUser
from src.rate_limit import remember_account


async def remember_notice_reader(request: Request, current_user: CurrentUser) -> User:
    """``CurrentUser`` that also keys the route's rate limit on the account."""
    remember_account(request, current_user.id)
    return current_user


NoticeOptionsReader = Annotated[User, Depends(remember_notice_reader)]
