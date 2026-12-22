"""Gather what each registered source says the caller may approve."""

from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import shown_names
from src.organisations.dependencies import OrgContext

from . import sources
from .schemas import PendingApprovalList, PendingApprovalPublic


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
    names = await shown_names.names_of(session, {item.author_id for item in shown})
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
