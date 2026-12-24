"""An organisation whose budget deputy is deleted has none until it names one."""

from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.account_deletion import AccountDeletion

from .models import BudgetDeputy


async def on_account_deleted(session: AsyncSession, deletion: AccountDeletion) -> None:
    await session.execute(
        delete(BudgetDeputy)
        .where(BudgetDeputy.user_id == deletion.user_id)
        .execution_options(synchronize_session=False)
    )
