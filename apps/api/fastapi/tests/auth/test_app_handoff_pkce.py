"""PKCE handoff for public clients: phone apps with no server (ADR-0086, #3611)."""

import asyncio
import base64
import hashlib
import secrets
from dataclasses import replace
from datetime import timedelta

import pytest
from pydantic import SecretStr
from sqlalchemy import select

from src.auth import app_service, apps, service
from src.auth.config import auth_settings
from src.auth.models import User
from src.auth.modern_models import AuthChallenge
from src.auth.utils import get_password_hash
from src.utils.datetime import utc_now

REDIRECT = "https://salesbus.barrels.gd/auth/return"
OTHER_REDIRECT = "https://evil.example.com/auth/return"
BASE = "/api/v1/auth/apps/salesbus"
EVENTS_SECRET = "events-test-client-secret"


def _challenge(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode()).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode()


def _verifier() -> str:
    return secrets.token_urlsafe(48)


def _state() -> str:
    return secrets.token_urlsafe(24)


@pytest.fixture
async def seeded(monkeypatch, db_async):
    from src.auth.permissions import seed_permissions_and_roles_async

    await seed_permissions_and_roles_async(db_async)
    monkeypatch.setattr(
        auth_settings, "EVENTS_SSO_CLIENT_SECRET", SecretStr(EVENTS_SECRET)
    )
    events = apps.get_app("events")
    public = replace(
        apps.get_app("salesbus"),
        public_client=True,
        redirect_uris=(REDIRECT,),
        self_signup=True,
    )
    table = {"events": events, "salesbus": public}
    monkeypatch.setattr(apps, "_apps", lambda: table)
    monkeypatch.setattr(app_service, "send_email", lambda **_: None)


async def _account_session(db_async) -> str:
    user = User(
        email="pkce@example.com",
        username="pkce",
        first_name="Pkce",
        last_name="Person",
        hashed_password=get_password_hash("Staff-password-123!"),
        email_verified_at=utc_now(),
    )
    db_async.add(user)
    await db_async.commit()
    _, secret = await service.create_session(
        session=db_async, user=user, app_name="auth"
    )
    return secret


async def _start(
    client,
    secret,
    state,
    verifier=None,
    *,
    redirect_uri=REDIRECT,
    method="S256",
    base=BASE,
    challenge=None,
):
    body = {
        "session_token": secret,
        "state": state,
        "join": True,
        "redirect_uri": redirect_uri,
    }
    if verifier is not None or challenge is not None:
        body["code_challenge"] = challenge or _challenge(verifier)
        body["code_challenge_method"] = method
    return await client.post(f"{base}/handoff", json=body)


async def _redeem(
    client, code, state, verifier=None, *, redirect_uri=REDIRECT, base=BASE, **extra
):
    body = {"code": code, "state": state, "redirect_uri": redirect_uri, **extra}
    if verifier is not None:
        body["code_verifier"] = verifier
    return await client.post(f"{base}/handoff/redeem", json=body)


async def _issue(client, db_async):
    secret = await _account_session(db_async)
    state, verifier = _state(), _verifier()
    started = await _start(client, secret, state, verifier)
    assert started.status_code == 200, started.text
    return started.json(), state, verifier


@pytest.mark.asyncio
async def test_public_client_redeems_with_verifier_and_no_secret(
    async_client, db_async, seeded
):
    _ = seeded
    started, state, verifier = await _issue(async_client, db_async)
    assert started["callback_url"] == REDIRECT
    redeemed = await _redeem(async_client, started["code"], state, verifier)
    assert redeemed.status_code == 200, redeemed.text
    body = redeemed.json()
    assert body["session"]["app_name"] == "salesbus"
    assert body["session_token"]
    assert body["access_token"]


@pytest.mark.asyncio
async def test_missing_verifier_is_refused_and_does_not_spend_the_code(
    async_client, db_async, seeded
):
    _ = seeded
    started, state, verifier = await _issue(async_client, db_async)
    assert (await _redeem(async_client, started["code"], state)).status_code == 400
    ok = await _redeem(async_client, started["code"], state, verifier)
    assert ok.status_code == 200


@pytest.mark.asyncio
async def test_wrong_verifier_is_refused_and_spends_the_code(
    async_client, db_async, seeded
):
    _ = seeded
    started, state, verifier = await _issue(async_client, db_async)
    wrong = await _redeem(async_client, started["code"], state, _verifier())
    assert wrong.status_code == 400
    assert (
        await _redeem(async_client, started["code"], state, verifier)
    ).status_code == 400


@pytest.mark.asyncio
async def test_start_requires_a_challenge_for_public_clients(
    async_client, db_async, seeded
):
    _ = seeded
    secret = await _account_session(db_async)
    missing = await _start(async_client, secret, _state())
    assert missing.status_code == 400


