"""Who works here: rights of one member, and names beside account ids."""

from collections.abc import Iterable

from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import shown_names
from src.models import BaseModel
from src.organisations import grants, members
from src.organisations.dependencies import OrgContext
from src.pagination import PaginatedResponse, PaginationParams

from . import schemas as s

#: The name field of an answer and the account id it is the name of.
_NAME_OF = {
    "holder_member_name": "holder_user_id",
    "offered_to_name": "offered_to",
    "signed_out_by_name": "signed_out_by",
    "recorded_by_name": "recorded_by",
    "checked_by_name": "checked_by",
    "reported_by_name": "reported_by",
    "repaired_by_name": "repaired_by",
    "work_order_repaired_by_name": "work_order_repaired_by",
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


async def me(session: AsyncSession, org: OrgContext) -> s.FleetMe:
    keys = await grants.effective_keys(session, membership=org.membership)
    return s.FleetMe(
        user_id=org.user.id,
        can=sorted(key for key in keys if key.startswith("fleet.")),
    )


async def colleagues(
    session: AsyncSession, org: OrgContext, paging: PaginationParams
) -> PaginatedResponse[s.Colleague]:
    rows, count = await members.list_members_of(session, org.organisation_id, paging)
    return PaginatedResponse(
        data=[
            s.Colleague(user_id=user.id, name=shown_names.name_of(user))
            for _, user in rows
        ],
        count=count,
        page=paging.page,
        size=paging.size,
    )
