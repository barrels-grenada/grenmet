"""The publication belongs to the organisation behind the airport site."""

import secrets

import pytest
from pydantic import SecretStr
from sqlalchemy import select

from src.auth import cms_access, service
from src.auth.config import auth_settings
from src.config import settings
from src.feature_flags import service as flags
from src.feature_flags.models import FeatureFlag
from src.feature_flags.releases import CMS_GAA_NEWS
from src.organisations import models
from src.organisations import service as organisations
from src.utils.datetime import utc_now
from tests.factories import make_user
from tests.organisations.support import make_org
from tests.organisations.test_grant_cascade import _membership
from tests.organisations.test_grant_only_roles import _row

KEY = CMS_GAA_NEWS.key
WRITE = "gaanews.articles.write"
PUBLISH = "gaanews.articles.publish"
BASE = "/api/v1/auth/apps/cms"


@pytest.mark.parametrize("environment", ["local", "staging", "production"])
async def test_no_implicit_release(db_async, monkeypatch, environment):
    monkeypatch.setattr(settings, "ENVIRONMENT", environment)
    assert not await flags.is_enabled(db_async, KEY)
    assert await flags.evaluate_public(db_async, [KEY]) == {KEY: False}


@pytest.mark.parametrize(
    "ended", ["role", "membership", "organisation", "entitlement", "switch", "grantor"]
)
async def test_live_grant(async_client, db_async, monkeypatch, ended):
    monkeypatch.setattr(
        auth_settings, "CMS_SSO_CLIENT_SECRET", SecretStr("cms-test-secret")
    )
    owner = await make_user(db_async)
    writer = await make_user(db_async)
    admin = await make_user(db_async, superuser=True)
    org = await make_org(
        db_async,
        "Example",
        members=(
            (owner, models.MembershipRole.OWNER),
            (writer, models.MembershipRole.MEMBER),
            (admin, models.MembershipRole.ADMIN),
        ),
        apps=("gaanews",),
    )
    other = await make_org(
        db_async,
        "Other",
        members=((writer, models.MembershipRole.MEMBER),),
        apps=("gaanews",),
    )
    site = await db_async.scalar(select(models.PublicSite).filter_by(key="mbia"))
    if not site:
        site = models.PublicSite(
            id=models.new_public_site_id(), key="mbia", name="Example"
        )
        db_async.add(site)
    site.organisation_id = org.id
    await _row(db_async, other, writer, "gaanews-publisher")
    flag = FeatureFlag(key=KEY, enabled=True, audience={"everyone": True})
    db_async.add(flag)
    await db_async.commit()
    for user in (owner, admin, writer):
        assert not {WRITE, PUBLISH}.intersection(
            await cms_access.permission_keys(db_async, user)
        )
    assert not await cms_access.has_grant(db_async, writer)
    grant = await _row(db_async, org, writer, "gaanews-writer", owner)
    assert await cms_access.permission_keys(db_async, writer) == [WRITE]
    grant.role_key = "gaanews-publisher"
    flag.enabled = False
    await db_async.commit()
    _, account = await service.create_session(
        session=db_async, user=writer, app_name="auth", enforce_approval=False
    )
    state = secrets.token_urlsafe(24)

    async def start():
        return await async_client.post(
            f"{BASE}/handoff", json={"session_token": account, "state": state}
        )

    assert (await start()).status_code == 403
    assert await cms_access.permission_keys(db_async, writer) == []
    flag.enabled = True
    await db_async.commit()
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
    headers = {"Authorization": "Bearer " + redeemed.json()["access_token"]}
    assert (await async_client.get(f"{BASE}/me", headers=headers)).json()[
        "permission_keys"
    ] == [PUBLISH, WRITE]
    if ended == "role":
        grant.revoked_at = utc_now()
    elif ended in {"membership", "grantor"}:
        member = await _membership(
            db_async, org.id, writer if ended == "membership" else owner
        )
        member.status = "removed"
    elif ended == "organisation":
        org.status = "suspended"
    elif ended == "entitlement":
        await organisations.set_app_enabled(
            db_async, organisation_id=org.id, app_key="gaanews", enabled=False
        )
    else:
        flag.enabled = False
    await db_async.commit()
    assert await cms_access.permission_keys(db_async, writer) == []
    assert (await async_client.get(f"{BASE}/me", headers=headers)).status_code == 401
    assert (await start()).status_code == 403