@pytest.mark.asyncio
async def test_plain_method_is_refused(async_client, db_async, seeded):
    _ = seeded
    secret = await _account_session(db_async)
    verifier = _verifier()
    plain = await _start(
        async_client, secret, _state(), challenge=verifier, method="plain"
    )
    assert plain.status_code in {400, 422}
    # Nothing was issued, so nothing to redeem.
    rows = (
        await db_async.execute(
            select(AuthChallenge).where(
                AuthChallenge.purpose == app_service.HANDOFF_PURPOSE
            )
        )
    ).all()
    assert rows == []


@pytest.mark.asyncio
async def test_malformed_challenge_is_refused(async_client, db_async, seeded):
    _ = seeded
    secret = await _account_session(db_async)
    bad = await _start(async_client, secret, _state(), challenge="short")
    assert bad.status_code in {400, 422}


@pytest.mark.asyncio
async def test_code_is_single_use(async_client, db_async, seeded):
    _ = seeded
    started, state, verifier = await _issue(async_client, db_async)
    assert (
        await _redeem(async_client, started["code"], state, verifier)
    ).status_code == 200
    assert (
        await _redeem(async_client, started["code"], state, verifier)
    ).status_code == 400


@pytest.mark.asyncio
async def test_expired_code_is_refused(async_client, db_async, seeded):
    _ = seeded
    started, state, verifier = await _issue(async_client, db_async)
    row = (
        await db_async.execute(
            select(AuthChallenge).where(
                AuthChallenge.purpose == app_service.HANDOFF_PURPOSE
            )
        )
    ).scalar_one()
    row.expires_at = utc_now() - timedelta(seconds=1)
    db_async.add(row)
    await db_async.commit()
    assert (
        await _redeem(async_client, started["code"], state, verifier)
    ).status_code == 400


@pytest.mark.asyncio
async def test_unregistered_redirect_uri_is_refused_at_start(
    async_client, db_async, seeded
):
    _ = seeded
    secret = await _account_session(db_async)
    verifier = _verifier()
    for uri in (OTHER_REDIRECT, REDIRECT + "/", REDIRECT + "?x=1", None):
        response = await _start(
            async_client, secret, _state(), verifier, redirect_uri=uri
        )
        assert response.status_code == 400, uri


@pytest.mark.asyncio
async def test_redeem_must_present_the_same_redirect_uri(
    async_client, db_async, seeded
):
    _ = seeded
    started, state, verifier = await _issue(async_client, db_async)
    wrong = await _redeem(
        async_client, started["code"], state, verifier, redirect_uri=OTHER_REDIRECT
    )
    assert wrong.status_code == 400
    assert (
        await _redeem(async_client, started["code"], state, verifier)
    ).status_code == 400


@pytest.mark.asyncio
async def test_redeem_without_redirect_uri_is_refused(async_client, db_async, seeded):
    _ = seeded
    started, state, verifier = await _issue(async_client, db_async)
    response = await async_client.post(
        f"{BASE}/handoff/redeem",
        json={"code": started["code"], "state": state, "code_verifier": verifier},
    )
    assert response.status_code == 400


@pytest.mark.asyncio
async def test_state_mismatch_is_refused(async_client, db_async, seeded):
    _ = seeded
    started, _state_value, verifier = await _issue(async_client, db_async)
    wrong = await _redeem(async_client, started["code"], _state(), verifier)
    assert wrong.status_code == 400


@pytest.mark.asyncio
async def test_code_is_bound_to_its_app(async_client, db_async, seeded, monkeypatch):
    _ = seeded
    table = apps._apps()
    table["pkceother"] = replace(table["salesbus"], key="pkceother", label="Other")
    monkeypatch.setattr(apps, "_apps", lambda: table)
    started, state, verifier = await _issue(async_client, db_async)
    wrong = await _redeem(
        async_client,
        started["code"],
        state,
        verifier,
        base="/api/v1/auth/apps/pkceother",
    )
    assert wrong.status_code == 400


@pytest.mark.asyncio
async def test_client_secret_does_not_stand_in_for_the_verifier(
    async_client, db_async, seeded
):
    _ = seeded
    started, state, _verifier_value = await _issue(async_client, db_async)
    response = await _redeem(
        async_client, started["code"], state, client_secret=EVENTS_SECRET
    )
    assert response.status_code == 400


