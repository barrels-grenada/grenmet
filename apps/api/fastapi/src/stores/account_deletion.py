"""The step of the stores in account deletion (``Domain.account_deletion``).

A requisition stays with the stores and holds the account id only. The notices about it
can name the person, so they lose their words.
"""

from sqlalchemy import String, cast, literal, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.account_deletion import AccountDeletion
from src.notifications.named_people import about_records, forget_person

from .models import Requisition
from .notifications import ENTITY, NAME_THE_REQUESTER


async def on_account_deleted(session: AsyncSession, deletion: AccountDeletion) -> None:
    await forget_person(
        session,
        event_keys=NAME_THE_REQUESTER,
        about=about_records(
            select(literal(ENTITY), cast(Requisition.id, String)).where(
                Requisition.requester_user_id == deletion.user_id
            )
        ),
    )
