"""Names beside account ids, for the screens."""

from collections.abc import Iterable

from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import shown_names
from src.models import BaseModel

#: The name field of an answer and the account id it is the name of.
_NAME_OF = {
    "assignee_name": "assignee_user_id",
    "started_by_name": "started_by",
    "finished_by_name": "finished_by",
    "answered_by_name": "answered_by",
    "created_by_name": "created_by",
    "raised_by_name": "raised_by",
    "closed_by_name": "closed_by",
    "work_order_repaired_by_name": "work_order_repaired_by",
    "work_order_assigned_to_name": "work_order_assigned_to",
}


async def fill_names(session: AsyncSession, rows: Iterable[BaseModel]) -> None:
    """Fill every name field of ``rows``; an account without a name to show has none."""
    fields = [
        (row, name, getattr(row, user_id))
        for row in rows
        for name, user_id in _NAME_OF.items()
        if name in type(row).model_fields
    ]
    names = await shown_names.names_of(
        session, {user_id for _, _, user_id in fields if user_id is not None}
    )
    for row, name, user_id in fields:
        setattr(row, name, names.get(user_id))
