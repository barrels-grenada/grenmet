"""rewards_social's step in account deletion (``Domain.account_deletion``).

The leaderboard alias is a public name: a person who opted in is shown on the board
by it, so it must not outlive the account. The opt-in rows are deleted (not
withdrawn), which removes the alias with them; the board query reads only active
rows. Gifts and challenge progress hold account ids only and stay with the anonymous
account.

A Core statement: the module has no audit listener on this table, and the step
flushes and never commits.
"""

from sqlalchemy import delete
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.account_deletion import AccountDeletion

from .models import LeaderboardOptIn


async def on_account_deleted(session: AsyncSession, deletion: AccountDeletion) -> None:
    await session.execute(
        delete(LeaderboardOptIn).where(LeaderboardOptIn.user_id == deletion.user_id)
    )
