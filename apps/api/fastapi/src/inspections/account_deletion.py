"""Plans and findings lose a deleted assignee, and signed inspections the typed name."""

from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.account_deletion import AccountDeletion

from .models import Finding, Inspection, Plan


async def on_account_deleted(session: AsyncSession, deletion: AccountDeletion) -> None:
    await session.execute(
        update(Plan)
        .where(Plan.assignee_user_id == deletion.user_id)
        .values(assignee_user_id=None)
        .execution_options(synchronize_session=False)
    )
    await session.execute(
        update(Finding)
        .where(Finding.work_order_assigned_to == deletion.user_id)
        .values(work_order_assigned_to=None)
        .execution_options(synchronize_session=False)
    )
    # ``finished_by`` stays: who signed is still the (anonymised) account.
    await session.execute(
        update(Inspection)
        .where(
            Inspection.finished_by == deletion.user_id,
            Inspection.signature_name.is_not(None),
        )
        .values(signature_name=None)
        .execution_options(synchronize_session=False)
    )
