"""The signed-in member, for the screens."""

from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import shown_names
from src.organisations import grants
from src.organisations.dependencies import OrgContext

from . import schemas


async def me(session: AsyncSession, org: OrgContext) -> schemas.TenancyMe:
    keys = await grants.effective_keys(session, membership=org.membership)
    return schemas.TenancyMe(
        user_id=org.user.id,
        can=sorted(key for key in keys if key.startswith("tenancies.")),
        name=shown_names.name_of(org.user),
    )
