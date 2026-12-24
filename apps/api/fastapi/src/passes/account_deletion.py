"""Retire the credential and unlink its holder in the account transaction."""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.account_deletion import AccountDeletion

from . import service
from .models import AccessPass, PassStatus
from .transitions import move_pass


async def on_account_deleted(session: AsyncSession, deletion: AccountDeletion) -> None:
    rows = await session.scalars(
        select(AccessPass)
        .where(AccessPass.applicant_id == deletion.user_id)
        .order_by(AccessPass.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    for row in rows:
        if row.status == PassStatus.ISSUED:
            move_pass(row, PassStatus.REVOKED)
            await service.post_alert(session, row)
        # Keep the number reserved. No lookup or decision includes an unlinked row.
        row.applicant_id = None
        row.applicant_name = None
        row.company = None
        row.phone = None
        row.note = None
        row.reason = None
        row.conditions_version = None
    await session.flush()
