"""Explicit CMS access must never grant staff access or survive revocation."""

import secrets
from collections.abc import AsyncIterator

import pytest
from pydantic import SecretStr
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import cms_access, service
from src.auth.config import auth_settings
from src.auth.models import User
from src.auth.permissions import PERMISSIONS
from src.auth.utils import get_password_hash
from src.feature_flags import service as feature_flags
from src.feature_flags.models import FeatureFlag
from src.feature_flags.releases import CMS_SIGNAL
from src.utils.datetime import utc_now
from tests.factories import drop_name

BASE = "/api/v1/auth/apps/cms"


@pytest.mark.asyncio
async def test_cms_grant_downgrade_revoke_and_staff_isolation(
    async_client, db_async, superuser_token_headers_async, monkeypatch
):
    monkeypatch.setattr(
        auth_settings, "CMS_SSO_CLIENT_SECRET", SecretStr("cms-test-secret")
    )
    user = User(
        email="cms-writer@example.com",
        username="cms-writer",
        first_name="CMS",
        last_name="Writer",
        hashed_password=get_password_hash("Password-123!"),
        registration_pending=True,
        email_verified_at=utc_now(),
    )
    db_async.add(user)
    await db_async.commit()
    _, account = await service.create_session(
        session=db_async, user=user, app_name="auth", enforce_approval=False
    )

    async def start():
        return await async_client.post(
            f"{BASE}/handoff", json={"session_token": account, "state": state}
        )

    async def grant(level):
        result = await async_client.patch(
            f"/api/v1/auth/users/{user.id}",
            headers=superuser_token_headers_async,
            json={"cms_access": level},
        )
        assert result.status_code == 200, result.text
        assert result.json()["registration_pending"] is True

    async def login():
        started = await start()
        assert started.status_code == 200, started.text
        redeemed = await async_client.post(
            f"{BASE}/handoff/redeem",
            json={
                "code": started.json()["code"],
                "state": state,
                "client_secret": "cms-test-secret",
            },
        )
        assert redeemed.status_code == 200, redeemed.text
        data = redeemed.json()
        return data, {"Authorization": f"Bearer {data['access_token']}"}

    state = secrets.token_urlsafe(24)
    assert (await start()).status_code == 403
    await grant("publisher")
    old, headers = await login()
    identity = await async_client.get(f"{BASE}/me", headers=headers)
    assert identity.status_code == 200
    assert "cms.homepage.manage" in identity.json()["permission_keys"]
    assert "cms.publish.stories" in identity.json()["permission_keys"]
    assert identity.json()["shown_name"] == "CMS Writer"
    await drop_name(db_async, user)
    identity = await async_client.get(f"{BASE}/me", headers=headers)
    assert identity.json()["shown_name"] is None
    for path in [
        "/api/v1/auth/users",
        "/api/v1/hr/profile/me",
        "/api/v1/auth/apps/events/me",
    ]:
        assert (await async_client.get(path, headers=headers)).status_code in {401, 403}
    await grant("writer")
    assert (
        await async_client.post(
            "/api/v1/auth/sessions/access-token",
            json={"session_token": old["session_token"]},
        )
    ).status_code == 401
    # Already-issued JWTs die with their revoked session.
    assert (await async_client.get(f"{BASE}/me", headers=headers)).status_code == 401
    # A new sign-in sees the reduced permissions.
    _, headers = await login()
    identity = await async_client.get(f"{BASE}/me", headers=headers)
    assert set(identity.json()["permission_keys"]) == {
        "cms.article.create",
        "cms.article.edit.own",
        "cms.article.submit",
    }
    await grant("none")
    assert (await start()).status_code == 403
    assert (await async_client.get(f"{BASE}/me", headers=headers)).status_code == 401


@pytest.mark.asyncio
async def test_non_admin_cannot_grant_cms(
    async_client, normal_user_token_headers_async
):
    me = await async_client.get(
        "/api/v1/auth/users/me", headers=normal_user_token_headers_async
    )
    result = await async_client.patch(
        f"/api/v1/auth/users/{me.json()['id']}",
        headers=normal_user_token_headers_async,
        json={"cms_access": "publisher"},
    )
    assert result.status_code == 403


