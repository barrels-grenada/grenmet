"""The account owns no profile here. Keep the outstanding custody record."""

from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.account_deletion import AccountDeletion


async def on_account_deleted(
    _session: AsyncSession, _deletion: AccountDeletion
) -> None:
    # Account holders have only an opaque id. Names and companies belong
    # exclusively to contractors. Membership removal makes 'left' true.
    return None
