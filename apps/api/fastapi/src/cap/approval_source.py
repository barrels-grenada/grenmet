"""CAP's part of the approvals inbox (#4445): alerts submitted for approval.

Installed by ``register()`` from the manifest's ``registrations``, so ``approvals``
imports no product code (``src/approvals/sources.py``). Listed only for a caller
who holds cap.alert.approve and cap.alert.read. CAP lets an author approve their own alert
(ADR-0023); the inbox still leaves a caller's own alerts out, because it lists
work that waits for someone else.
"""

from typing import TYPE_CHECKING

from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.approvals import sources
from src.approvals.sources import ApprovalKind, PendingApproval

from .models import CapAlert, CapAuditEvent, CapInfo, CapLifecycleState

if TYPE_CHECKING:
    from src.organisations.dependencies import OrgContext

APPROVE = "cap.alert.approve"
READ = "cap.alert.read"
ALERT_PATH = "/cap/admin"


async def pending(
    session: AsyncSession, caller: OrgContext, limit: int
) -> list[PendingApproval]:
    # Imported here: registration runs while src.database loads.
    from src.auth.policy import has_permission

    if not (
        has_permission(current_user=caller.user, permission_key=APPROVE)
        and has_permission(current_user=caller.user, permission_key=READ)
    ):
        return []
    headline = (
        select(CapInfo.headline)
        .where(CapInfo.alert_id == CapAlert.id)
        .order_by(CapInfo.created_at, CapInfo.id)
        .limit(1)
        .scalar_subquery()
    )
    rows = await session.execute(
        select(
            CapAlert.id,
            CapAlert.identifier,
            CapAlert.created_by_user_id,
            CapAlert.submitted_at,
            CapAlert.updated_at,
            headline,
        )
        .where(
            CapAlert.lifecycle_state == CapLifecycleState.SUBMITTED,
            CapAlert.created_by_user_id != caller.user.id,
            # Nor one the caller edited: an editor is an author too.
            ~exists().where(
                CapAuditEvent.alert_id == CapAlert.id,
                CapAuditEvent.action == "update",
                CapAuditEvent.actor_user_id == caller.user.id,
            ),
        )
        .order_by(CapAlert.submitted_at.desc().nulls_last(), CapAlert.id.desc())
        .limit(limit)
    )
    return [
        PendingApproval(
            kind=ApprovalKind.CAP_ALERT,
            id=str(alert_id),
            title=title or identifier,
            author_id=author_id,
            submitted_at=submitted_at or updated_at,
            link_path=f"{ALERT_PATH}/{alert_id}",
        )
        for alert_id, identifier, author_id, submitted_at, updated_at, title in rows
    ]


def register() -> None:
    sources.register_source(pending)