@pytest.mark.asyncio
async def test_confidential_client_is_unchanged(async_client, db_async, seeded):
    _ = seeded
    secret = await _account_session(db_async)
    state = _state()
    started = await async_client.post(
        "/api/v1/auth/apps/events/handoff",
        json={"session_token": secret, "state": state, "join": True},
    )
    assert started.status_code == 200, started.text
    # A verifier is neither needed nor checked; the secret still is.
    no_secret = await async_client.post(
        "/api/v1/auth/apps/events/handoff/redeem",
        json={"code": started.json()["code"], "state": state},
    )
    assert no_secret.status_code == 401
    redeemed = await async_client.post(
        "/api/v1/auth/apps/events/handoff/redeem",
        json={
            "code": started.json()["code"],
            "state": state,
            "client_secret": EVENTS_SECRET,
        },
    )
    assert redeemed.status_code == 200, redeemed.text


def test_public_client_registration_rules(monkeypatch):
    base = replace(
        apps.get_app("events"),
        client_secret="",
        url="https://salesbus.barrels.gd",
        scope="app",
    )
    ok = replace(base, public_client=True, redirect_uris=(REDIRECT,))
    assert ok.sso

    def refused(match, **changes):
        with pytest.raises(ValueError, match=match):
            replace(
                base, public_client=True, **{"redirect_uris": (REDIRECT,), **changes}
            )

    refused("redirect", redirect_uris=())
    refused("secret", client_secret="events-test-secret-01")
    refused("staff", scope="staff")
    refused("https", redirect_uris=("http://salesbus.barrels.gd/x",))
    refused("credentials", redirect_uris=("https://user:pw@salesbus.barrels.gd/x",))
    refused("credentials", redirect_uris=("https://user@salesbus.barrels.gd/x",))
    refused("own origin", redirect_uris=("https://evil.example.com/x",))
    refused("own origin", redirect_uris=("https://salesbus.barrels.gd:8443/x",))
    refused("no query", redirect_uris=("https://salesbus.barrels.gd/x?a=1",))
    refused("no query", redirect_uris=("https://salesbus.barrels.gd/x#f",))

    # Loopback http is for local development only.
    local = ("http://localhost:3030/",)
    monkeypatch.setattr(auth_settings, "ENVIRONMENT", "local")
    replace(base, public_client=True, redirect_uris=local)
    for environment in ("staging", "production"):
        monkeypatch.setattr(auth_settings, "ENVIRONMENT", environment)
        refused("https", redirect_uris=local)


@pytest.mark.asyncio
async def test_public_code_is_useless_at_a_confidential_app(
    async_client, db_async, seeded
):
    _ = seeded
    started, state, verifier = await _issue(async_client, db_async)
    # Events is confidential: its secret and a verifier do not redeem it, and the
    # attempt spends the code.
    response = await _redeem(
        async_client,
        started["code"],
        state,
        verifier,
        base="/api/v1/auth/apps/events",
        client_secret=EVENTS_SECRET,
    )
    assert response.status_code == 400
    assert (
        await _redeem(async_client, started["code"], state, verifier)
    ).status_code == 400


@pytest.mark.asyncio
async def test_confidential_code_is_useless_at_a_public_app(
    async_client, db_async, seeded
):
    _ = seeded
    secret = await _account_session(db_async)
    state, verifier = _state(), _verifier()
    started = await async_client.post(
        "/api/v1/auth/apps/events/handoff",
        json={"session_token": secret, "state": state, "join": True},
    )
    assert started.status_code == 200, started.text
    response = await _redeem(async_client, started.json()["code"], state, verifier)
    assert response.status_code == 400
    # The code is spent, so the app it belongs to can't use it either.
    spent = await async_client.post(
        "/api/v1/auth/apps/events/handoff/redeem",
        json={
            "code": started.json()["code"],
            "state": state,
            "client_secret": EVENTS_SECRET,
        },
    )
    assert spent.status_code == 400


@pytest.mark.asyncio
async def test_code_issued_to_a_public_app_is_refused_if_it_turns_confidential(
    async_client, db_async, seeded, monkeypatch
):
    _ = seeded
    started, state, _verifier_value = await _issue(async_client, db_async)
    table = apps._apps()
    table["salesbus"] = replace(
        table["salesbus"],
        public_client=False,
        redirect_uris=(),
        client_secret=EVENTS_SECRET,
    )
    monkeypatch.setattr(apps, "_apps", lambda: table)
    response = await _redeem(
        async_client, started["code"], state, client_secret=EVENTS_SECRET
    )
    assert response.status_code == 400


@pytest.mark.asyncio
async def test_concurrent_double_redeem_gives_one_session(
    async_client, db_async, seeded
):
    _ = seeded
    started, state, verifier = await _issue(async_client, db_async)
    results = await asyncio.gather(
        *(_redeem(async_client, started["code"], state, verifier) for _ in range(4))
    )
    codes = sorted(response.status_code for response in results)
    assert codes == [200, 400, 400, 400], codes
