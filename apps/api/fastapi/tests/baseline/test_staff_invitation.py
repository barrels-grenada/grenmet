"""The link in the Add staff email: it explains, and it opens nothing (step 5)."""

from datetime import timedelta
from urllib.parse import parse_qs, urlparse

import pytest
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import RoleAssignmentScope, User
from src.auth.modern_models import AuthChallenge
from src.auth.utils import create_access_token
from src.hr.models import Grade
from src.notifications.models import OutboundEmail
from src.staff.models import EmploymentStatus
from src.staff.service import employment_for
from src.utils.datetime import utc_now
from tests.factories import (
    assign_role,
    make_department,
    make_role_with_permission,
    make_user,
)

ADD = "/api/v1/hr/org/staff"
READ = "/api/v1/auth/onboarding/staff-invitation"
DEPT = "dept_invited"
GRADE = "GRADE_INVITED"
EMAIL = "kim@example.com"
KEYS = (
    "hr.employment.manage",
    "user.accounts.create",
    "user.roles.assign",
    "hr.setup.manage",
    "hr.staff.approve_registration",
)


def _headers(user: User) -> dict[str, str]:
    token = create_access_token(user.id, expires_delta=timedelta(minutes=5))
    return {"Authorization": f"Bearer {token}"}


async def _admin(db: AsyncSession) -> User:
    await make_department(db, DEPT)
    for grade, label in ((GRADE, "Shift supervisor"), (f"{GRADE}2", "Manager")):
        if not await db.get(Grade, grade):
            db.add(Grade(id=grade, department_id=DEPT, code=grade, label=label, rank=1))
    await make_role_with_permission(db, "profile.read", role_name="staff")
    admin = await make_user(db)
    role, _ = await make_role_with_permission(db, *KEYS)
    await assign_role(
        db, user=admin, role=role, scope=RoleAssignmentScope.ALL, organisation_id="gaa"
    )
    await db.commit()
    return admin


async def _add(client: AsyncClient, admin: User, grade: str = GRADE) -> None:
    response = await client.post(
        ADD,
        json={"email": EMAIL, "department_id": DEPT, "grade_id": grade},
        headers=_headers(admin),
    )
    assert response.status_code == 200, response.text


async def _mails(db: AsyncSession) -> list[OutboundEmail]:
    return list(
        await db.scalars(
            select(OutboundEmail)
            .where(OutboundEmail.to_email == EMAIL)
            .order_by(OutboundEmail.created_at)
        )
    )


async def _token(db: AsyncSession) -> str:
    [mail] = await _mails(db)
    url = urlparse(mail.props["primary"]["url"])
    assert url.path == "/invited"
    # In the fragment only: a query string would reach logs and other sites.
    assert url.query == ""
    return parse_qs(url.fragment)["token"][0]


async def _kim(db: AsyncSession) -> User:
    kim = await db.scalar(select(User).where(User.email == EMAIL))
    assert kim is not None
    return kim


@pytest.mark.asyncio
async def test_a_new_person_is_told_who_added_them_and_where(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    admin = await _admin(db_async)
    await _add(async_client, admin)
    [mail] = await _mails(db_async)
    assert admin.full_name in mail.subject

    for _ in range(2):  # reading does not spend it
        response = await async_client.post(READ, json={"token": await _token(db_async)})
        assert response.status_code == 200, response.text
        assert response.headers["cache-control"] == "no-store"
        body = response.json()
        assert body["organisation_name"] in mail.subject
        assert body["job"] == "Shift supervisor"
        assert body["invited_by"] == admin.full_name
        assert body["email"] == EMAIL
        assert set(body) == {
            "organisation_name",
            "department_name",
            "job",
            "invited_by",
            "email",
        }


@pytest.mark.asyncio
async def test_the_link_signs_nobody_in_and_proves_no_mailbox(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _add(async_client, await _admin(db_async))
    token = await _token(db_async)
    read = await async_client.post(READ, json={"token": token})
    assert "set-cookie" not in read.headers

    refused = await async_client.post(
        "/api/v1/auth/onboarding/activate",
        json={"token": token, "new_password": "correct horse battery staple"},
    )

    assert refused.status_code == 400
    kim = await _kim(db_async)
    await db_async.refresh(kim)
    assert kim.email_verified_at is None


@pytest.mark.asyncio
async def test_the_token_itself_is_not_stored(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _add(async_client, await _admin(db_async))
    token = await _token(db_async)
    found = await db_async.scalar(
        select(func.count())
        .select_from(AuthChallenge)
        .where(AuthChallenge.token_hash == token)
    )
    assert found == 0


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "ended", ["made up", "too old", "account closed", "new address", "left the job"]
)
async def test_an_ended_invitation_always_gives_the_same_answer(
    async_client: AsyncClient, db_async: AsyncSession, ended: str
) -> None:
    await _add(async_client, await _admin(db_async))
    token = await _token(db_async)
    kim = await _kim(db_async)
    if ended == "made up":
        token = "x" * 64
    elif ended == "too old":
        challenge = await db_async.scalar(
            select(AuthChallenge).where(AuthChallenge.user_id == kim.id)
        )
        assert challenge is not None
        assert challenge.expires_at > utc_now() + timedelta(days=6)
        challenge.expires_at = utc_now() - timedelta(minutes=1)
    elif ended == "account closed":
        kim.is_active = False
    elif ended == "new address":
        kim.email = "kim.new@example.com"
    else:
        employment = await employment_for(db_async, kim.id)
        assert employment is not None
        employment.status = EmploymentStatus.TERMINATED
    await db_async.commit()

    response = await async_client.post(READ, json={"token": token})

    assert response.status_code == 400
    assert response.json()["detail"] == (
        "This invitation has ended. Sign in with your email address as usual."
    )


@pytest.mark.asyncio
async def test_a_later_change_sends_the_plain_notice_not_a_second_invitation(
    async_client: AsyncClient, db_async: AsyncSession
) -> None:
    await _admin(db_async)
    admin = await make_user(db_async, superuser=True)
    await _add(async_client, admin)
    await _add(async_client, admin, grade=f"{GRADE}2")

    first, second = await _mails(db_async)

    assert first.props["primary"]
    assert second.props["primary"] is None
