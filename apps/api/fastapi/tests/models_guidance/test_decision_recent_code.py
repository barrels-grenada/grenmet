"""Approving a GMS Pro access request asks a superuser for a recent code (ADR-0070).

Approval switches an app on for an organisation, like ``PUT /organisations/{id}/apps/{key}``.
A rejection gives nothing, so it asks for none. A reviewer who is not a superuser is never
asked (section 6).
"""

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.organisations.models import MembershipRole
from tests.auth.test_staff_actions_recent_code import STALE, _superuser_headers
from tests.auth.test_step_up import _needs_step_up, make_admin
from tests.auth.test_step_up import setup as setup
from tests.events.roles import user_with_role
from tests.organisations.support import headers_for, make_org

from .test_access import app_headers

pytestmark = pytest.mark.real_step_up

REQUESTS = "/api/v1/models/access-requests"


class Asked:
    """An organisation waiting for an answer."""

    def __init__(
        self, client: httpx.AsyncClient, request_id: str, headers: dict[str, str]
    ) -> None:
        self.client = client
        self.request_id = request_id
        self.url = f"{REQUESTS}/{request_id}/decision"
        self.headers = headers

    async def decide(self, decision: str, headers: dict[str, str]) -> httpx.Response:
        return await self.client.post(
            self.url, json={"decision": decision}, headers=headers
        )

    async def entitled(self) -> bool:
        access = await self.client.get("/api/v1/models/access", headers=self.headers)
        return access.json()["entitled"]


@pytest.fixture
async def asked(async_client: httpx.AsyncClient, db_async: AsyncSession) -> Asked:
    owner = await user_with_role(db_async, "gmsdash-member")
    org = await make_org(db_async, "Client", members=((owner, MembershipRole.OWNER),))
    headers = app_headers(owner, org.id)
    created = await async_client.post(REQUESTS, json={}, headers=headers)
    assert created.status_code == 201, created.text
    return Asked(async_client, created.json()["id"], headers)


@pytest.mark.parametrize("kind", STALE)
async def test_approval_needs_a_recent_code_and_changes_nothing_without(
    asked: Asked, db_async: AsyncSession, kind: str
) -> None:
    headers = await _superuser_headers(db_async, kind)
    response = await asked.decide("approve", headers)
    assert _needs_step_up(response), response.text
    assert await asked.entitled() is False
    waiting = await asked.client.get(
        REQUESTS, params={"status": "pending"}, headers=headers
    )
    assert waiting.status_code == 200, waiting.text
    assert [row["id"] for row in waiting.json()] == [asked.request_id]


@pytest.mark.parametrize("kind", ["gaa-admin", "barrels-admin"])
async def test_approval_goes_through_after_the_code(
    asked: Asked, db_async: AsyncSession, kind: str
) -> None:
    admin = await make_admin(db_async, app_name=kind, stepped_up=True)
    response = await asked.decide("approve", admin.headers)
    assert response.status_code == 200, response.text
    assert await asked.entitled() is True


async def test_a_rejection_asks_for_no_code(
    asked: Asked, db_async: AsyncSession
) -> None:
    admin = await make_admin(db_async, app_name="gaa-admin")
    response = await asked.decide("reject", admin.headers)
    assert response.status_code == 200, response.text
    assert await asked.entitled() is False


async def test_a_reviewer_who_is_not_a_superuser_is_not_asked(
    asked: Asked, db_async: AsyncSession
) -> None:
    reviewer = await user_with_role(db_async, "gmsdash-operator")
    response = await asked.decide("approve", headers_for(reviewer))
    assert response.status_code == 200, response.text
    assert await asked.entitled() is True


async def test_someone_without_the_permission_is_refused_not_asked(
    asked: Asked, db_async: AsyncSession
) -> None:
    other = await user_with_role(db_async, "gmsdash-member")
    response = await asked.decide("approve", headers_for(other))
    assert response.status_code == 403, response.text
    assert not _needs_step_up(response)
    assert await asked.entitled() is False


async def test_a_superuser_without_two_step_sign_in_is_told_what_to_do(
    asked: Asked, db_async: AsyncSession
) -> None:
    """Asking for a code would be a dead end: they have none, or have not used it."""
    admin = await make_admin(db_async, app_name="gaa-admin", mfa=False)
    not_used = await asked.decide("approve", admin.headers)
    admin.user.totp_enabled = False
    admin.user.totp_secret = None
    await db_async.commit()
    none_yet = await asked.decide("approve", admin.headers)
    for response, first_words in (
        (not_used, "Sign in again with your authenticator"),
        (none_yet, "Set up two-step verification"),
    ):
        assert response.status_code == 403, response.text
        assert not _needs_step_up(response)
        assert response.json()["detail"].startswith(first_words), response.text
    assert await asked.entitled() is False
