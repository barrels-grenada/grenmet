"""Which accounts are deleted, for a staff app that keeps its own copy (#1986).

Deleting an account clears the person's data in our databases (``service.delete_user``).
The CMS has a database of its own with the username and e-mail address of everybody who
opened it. So its server asks here, with the client secret it has for single sign-on, and
clears its own copy.
"""

import logging
import secrets
import uuid
from collections.abc import Sequence

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import service
from src.auth.apps import AppDefinition
from src.auth.models import User
from src.exceptions import AppException

logger = logging.getLogger(__name__)


async def among(
    session: AsyncSession,
    *,
    app: AppDefinition,
    client_secret: str,
    account_ids: Sequence[uuid.UUID],
) -> list[uuid.UUID]:
    """The deleted ones of these accounts, in the order they were asked for.

    An id we do not know is not among them: an app that talks to the wrong server must
    not clear the copy of people who are there."""
    # An app without a secret is a phone app or has no sign-in here: nobody to answer.
    if not app.client_secret or not secrets.compare_digest(
        client_secret.encode(), app.client_secret.encode()
    ):
        raise AppException("Unknown app credentials", 401)
    if not app.keeps_account_copies:
        raise AppException("This app keeps no copy of accounts", 403)
    users = await session.scalars(select(User).where(User.id.in_(account_ids)))
    deleted = {user.id for user in users if service.is_anonymised(user)}
    logger.info(
        "App asked which of its accounts are deleted: %s asked, %s deleted",
        len(account_ids),
        len(deleted),
        extra={"area": app.key},
    )
    return [account_id for account_id in account_ids if account_id in deleted]
