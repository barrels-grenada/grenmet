"""The signed-in member and the colleagues, for the screens."""

from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import shown_names
from src.organisations import grants, members
from src.organisations.dependencies import OrgContext
from src.pagination import PaginatedResponse, PaginationParams

from . import schemas


async def me(session: AsyncSession, org: OrgContext) -> schemas.PassMe:
    keys = await grants.effective_keys(session, membership=org.membership)
    return schemas.PassMe(
        user_id=org.user.id,
        can=sorted(key for key in keys if key.startswith("passes.")),
        name=shown_names.name_of(org.user),
        phone=org.user.contact_phone or org.user.phone_e164,
    )


async def colleagues(
    session: AsyncSession, org: OrgContext, paging: PaginationParams
) -> PaginatedResponse[schemas.PassColleague]:
    rows, count = await members.list_members_of(session, org.organisation_id, paging)
    return PaginatedResponse(
        data=[
            schemas.PassColleague(user_id=user.id, name=shown_names.name_of(user))
            for _, user in rows
        ],
        count=count,
        page=paging.page,
        size=paging.size,
    )
