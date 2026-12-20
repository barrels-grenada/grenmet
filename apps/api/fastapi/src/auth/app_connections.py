"""Opening and closing connected-app records (ADR-0072 decision 1, #2539).

A connection is a record beside the access role. When a role link is removed
outside Leave (account deletion, a removed role assignment, an access-review
revoke), the person's open connection to that app closes in the same
transaction. Closing a connection also withdraws every field the person let the
app read (``AppFieldGrant``, #2541), so a later connection asks again. The caller
commits.
"""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.apps import all_apps
from src.auth.models import AppConnection, AppFieldGrant, Role
from src.utils.datetime import utc_now


async def open_connection(
    session: AsyncSession, *, user_id: uuid.UUID, app_key: str, source: str
) -> None:
    """Open a connection unless one is already open; race-free and uncommitted.

    ``ON CONFLICT`` on the partial unique index keeps one open row per person and
    app. The caller decides whether the app takes connections at all."""
    await session.execute(
        pg_insert(AppConnection)
        .values(
            id=uuid.uuid4(),
            user_id=user_id,
            app_key=app_key,
            connected_at=utc_now(),
            removed_at=None,
            source=source,
        )
        .on_conflict_do_nothing(
            index_elements=[AppConnection.user_id, AppConnection.app_key],
            index_where=AppConnection.removed_at.is_(None),
        )
    )


async def _close(session: AsyncSession, *conditions: Any, now: datetime) -> None:
    """Close the matching open connections and withdraw their open field grants."""
    closed = (
        await session.scalars(
            update(AppConnection)
            .where(AppConnection.removed_at.is_(None), *conditions)
            .values(removed_at=now)
            .returning(AppConnection.id)
        )
    ).all()
    if not closed:
        return
    await session.execute(
        update(AppFieldGrant)
        .where(
            AppFieldGrant.connection_id.in_(closed),
            AppFieldGrant.withdrawn_at.is_(None),
        )
        .values(withdrawn_at=now)
    )


async def close_for_app(
    session: AsyncSession,
    *,
    user_id: uuid.UUID,
    app_key: str,
    now: datetime | None = None,
) -> None:
    """Close the person's open connection to one app (Leave)."""
    await _close(
        session,
        AppConnection.user_id == user_id,
        AppConnection.app_key == app_key,
        now=now or utc_now(),
    )


async def close_for_role(
    session: AsyncSession,
    *,
    user_id: uuid.UUID,
    role_id: uuid.UUID,
    now: datetime | None = None,
) -> None:
    """Close the person's open connections to the apps whose default role this is."""
    role_name = await session.scalar(select(Role.name).where(Role.id == role_id))
    if not role_name:
        return
    keys = [app.key for app in all_apps() if app.default_role == role_name]
    if not keys:
        return
    await _close(
        session,
        AppConnection.user_id == user_id,
        AppConnection.app_key.in_(keys),
        now=now or utc_now(),
    )


async def close_all(
    session: AsyncSession, *, user_id: uuid.UUID, now: datetime | None = None
) -> None:
    """Close every open connection of the person (account deletion)."""
    await _close(session, AppConnection.user_id == user_id, now=now or utc_now())
