"""A holder of auth.access_reviews.decide needs a fresh step-up to REVOKE (#3424 B3).

``step_up.require_step_up_on_console`` skips anyone who is not a superuser, so the
revoke check must ask a key holder for the step-up itself. RETAIN needs none.
"""

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from src.auth import access, step_up
from src.auth.models import AccessReview, Role, User, UserRoleAssignment
from tests.auth.test_step_up import make_admin
from tests.auth.test_step_up import setup as setup  # autouse fixture
from tests.factories import make_role_with_permission, make_user

pytestmark = pytest.mark.real_step_up

KEY = "auth.access_reviews.decide"


async def _holder_and_assignment(db: AsyncSession, *, stepped_up: bool):
    holder = await make_admin(db, superuser=False, stepped_up=stepped_up)
    key_role, _ = await make_role_with_permission(db, KEY)
    await db.refresh(holder.user, ["roles"])
    holder.user.roles = [key_role]
    target_role, _ = await make_role_with_permission(db, "calendar.view")
    target = await make_user(db)
    assignment = UserRoleAssignment(
        organisation_id="gaa", user_id=target.id, role_id=target_role.id
    )
    db.add(assignment)
    await db.commit()
    holder.user = await db.scalar(
        select(User)
        .where(User.id == holder.user.id)
        .options(selectinload(User.roles).selectinload(Role.permissions))
        .execution_options(populate_existing=True)
    )
    return holder, assignment


async def _review(db: AsyncSession, holder, assignment, decision: str):
    return await access.review(
        db,
        holder.user,
        assignment.id,
        access.ReviewInput(decision=decision, reason="Reviewed with the duty lead"),
        token=holder.headers["Authorization"][7:],
    )


async def test_a_holder_revoking_without_step_up_is_refused(
    db_async: AsyncSession,
) -> None:
    holder, assignment = await _holder_and_assignment(db_async, stepped_up=False)
    with pytest.raises(step_up.StepUpRequiredError) as caught:
        await _review(db_async, holder, assignment, "REVOKE")
    assert caught.value.extra == {"code": "step_up_required"}
    assert await db_async.get(UserRoleAssignment, assignment.id) is not None


async def test_a_holder_revoking_with_a_fresh_step_up_succeeds(
    db_async: AsyncSession,
) -> None:
    holder, assignment = await _holder_and_assignment(db_async, stepped_up=True)
    await _review(db_async, holder, assignment, "REVOKE")
    assert await db_async.get(UserRoleAssignment, assignment.id) is None
    assert (await db_async.execute(select(AccessReview))).scalars().one()


async def test_a_holder_retaining_needs_no_step_up(db_async: AsyncSession) -> None:
    holder, assignment = await _holder_and_assignment(db_async, stepped_up=False)
    await _review(db_async, holder, assignment, "RETAIN")
    assert await db_async.get(UserRoleAssignment, assignment.id) is not None
