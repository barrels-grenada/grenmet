"""The contact key stands alone: owners and administrators hold it only by a grant, and
only an owner with two-step sign-in gives it, never to themselves (#1878)."""

from typing import Any

import httpx
import pytest
from cryptography.fernet import Fernet
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import service as auth_service
from src.auth import totp
from src.auth.config import auth_settings
from src.auth.models import User
from src.cases import report_public_router
from src.cases.hazard_models import PublicReport
from src.organisations import service as organisation_service
from src.organisations.models import Membership, MembershipRole
from src.utils.datetime import utc_now
from tests.cases.hazard_support import Crew, make_crew
from tests.cases.test_cases_safety import _grant
from tests.cases.test_public_reports import good, open_place, send
from tests.cases.test_report_sorting import member
from tests.factories import make_user
from tests.organisations.support import headers_for

pytestmark = pytest.mark.asyncio

ORG = "/api/v1/organisations"


@pytest.fixture(autouse=True)
def no_turnstile(monkeypatch: pytest.MonkeyPatch) -> None:
    async def fake(*_a: Any, **_k: Any) -> None:
        return None

    monkeypatch.setattr(report_public_router, "require_turnstile", fake)


@pytest.fixture(autouse=True)
def totp_keys(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )


async def two_step_headers(db: AsyncSession, crew: Crew, user: User) -> dict[str, str]:
    """The user's headers with an enrolled authenticator and a session that passed it."""
    user.totp_secret = totp.encrypt_secret(totp.generate_secret())
    user.totp_enabled = True
    await db.commit()
    stored, _ = await auth_service.create_session(
        session=db,
        user=user,
        app_name=None,
        enforce_approval=False,
        mfa_verified_at=utc_now(),
    )
    token, _ = auth_service.issue_access_token_for_user(user=user, db_session=stored)
    return {"Authorization": f"Bearer {token}", "X-Barrels-Organisation": crew.org_id}


async def membership_id(db: AsyncSession, crew: Crew, user: User) -> str:
    return str(
        await db.scalar(
            select(Membership.id).where(
                Membership.organisation_id == crew.org_id,
                Membership.user_id == user.id,
            )
        )
    )


@pytest.fixture
async def world(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> tuple[Crew, str, User, dict[str, str]]:
    crew = await make_crew(db_async)
    admin = await make_user(db_async)
    await organisation_service.add_member(
        db_async,
        organisation_id=crew.org_id,
        user_id=admin.id,
        role=MembershipRole.ADMIN,
    )
    await organisation_service.set_app_enabled(
        db_async, organisation_id=crew.org_id, app_key="events", enabled=True
    )
    await db_async.commit()
    code = await open_place(async_client, crew)
    sent = await send(async_client, code, good())
    assert sent.status_code == 202
    report_id = str(
        await db_async.scalar(
            select(PublicReport.id).where(PublicReport.organisation_id == crew.org_id)
        )
    )
    return crew, report_id, admin, headers_for(admin, crew.org_id)


async def contact(
    client: httpx.AsyncClient, report_id: str, headers: dict[str, str]
) -> httpx.Response:
    return await client.get(
        f"/api/v1/cases/org/safety/reports/{report_id}/contact", headers=headers
    )


async def give(
    client: httpx.AsyncClient,
    db: AsyncSession,
    crew: Crew,
    giver_headers: dict[str, str],
    target: User,
) -> httpx.Response:
    return await client.post(
        f"{ORG}/org/members/{await membership_id(db, crew, target)}/grants",
        headers=giver_headers,
        json={"role_key": "safety-report-contacts"},
    )


async def test_owner_and_administrator_are_refused_at_the_contact_without_a_grant(
    async_client: httpx.AsyncClient,
    world: tuple[Crew, str, User, dict[str, str]],
) -> None:
    crew, report_id, _admin, admin_headers = world
    assert (
        await contact(async_client, report_id, crew.h(crew.owner))
    ).status_code == 403
    assert (await contact(async_client, report_id, admin_headers)).status_code == 403


async def test_an_owner_with_two_step_gives_it_to_a_colleague_who_then_reads_it(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: tuple[Crew, str, User, dict[str, str]],
) -> None:
    crew, report_id, _admin, _ = world
    colleague = await member(db_async, crew)
    owner_headers = await two_step_headers(db_async, crew, crew.owner)
    given = await give(async_client, db_async, crew, owner_headers, colleague)
    assert given.status_code == 201, given.text
    got = await contact(async_client, report_id, crew.h(colleague))
    assert got.status_code == 200, got.text
    assert got.json() == {"name": "Test Person", "contact": "person@example.com"}
    # The owner still does not read it by being the owner.
    assert (await contact(async_client, report_id, owner_headers)).status_code == 403


async def test_nobody_gives_the_key_to_themselves(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: tuple[Crew, str, User, dict[str, str]],
) -> None:
    crew, report_id, _admin, _ = world
    owner_headers = await two_step_headers(db_async, crew, crew.owner)
    own = await give(async_client, db_async, crew, owner_headers, crew.owner)
    assert own.status_code == 403
    assert (await contact(async_client, report_id, owner_headers)).status_code == 403


async def test_an_owner_without_a_two_step_session_cannot_give_it(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: tuple[Crew, str, User, dict[str, str]],
) -> None:
    crew, _report_id, _admin, _ = world
    colleague = await member(db_async, crew)
    refused = await give(async_client, db_async, crew, crew.h(crew.owner), colleague)
    assert refused.status_code == 403


async def test_an_administrator_and_a_team_manager_cannot_give_it(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: tuple[Crew, str, User, dict[str, str]],
) -> None:
    crew, _report_id, _admin, admin_headers = world
    colleague = await member(db_async, crew)
    assert (
        await give(async_client, db_async, crew, admin_headers, colleague)
    ).status_code == 403
    manager = await member(db_async, crew)
    await _grant(db_async, crew.org_id, manager, "events-team")
    await db_async.commit()
    assert (
        await give(
            async_client, db_async, crew, headers_for(manager, crew.org_id), colleague
        )
    ).status_code == 403
    # The role list says who may give it.
    listed = await async_client.get(f"{ORG}/org/role-bundles", headers=admin_headers)
    assert listed.status_code == 200, listed.text
    row = next(b for b in listed.json() if b["role_key"] == "safety-report-contacts")
    assert row["grantable"] is False


async def test_a_holder_in_another_organisation_gets_404_and_nothing_is_recorded(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    world: tuple[Crew, str, User, dict[str, str]],
) -> None:
    from src.audit.models import AuditEntry

    _crew, report_id, _admin, _ = world
    other = await make_crew(db_async)
    holder = await member(db_async, other)
    owner_headers = await two_step_headers(db_async, other, other.owner)
    given = await give(async_client, db_async, other, owner_headers, holder)
    assert given.status_code == 201, given.text
    refused = await contact(async_client, report_id, other.h(holder))
    assert refused.status_code == 404
    seen = await db_async.scalar(
        select(AuditEntry.id).where(AuditEntry.action == "view_contact")
    )
    assert seen is None