@pytest.mark.asyncio
async def test_user_manager_cannot_grant_cms(
    async_client, db_async, normal_user_token_headers_async
):
    import uuid

    from sqlalchemy import select

    from src.auth.models import Role, RoleAssignmentScope, User
    from src.auth.permissions import seed_permissions_and_roles_async
    from tests.factories import assign_role, make_department, make_employee, make_user

    me = await async_client.get(
        "/api/v1/auth/users/me", headers=normal_user_token_headers_async
    )
    uid = me.json()["id"]
    user = await db_async.get(User, uuid.UUID(uid))
    await seed_permissions_and_roles_async(db_async)
    department = await make_department(db_async)
    await make_employee(db_async, user=user, department_id=department.id)
    role = await db_async.scalar(select(Role).where(Role.name == "department-manager"))
    await assign_role(
        db_async,
        user=user,
        role=role,
        scope=RoleAssignmentScope.DEPARTMENT,
        department_id=department.id,
    )
    # Management routes cannot modify the caller's own account.
    result = await async_client.patch(
        f"/api/v1/auth/users/{uid}",
        headers=normal_user_token_headers_async,
        json={"first_name": "Manager"},
    )
    assert result.status_code == 403
    target = await make_user(db_async)
    await make_employee(db_async, user=target, department_id=department.id)
    # A manager can correct an ordinary colleague's profile in their own department.
    result = await async_client.patch(
        f"/api/v1/auth/users/{target.id}",
        headers=normal_user_token_headers_async,
        json={"first_name": "Colleague"},
    )
    assert result.status_code == 200, result.text
    result = await async_client.patch(
        f"/api/v1/auth/users/{target.id}",
        headers=normal_user_token_headers_async,
        json={"cms_access": "publisher"},
    )
    assert result.status_code == 403


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("is_admin", "grants", "permission"),
    [
        (True, {}, "cms.article.manage"),
        (False, {"cms_access": "publisher"}, "cms.article.manage"),
        (False, {"cms_access": "writer"}, "cms.article.create"),
        (False, {"cms_signal_access": "writer"}, "cms.signal.write"),
    ],
)
async def test_approved_legacy_staff_can_use_explicit_cms_access_without_email(
    async_client, db_async, monkeypatch, is_admin, grants, permission
):
    monkeypatch.setattr(
        auth_settings, "CMS_SSO_CLIENT_SECRET", SecretStr("cms-test-secret")
    )
    user = User(
        email="legacy-admin@example.com",
        username="legacy-admin",
        first_name="Legacy",
        last_name="Admin",
        hashed_password=get_password_hash("Password-123!"),
        is_superuser=is_admin,
        is_active=True,
        registration_pending=False,
        email_verification_required=False,
        email_verified_at=None,
        **grants,
    )
    db_async.add(user)
    await db_async.commit()
    assert service.is_staff_eligible(user)
    _, account = await service.create_session(
        session=db_async, user=user, app_name="auth", enforce_approval=False
    )
    state = secrets.token_urlsafe(24)
    started = await async_client.post(
        f"{BASE}/handoff", json={"session_token": account, "state": state}
    )
    assert started.status_code == 200, started.text
    redeemed = await async_client.post(
        f"{BASE}/handoff/redeem",
        json={
            "code": started.json()["code"],
            "state": state,
            "client_secret": "cms-test-secret",
        },
    )
    assert redeemed.status_code == 200, redeemed.text
    identity = await async_client.get(
        f"{BASE}/me",
        headers={"Authorization": f"Bearer {redeemed.json()['access_token']}"},
    )
    assert identity.status_code == 200
    assert identity.json()["is_superuser"] is is_admin
    assert permission in identity.json()["permission_keys"]


def _person(**grants: str) -> User:
    values = {"cms_access": "none", "cms_signal_access": "none", **grants}
    return User(is_superuser=False, **values)


async def _keys(session: AsyncSession, **grants: str) -> set[str]:
    return set(await cms_access.permission_keys(session, _person(**grants)))


@pytest.fixture
async def _section_off(db_async: AsyncSession) -> AsyncIterator[None]:
    """Signal's content as it is on live before the owner opens it."""
    db_async.add(
        FeatureFlag(key=CMS_SIGNAL.key, enabled=False, audience={"everyone": True})
    )
    await db_async.commit()
    feature_flags.clear_cache()
    yield
    feature_flags.clear_cache()


@pytest.mark.asyncio
@pytest.mark.parametrize("level", ["writer", "publisher"])
async def test_a_grant_of_one_office_gives_no_key_of_the_other(db_async, level):
    weather = await _keys(db_async, cms_access=level)
    signal = await _keys(db_async, cms_signal_access=level)
    assert weather
    assert signal
    assert not any(key.startswith("cms.signal.") for key in weather)
    assert all(key.startswith("cms.signal.") for key in signal)
    both = await _keys(db_async, cms_access=level, cms_signal_access=level)
    assert both == weather | signal


@pytest.mark.asyncio
async def test_writing_for_signal_does_not_include_publishing(db_async):
    writer = await _keys(db_async, cms_signal_access="writer")
    assert writer == {"cms.signal.write"}
    publisher = await _keys(db_async, cms_signal_access="publisher")
    assert publisher == {"cms.signal.write", "cms.signal.publish"}


@pytest.mark.asyncio
async def test_no_grant_gives_no_key_and_no_sign_in(db_async):
    assert await _keys(db_async) == set()
    assert not await cms_access.has_grant(db_async, _person())


