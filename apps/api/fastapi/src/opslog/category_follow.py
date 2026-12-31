"""Follow new entries in a category and its subcategories (#1875)."""

import uuid
from collections.abc import Sequence
from urllib.parse import quote, urlsplit

from sqlalchemy import and_, delete, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from src.auth import apps
from src.auth.config import auth_settings
from src.notifications import events
from src.notifications import service as notification_service
from src.organisations import grants
from src.organisations.models import OrganisationStatus, PlatformOrganisation
from src.utils.datetime import utc_now

from . import service, summary
from .messages import CATEGORY_ENTRY_TOPIC
from .models import OpsLogCategory, OpsLogCategoryFollower, OpsLogEntry

_LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1", "::1", "0.0.0.0"})


def register() -> None:
    events.register(
        events.EventDef(
            key=CATEGORY_ENTRY_TOPIC,
            label="New entry in a category I follow",
            description="New entries in a category you follow or its subcategories.",
            audience="Members who follow the category and can still read the log",
            title="New operations log entry",
            body="Open the log to read the new entry in a category you follow.",
            variables=(),
            receivers=events.ORGANISATION_MEMBERS,
            # No default roles: only followers who hold the read key are told.
            grouped=True,
        )
    )


async def is_following(
    session: AsyncSession, *, category_id: str, user_id: uuid.UUID
) -> bool:
    found = await session.scalar(
        select(OpsLogCategoryFollower.category_id).where(
            OpsLogCategoryFollower.category_id == category_id,
            OpsLogCategoryFollower.user_id == user_id,
        )
    )
    return found is not None


async def followed(
    session: AsyncSession, *, category_ids: Sequence[str], user_id: uuid.UUID
) -> set[str]:
    """The categories among these that the person follows directly."""
    if not category_ids:
        return set()
    return set(
        await session.scalars(
            select(OpsLogCategoryFollower.category_id).where(
                OpsLogCategoryFollower.category_id.in_(category_ids),
                OpsLogCategoryFollower.user_id == user_id,
            )
        )
    )


async def set_following(
    session: AsyncSession,
    *,
    organisation_id: str,
    category_id: str,
    user_id: uuid.UUID,
    following: bool,
) -> None:
    # Before any row lock: a deletion of this account that is running is waited for,
    # and a deleted account cannot start following (409).
    await grants.refuse_deleted_account(session, user_id)
    category = await service.get_category(
        session, organisation_id=organisation_id, category_id=category_id
    )
    if following:
        await session.execute(
            pg_insert(OpsLogCategoryFollower)
            .values(
                category_id=category.id,
                user_id=user_id,
                organisation_id=organisation_id,
                created_at=utc_now(),
            )
            .on_conflict_do_nothing()
        )
    else:
        await session.execute(
            delete(OpsLogCategoryFollower).where(
                OpsLogCategoryFollower.category_id == category.id,
                OpsLogCategoryFollower.user_id == user_id,
            )
        )
    await session.flush()


def _log_link(slug: str, log_id: str) -> str | None:
    """The log in the operations app. None when that app has no address a person can
    open: a process without ``OPS_APP_URL`` has the local default, which must never go
    into a notification outside local development (as in ``hr/notifications.py``)."""
    base = apps.get_app("ops").url
    host = urlsplit(base).hostname or ""
    if not host or (auth_settings.ENVIRONMENT != "local" and host in _LOCAL_HOSTS):
        return None
    return f"{base}/{quote(slug, safe='')}/log?log={quote(log_id, safe='')}"


async def notify_followers(
    session: AsyncSession, *, organisation_id: str, entry_id: str, category_id: str
) -> None:
    """Run after commit. Skip an entry that moved or became private meanwhile."""
    # The list filter covers three levels. Look up the same tree from the leaf.
    parent = aliased(OpsLogCategory)
    rows = await session.execute(
        select(
            OpsLogEntry.log_id,
            OpsLogEntry.author_id,
            OpsLogEntry.created_at,
            OpsLogCategory.parent_id,
            parent.parent_id,
            PlatformOrganisation.slug,
        )
        .join_from(
            OpsLogEntry, OpsLogCategory, OpsLogEntry.category_id == OpsLogCategory.id
        )
        .outerjoin(
            parent,
            and_(
                parent.id == OpsLogCategory.parent_id,
                parent.log_id == OpsLogEntry.log_id,
                parent.organisation_id == organisation_id,
            ),
        )
        .join(
            PlatformOrganisation,
            PlatformOrganisation.id == OpsLogEntry.organisation_id,
        )
        .where(
            OpsLogEntry.id == entry_id,
            OpsLogEntry.organisation_id == organisation_id,
            OpsLogEntry.category_id == category_id,
            OpsLogEntry.private.is_(False),
            OpsLogCategory.organisation_id == organisation_id,
            OpsLogCategory.log_id == OpsLogEntry.log_id,
            PlatformOrganisation.status == OrganisationStatus.ACTIVE.value,
        )
        # Two workers must not both start the first unread group.
        .with_for_update(of=OpsLogCategory, key_share=True)
    )
    row = rows.tuples().one_or_none()
    if row is None:
        return
    log_id, author_id, created_at, parent_id, grandparent_id, slug = row
    categories = [key for key in (category_id, parent_id, grandparent_id) if key]
    followers = (
        await session.scalars(
            select(OpsLogCategoryFollower.user_id)
            .where(
                OpsLogCategoryFollower.organisation_id == organisation_id,
                OpsLogCategoryFollower.category_id.in_(categories),
                OpsLogCategoryFollower.created_at <= created_at,
            )
            .distinct()
        )
    ).all()
    # A deletion that is running is waited for, and one that comes later waits for
    # this transaction, so a deleted account is never told. Account deletion takes
    # the account first and never locks a category row, so this order cannot cycle.
    await grants.hold_accounts(session, *followers)
    # Read at sending time: a follower who left or lost the read key is not told.
    recipients = await summary.members_who_can_read(
        session,
        organisation_id=organisation_id,
        user_ids=[user_id for user_id in followers if user_id != author_id],
    )
    if not recipients:
        return
    await notification_service.notify(
        session,
        event_key=CATEGORY_ENTRY_TOPIC,
        organisation_id=organisation_id,
        recipients=recipients,
        context={},
        link_path=_log_link(slug, log_id),
        entity_type="opslog_category",
        entity_id=category_id,
        group_key=category_id,
        dedupe_key=f"opslog.category_entry:{entry_id}",
        exclude=[author_id] if author_id else [],
        # Only followers are told: a role of the settings would reach people who
        # follow nothing, and perhaps without the read key.
        recipients_only=True,
    )
