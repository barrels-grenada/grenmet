"""Erasing a deleted account's PostHog record (ADR-0075 decision 3).

Account deletion notes the account here, in its own transaction, so the request
survives whatever happens next. A worker job asks PostHog to delete the person
and their events, and forgets the request once PostHog has accepted it. Only the
PostHog destination of Events and Signal identifies people, by the account id.
"""

import uuid
from datetime import datetime
from typing import Protocol

import httpx
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from src.db_io import end_transaction

from .config import analytics_settings
from .models import AccountErasure

# PostHog takes at most 1000 ids in one call.
BATCH = 500


class ErasureRefused(RuntimeError):
    """PostHog did not accept the request; it stays queued."""


class Deletion(Protocol):
    """The parts of auth's ``AccountDeletion`` read here. Auth imports analytics
    for its daily counts, so analytics does not import auth."""

    @property
    def user_id(self) -> uuid.UUID: ...

    @property
    def now(self) -> datetime: ...


async def on_account_deleted(session: AsyncSession, deletion: Deletion) -> None:
    await session.execute(
        insert(AccountErasure)
        .values(user_id=deletion.user_id, requested_at=deletion.now)
        .on_conflict_do_nothing()
    )


def configured() -> bool:
    return bool(
        analytics_settings.POSTHOG_PERSONAL_API_KEY.get_secret_value()
        and analytics_settings.POSTHOG_PROJECT_ID.isdigit()
    )


async def _ask_posthog(user_ids: list[uuid.UUID]) -> None:
    key = analytics_settings.POSTHOG_PERSONAL_API_KEY.get_secret_value()
    url = (
        f"{analytics_settings.POSTHOG_API_HOST}/api/projects/"
        f"{analytics_settings.POSTHOG_PROJECT_ID}/persons/bulk_delete/"
    )
    async with httpx.AsyncClient(timeout=30, follow_redirects=False) as client:
        response = await client.post(
            url,
            headers={"Authorization": f"Bearer {key}"},
            json={
                "distinct_ids": [str(user_id) for user_id in user_ids],
                # No `delete_recordings`: recording is off, and the flag needs a
                # second key scope, without which the whole request is refused.
                "delete_events": True,
            },
        )
    if not response.is_success:
        raise ErasureRefused(f"PostHog answered {response.status_code}")
    _check_accepted(response)


def _check_accepted(response: httpx.Response) -> None:
    """A 202 can still carry failures, listed in `deletion_errors`."""
    try:
        errors = response.json().get("deletion_errors")
    except (ValueError, AttributeError) as unreadable:
        raise ErasureRefused("PostHog's answer could not be read") from unreadable
    if errors:
        # The count only: the entries name accounts.
        raise ErasureRefused(f"PostHog could not delete {len(errors)} person(s)")


async def send_pending(session: AsyncSession) -> int:
    """Send one batch of waiting requests; the caller commits the removal."""
    if not configured():
        return 0
    user_ids = list(
        await session.scalars(
            select(AccountErasure.user_id)
            .order_by(AccountErasure.requested_at)
            .limit(BATCH)
        )
    )
    if not user_ids:
        return 0
    # No transaction stays open while PostHog answers.
    await end_transaction(session)
    await _ask_posthog(user_ids)
    await session.execute(
        delete(AccountErasure).where(AccountErasure.user_id.in_(user_ids))
    )
    return len(user_ids)
