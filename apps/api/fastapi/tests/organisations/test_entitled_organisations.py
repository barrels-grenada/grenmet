"""``service.list_entitled_organisations``: a product app's business picker."""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations import service
from src.organisations.models import (
    Membership,
    MembershipRole,
    MembershipStatus,
    OrganisationStatus,
)
from tests.factories import make_user
from tests.organisations.support import make_org

APP = "commerce"


async def test_lists_active_memberships_with_the_product_by_name(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    member = ((user, MembershipRole.MEMBER),)
    await make_org(db_async, "B shop", members=member, apps=(APP,))
    await make_org(
        db_async, "A shop", members=((user, MembershipRole.OWNER),), apps=(APP,)
    )
    await make_org(db_async, "Not mine", apps=(APP,))
    await make_org(db_async, "Without it", members=member, apps=("aviationmet",))
    switched_off = await make_org(db_async, "Off", members=member, apps=(APP,))
    await service.set_app_enabled(
        db_async, organisation_id=switched_off.id, app_key=APP, enabled=False
    )
    suspended = await make_org(db_async, "Suspended", members=member, apps=(APP,))
    suspended.status = OrganisationStatus.SUSPENDED.value
    left = await make_org(db_async, "Left", members=member, apps=(APP,))
    membership = (
        await db_async.execute(
            select(Membership).where(Membership.organisation_id == left.id)
        )
    ).scalar_one()
    membership.status = MembershipStatus.REMOVED.value
    await db_async.flush()

    rows = await service.list_entitled_organisations(db_async, user.id, app_key=APP)

    assert [(organisation.name, role) for organisation, role in rows] == [
        ("A shop", "owner"),
        ("B shop", "member"),
    ]
