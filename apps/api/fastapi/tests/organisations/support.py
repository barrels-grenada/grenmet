from datetime import timedelta

from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.config import auth_settings
from src.auth.models import User
from src.auth.utils import create_access_token
from src.organisations import service, transitions
from src.organisations.models import (
    MembershipRole,
    OrganisationKind,
    PlatformOrganisation,
)
from src.utils.datetime import utc_now


def headers_for(user: User, organisation_id: str | None = None) -> dict[str, str]:
    token = create_access_token(
        user.id,
        expires_delta=timedelta(minutes=auth_settings.ACCESS_TOKEN_EXPIRE_MINUTES),
    )
    headers = {"Authorization": f"Bearer {token}"}
    if organisation_id is not None:
        headers["X-Barrels-Organisation"] = organisation_id
    return headers


async def make_org(
    session: AsyncSession,
    name: str,
    *,
    members: tuple[tuple[User, MembershipRole], ...] = (),
    apps: tuple[str, ...] = (),
    verified: bool = False,
) -> PlatformOrganisation:
    """An active organisation with members and enabled entitlements (``apps``)."""
    organisation = await service.create_organisation(
        session, name=name, kind=OrganisationKind.BUSINESS
    )
    for user, role in members:
        await service.add_member(
            session, organisation_id=organisation.id, user_id=user.id, role=role
        )
    for app_key in apps:
        await service.set_app_enabled(
            session, organisation_id=organisation.id, app_key=app_key, enabled=True
        )
    if verified:
        transitions.move_verification(organisation, "approve", at=utc_now())
    await session.commit()
    return organisation
