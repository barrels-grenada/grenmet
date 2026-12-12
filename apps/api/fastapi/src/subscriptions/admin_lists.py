"""Admin-zone read of the mailing lists and who signed up to each (#2646).

Read only. Counts and paging run in SQL. Every read of a list's people writes an
audit entry (ids and counts only, never an address), as the People page does.
Unsubscribed rows never carry an address: unsubscribing nulls it, and the
response nulls it again so a legacy row cannot leak one.
"""

import uuid
from typing import Literal, cast

from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit import service as audit_service
from src.organisations.models import PublicSite

from . import list_hooks
from .constants import MAILING_LISTS
from .exceptions import MailingListNotFoundError
from .models import ListSubscription, SubscriptionStatus
from .schemas import AdminListSubscriber, AdminMailingList

AUDIT_ENTITY = "subscriptions"
SubscriberStatus = Literal["pending", "confirmed", "unsubscribed"]


async def _site_lists(session: AsyncSession) -> dict[str, str]:
    rows = await session.execute(
        select(PublicSite.key, PublicSite.name).where(
            PublicSite.accepts_subscriptions.is_(True)
        )
    )
    return dict(rows.tuples().all())


def _name(key: str, sites: dict[str, str]) -> str:
    known = MAILING_LISTS.get(key)
    if known is not None:
        return known.name
    return list_hooks.launched_name(key) or sites.get(key) or key


async def list_lists(session: AsyncSession) -> list[AdminMailingList]:
    """Every list: code lists, sites that take sign-ups and any key with rows.
    Empty lists are included with zero counts."""
    status = ListSubscription.status
    counts = await session.execute(
        select(
            ListSubscription.list_key,
            func.count(case((status == SubscriptionStatus.PENDING.value, 1))),
            func.count(case((status == SubscriptionStatus.CONFIRMED.value, 1))),
            func.count(case((status == SubscriptionStatus.UNSUBSCRIBED.value, 1))),
        ).group_by(ListSubscription.list_key)
    )
    by_key = {key: (p, c, u) for key, p, c, u in counts.all()}
    sites = await _site_lists(session)
    keys = set(MAILING_LISTS) | set(sites) | set(by_key)
    lists = [
        AdminMailingList(
            list_key=key,
            name=_name(key, sites),
            pending=by_key.get(key, (0, 0, 0))[0],
            confirmed=by_key.get(key, (0, 0, 0))[1],
            unsubscribed=by_key.get(key, (0, 0, 0))[2],
        )
        for key in keys
    ]
    return sorted(lists, key=lambda item: (item.name.lower(), item.list_key))


async def get_list(session: AsyncSession, list_key: str) -> AdminMailingList:
    for item in await list_lists(session):
        if item.list_key == list_key:
            return item
    raise MailingListNotFoundError()


async def list_subscribers(
    session: AsyncSession,
    actor_id: uuid.UUID,
    *,
    list_key: str,
    status: SubscriberStatus | None,
    skip: int,
    limit: int,
) -> tuple[list[AdminListSubscriber], int]:
    """One list's sign-ups, newest first. Without a status filter only pending and
    confirmed rows are returned. Audited as ``mailing_list_read``."""
    await get_list(session, list_key)
    wanted = (
        [status]
        if status is not None
        else [SubscriptionStatus.PENDING.value, SubscriptionStatus.CONFIRMED.value]
    )
    base = select(ListSubscription).where(
        ListSubscription.list_key == list_key, ListSubscription.status.in_(wanted)
    )
    total = await session.scalar(select(func.count()).select_from(base.subquery())) or 0
    rows = (
        await session.scalars(
            base.order_by(ListSubscription.requested_at.desc(), ListSubscription.id)
            .offset(skip)
            .limit(limit)
        )
    ).all()
    subscribers = [
        AdminListSubscriber(
            id=row.id,
            email=None
            if row.status == SubscriptionStatus.UNSUBSCRIBED.value
            else row.email,
            status=cast(SubscriberStatus, row.status),
            requested_at=row.requested_at,
            confirmed_at=row.confirmed_at,
            unsubscribed_at=row.unsubscribed_at,
        )
        for row in rows
    ]
    audit_service.set_actor(session, actor_id)
    await audit_service.record_change(
        session,
        entity_type=AUDIT_ENTITY,
        entity_id=list_key,
        record_type="mailing_list",
        record_id=list_key,
        action="mailing_list_read",
        changes={
            "returned": (None, len(subscribers)),
            "status": (None, status or "pending,confirmed"),
        },
    )
    await session.commit()
    return subscribers, total
