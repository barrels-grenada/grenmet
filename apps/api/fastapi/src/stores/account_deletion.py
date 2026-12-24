"""The step of the stores in account deletion (``Domain.account_deletion``).

A requisition and a budget request stay and hold the account id only. The notices about
them can name the person, so they lose their words. An organisation whose budget deputy is
deleted has none until it names one.
"""

from sqlalchemy import String, cast, delete, literal, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.account_deletion import AccountDeletion
from src.notifications.named_people import about_records, forget_person

from .models import BudgetDeputy, BudgetRequest, Requisition
from .notifications import (
    BUDGET_ENTITY,
    BUDGET_NAME_THE_REQUESTER,
    ENTITY,
    NAME_THE_REQUESTER,
)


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
    await forget_person(
        session,
        event_keys=BUDGET_NAME_THE_REQUESTER,
        about=about_records(
            select(literal(BUDGET_ENTITY), cast(BudgetRequest.id, String)).where(
                BudgetRequest.requester_user_id == deletion.user_id
            )
        ),
    )
    await session.execute(
        delete(BudgetDeputy)
        .where(BudgetDeputy.user_id == deletion.user_id)
        .execution_options(synchronize_session=False)
    )
