"""Gather what each registered source says the caller may approve."""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.organisations.dependencies import OrgContext

from . import sources
from .schemas import PendingApprovalList, PendingApprovalPublic


async def _author_names(
    session: AsyncSession, ids: set[uuid.UUID]
) -> dict[uuid.UUID, str]:
    if not ids:
        return {}
    rows = await session.execute(
        select(User.id, User.first_name, User.last_name).where(User.id.in_(ids))
    )
    return {
        user_id: " ".join(part for part in (first, last) if part)
        for user_id, first, last in rows
    }


async def list_pending(
    session: AsyncSession, caller: OrgContext, *, limit: int
) -> PendingApprovalList:
    items = [
        item
        for source in sources.sources()
        for item in await source(session, caller, limit)
    ]
    items.sort(key=lambda item: (item.submitted_at, item.id), reverse=True)
    shown = items[:limit]
    names = await _author_names(session, {item.author_id for item in shown})
    return PendingApprovalList(
        data=[
            PendingApprovalPublic(
                kind=item.kind,
                id=item.id,
                title=item.title,
                author_name=names.get(item.author_id) or "Unknown",
                submitted_at=item.submitted_at,
                link_path=item.link_path,
            )
            for item in shown
        ],
        count=len(shown),
    )