@pytest.mark.asyncio
@pytest.mark.usefixtures("_section_off")
async def test_signal_grant_does_nothing_while_its_section_is_off(db_async):
    only = _person(cms_signal_access="publisher")
    assert await cms_access.permission_keys(db_async, only) == []
    assert not await cms_access.has_grant(db_async, only)
    superuser = User(is_superuser=True, cms_access="none", cms_signal_access="none")
    keys = await cms_access.permission_keys(db_async, superuser)
    assert "cms.article.manage" in keys
    assert not any(key.startswith("cms.signal.") for key in keys)
    # The weather staff lose nothing.
    for level, keys in (
        ("writer", cms_access.WRITER_KEYS),
        ("publisher", cms_access.PUBLISHER_KEYS),
    ):
        person = _person(cms_access=level, cms_signal_access="writer")
        assert await cms_access.has_grant(db_async, person)
        assert set(await cms_access.permission_keys(db_async, person)) == keys


@pytest.mark.asyncio
@pytest.mark.usefixtures("_section_off")
async def test_nobody_is_given_signal_grant_while_its_section_is_off(
    async_client, db_async, superuser_token_headers_async
):
    from tests.factories import make_user

    user = await make_user(db_async)
    user.cms_signal_access = "writer"
    await db_async.commit()

    async def give(**grants: str):
        return await async_client.patch(
            f"/api/v1/auth/users/{user.id}",
            headers=superuser_token_headers_async,
            json=grants,
        )

    for level in ("writer", "publisher"):
        # Not even together with a change that is allowed.
        refused = await give(cms_signal_access=level, cms_access="writer")
        assert refused.status_code == 409, refused.text
        assert "cms_signal_off" in refused.text
        await db_async.refresh(user)
        assert (user.cms_access, user.cms_signal_access) == ("none", "writer")
    assert not await service.is_eligible_for_app(
        session=db_async, user=user, app_key="cms"
    )
    # The weather access is given as before, and the other can always be taken away.
    assert (await give(cms_access="publisher")).status_code == 200
    taken = await give(cms_signal_access="none")
    assert taken.status_code == 200, taken.text
    assert taken.json()["cms_signal_access"] == "none"


@pytest.mark.asyncio
async def test_a_cms_from_before_the_split_finds_every_key_it_asks_for(db_async):
    """The API and the CMS are released together but do not start at the same moment.

    The keys the CMS of release 1.29 asks for, from its ``access.ts``. Remove this test
    once that version can no longer meet this API.
    """
    asked = {
        "cms.article.create",
        "cms.article.edit.all",
        "cms.article.manage",
        "cms.homepage.manage",
        "cms.publish.desk-updates",
        "cms.publish.discover",
        "cms.publish.live-posts",
        "cms.publish.questions",
        "cms.publish.report-notes",
        "cms.publish.stories",
        "cms.weather-now.note",
    }
    assert asked <= await _keys(db_async, cms_access="publisher")
    assert await _keys(db_async, cms_access="writer") & asked == {"cms.article.create"}


@pytest.mark.asyncio
async def test_every_cms_key_belongs_to_a_grant_or_to_nobody_on_purpose(db_async):
    """A new ``cms.`` key fails here until somebody decides which office gets it."""
    every = {p.key for p in PERMISSIONS if p.key.startswith("cms.")}
    granted = cms_access.PUBLISHER_KEYS | cms_access.SIGNAL_PUBLISHER_KEYS
    # Choosing who has access is not editorial work: it is held through a role.
    assert every - granted == {"cms.access.assign"}
    assert granted <= every
    superuser = User(is_superuser=True, cms_access="none", cms_signal_access="none")
    assert set(await cms_access.permission_keys(db_async, superuser)) == every


@pytest.mark.asyncio
async def test_a_change_of_signal_grant_ends_the_cms_session(
    async_client, db_async, superuser_token_headers_async
):
    from sqlalchemy import func, select

    from src.audit.models import AuditEntry
    from src.auth.models import Session
    from tests.factories import make_user

    user = await make_user(db_async)
    user.cms_signal_access = "publisher"
    await db_async.commit()
    assert await service.is_eligible_for_app(session=db_async, user=user, app_key="cms")
    await service.create_session(
        session=db_async, user=user, app_name="cms", enforce_approval=False
    )

    async def sessions():
        return await db_async.scalar(
            select(func.count())
            .select_from(Session)
            .where(Session.user_id == user.id, Session.app_name == "cms")
        )

    assert await sessions() == 1
    result = await async_client.patch(
        f"/api/v1/auth/users/{user.id}",
        headers=superuser_token_headers_async,
        json={"cms_signal_access": "none"},
    )
    assert result.status_code == 200, result.text
    assert await sessions() == 0
    entry = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.record_type == "account_cms_access",
                AuditEntry.entity_id == str(user.id),
            )
        )
    ).one()
    assert [(c["field"], c["old"], c["new"]) for c in entry.changes] == [
        ("cms_signal_access", "publisher", "none")
    ]
    assert entry.actor_user_id is not None
    await db_async.refresh(user)
    assert not await service.is_eligible_for_app(
        session=db_async, user=user, app_key="cms"
    )
