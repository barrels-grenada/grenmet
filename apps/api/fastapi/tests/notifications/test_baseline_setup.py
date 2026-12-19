"""Audience roles Add Staff keeps at their scope (#4255)."""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import Role
from src.notifications.baseline_setup import audience_role_ids
from src.notifications.models import NotificationSetting
from tests.factories import make_role_with_permission


async def test_a_saved_setting_bounds_its_roles_but_never_cap_admin(
    db_async: AsyncSession,
) -> None:
    """The settings screens save the locked default recipients back, so a saved
    row can name cap-admin; its holders must still get CAP access at ALL scope."""
    audience, _ = await make_role_with_permission(db_async, "cap.alert.approve")
    other, _ = await make_role_with_permission(db_async, "cap.alert.read")
    cap_admin = await db_async.scalar(select(Role).where(Role.name == "cap-admin"))
    if cap_admin is None:
        cap_admin, _ = await make_role_with_permission(
            db_async, "cap.alert.publish", role_name="cap-admin"
        )
    db_async.add(
        NotificationSetting(
            organisation_id="gaa",
            event_key="baseline.setup.saved",
            recipient_roles=[audience.name, "cap-admin"],
        )
    )
    await db_async.flush()

    blocked = await audience_role_ids(db_async, [audience, other, cap_admin])

    assert blocked == {audience.id}
