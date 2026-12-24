"""The step of the stores in account deletion (``Domain.account_deletion``).

A requisition stays with the stores and holds the account id only. The notice that asked
the approvers to look at it names the person, so it loses its words.
"""

from sqlalchemy import String, cast, literal, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.account_deletion import AccountDeletion
from src.notifications.named_people import forget_person

from .models import Requisition
from .notifications import ENTITY, SUBMITTED


async def on_account_deleted(session: AsyncSession, deletion: AccountDeletion) -> None:
    await forget_person(
        session,
        event_keys=(SUBMITTED,),
        records=select(literal(ENTITY), cast(Requisition.id, String)).where(
            Requisition.requester_user_id == deletion.user_id
        ),
    )
