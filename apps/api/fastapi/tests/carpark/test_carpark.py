"""Barrels Parking: who may open it, and who may not."""

from datetime import timedelta

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import apps
from src.auth.config import auth_settings
from src.auth.models import User
from src.auth.utils import create_access_token
from src.organisations.models import MembershipRole
from tests.events.roles import user_with_role
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

ORGANISATIONS = "/api/v1/carpark/me/organisations"
OVERVIEW = "/api/v1/carpark/org/overview"


def app_headers(user: User, app: str, organisation_id: str | None = None):
    token = create_access_token(
        user.id, timedelta(minutes=auth_settings.ACCESS_TOKEN_EXPIRE_MINUTES), app=app
    )
    headers = {"Authorization": f"Bearer {token}"}
    if organisation_id is not None:
        headers["X-Barrels-Organisation"] = organisation_id
    return headers


def test_the_app_is_a_public_client_nobody_can_join_alone() -> None:
    app = apps.get_app("carpark")
    assert app.public_client is True
    assert app.self_signup is False
    assert app.methods == frozenset()
    assert app.default_role == "carpark-member"


async def test_an_app_session_lists_only_organisations_with_the_product(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await user_with_role(db_async, "carpark-member")
    owner = ((user, MembershipRole.OWNER),)
    ours = await make_org(db_async, "With it", members=owner, apps=("carpark",))
    await make_org(db_async, "Without it", members=owner)
    await make_org(db_async, "Somebody else", apps=("carpark",))

    response = await async_client.get(
        ORGANISATIONS, headers=app_headers(user, "carpark")
    )

    assert response.status_code == 200, response.text
    assert response.json() == [{"id": ours.id, "name": "With it", "role": "owner"}]


async def test_an_owner_reads_the_overview_from_the_app_and_the_account(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await user_with_role(db_async, "carpark-member")
    org = await make_org(
        db_async,
        "With it",
        members=((user, MembershipRole.OWNER),),
        apps=("carpark",),
    )
    for headers in (app_headers(user, "carpark", org.id), headers_for(user, org.id)):
        response = await async_client.get(OVERVIEW, headers=headers)
        assert response.status_code == 200, response.text
        assert response.json() == {
            "organisation_id": org.id,
            "organisation_name": "With it",
        }


async def test_everybody_else_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    owner = await user_with_role(db_async, "carpark-member")
    member = await make_user(db_async)
    outsider = await make_user(db_async)
    with_it = await make_org(
        db_async,
        "With it",
        members=((owner, MembershipRole.OWNER), (member, MembershipRole.MEMBER)),
        apps=("carpark",),
    )
    without = await make_org(
        db_async, "Without it", members=((owner, MembershipRole.OWNER),)
    )

    async def status(headers: dict[str, str]) -> int:
        return (await async_client.get(OVERVIEW, headers=headers)).status_code

    assert await status({}) == 401
    for headers in ({}, app_headers(owner, "salesbus")):
        response = await async_client.get(ORGANISATIONS, headers=headers)
        assert response.status_code == 401
    # Another app's session, even for the owner.
    assert await status(app_headers(owner, "salesbus", with_it.id)) == 401
    # An outsider does not learn that the organisation exists.
    assert await status(headers_for(outsider, with_it.id)) == 404
    # A member with no role for the product, and an organisation without it.
    assert await status(headers_for(member, with_it.id)) == 403
    assert await status(headers_for(owner, without.id)) == 403
