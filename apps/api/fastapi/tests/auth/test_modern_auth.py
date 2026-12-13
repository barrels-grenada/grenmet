import httpx
import pytest
from pydantic import SecretStr

from src.auth import modern_service as modern
from src.auth.modern_models import AuthChallenge
from src.exceptions import AppException
from tests.auth.agreed import AGREED


@pytest.mark.asyncio
async def test_challenge_is_hashed_purpose_bound_expiring_and_single_use(db_async):
    token = await modern.issue(db_async, "email")
    await db_async.commit()
    row = await db_async.get(AuthChallenge, modern.digest(token))
    assert row.token_hash != token
    with pytest.raises(AppException):
        await modern.consume(db_async, token, "google")
    await modern.consume(db_async, token, "email")
    await db_async.commit()
    with pytest.raises(AppException):
        await modern.consume(db_async, token, "email")
    expired = await modern.issue(db_async, "email", minutes=-1)
    await db_async.commit()
    with pytest.raises(AppException):
        await modern.consume(db_async, expired, "email")


@pytest.mark.asyncio
async def test_google_start_never_exposes_verifier(async_client, db_async, monkeypatch):
    _ = db_async
    monkeypatch.setattr(
        modern.auth_settings, "GOOGLE_CLIENT_ID", "test.apps.googleusercontent.com"
    )
    monkeypatch.setattr(
        modern.auth_settings, "GOOGLE_CLIENT_SECRET", SecretStr("private-client-secret")
    )
    monkeypatch.setattr(
        modern.auth_settings,
        "GOOGLE_REDIRECT_URI",
        "https://auth.example.test/google/callback",
    )
    result = await async_client.post(
        "/api/v1/auth/google/start", json={"browser_binding": "a" * 64}
    )
    assert result.status_code == 200
    url = result.json()["authorization_url"]
    assert "code_challenge_method=S256" in url
    assert "private-client-secret" not in url
    assert "code_verifier=" not in url


@pytest.mark.asyncio
async def test_email_confirmation_verifies_address_once_and_revokes_sessions(
    async_client, db_async
):
    from sqlalchemy import select

    from src.auth import service
    from src.auth.models import Session as LoginSession
    from src.auth.models import User
    from src.auth.utils import get_password_hash

    user = User(
        email="invite@example.test",
        username="invite",
        first_name="Test",
        last_name="Invite",
        hashed_password=get_password_hash("Initial-password-123!"),
        email_verification_required=True,
        password_setup_pending=True,
    )
    db_async.add(user)
    await db_async.commit()
    _, old_session = await service.create_session(
        session=db_async, user=user, client_type="web", app_name="auth"
    )
    token = await modern.issue(
        db_async, "email", user_id=user.id, data={"email": user.email}
    )
    await db_async.commit()
    body = {"token": token, "new_password": "Verified-password-123!"}
    response = await async_client.post("/api/v1/auth/password/setup/confirm", json=body)
    assert response.status_code == 200
    await db_async.refresh(user)
    assert user.email_verified_at
    assert not user.password_setup_pending
    assert (
        not (
            await db_async.execute(
                select(LoginSession).where(LoginSession.user_id == user.id)
            )
        )
        .scalars()
        .all()
    )
    assert (
        await async_client.post("/api/v1/auth/password/setup/confirm", json=body)
    ).status_code == 400
    assert old_session


@pytest.mark.asyncio
@pytest.mark.parametrize(("changed", "inactive"), [(True, False), (False, True)])
async def test_email_proof_rejects_changed_or_disabled_account(
    async_client, db_async, changed, inactive
):
    from src.auth.models import User
    from src.auth.utils import get_password_hash

    user = User(
        email="before@example.test",
        username="before",
        first_name="Test",
        last_name="User",
        hashed_password=get_password_hash("Initial-password-123!"),
    )
    db_async.add(user)
    await db_async.commit()
    token = await modern.issue(
        db_async, "email", user_id=user.id, data={"email": user.email}
    )
    if changed:
        user.email = "after@example.test"
    if inactive:
        user.is_active = False
    db_async.add(user)
    await db_async.commit()
    response = await async_client.post(
        "/api/v1/auth/password/setup/confirm",
        json={"token": token, "new_password": "Verified-password-123!"},
    )
    assert response.status_code == 400
    await db_async.refresh(user)
    assert user.email_verified_at is None


@pytest.mark.asyncio
async def test_linked_google_identity_cannot_verify_changed_email(
    async_client, db_async, monkeypatch
):
    from src.auth.models import User
    from src.auth.modern_models import ExternalIdentity
    from src.auth.utils import get_password_hash

    user = User(
        email="new@example.com",
        username="changed",
        first_name="Test",
        last_name="User",
        hashed_password=get_password_hash("Initial-password-123!"),
    )
    db_async.add(user)
    await db_async.commit()
    db_async.add(
        ExternalIdentity(provider="google", subject="google-subject", user_id=user.id)
    )
    state = await modern.issue(
        db_async,
        "google",
        data={"binding": "a" * 64, "nonce": "nonce", "verifier": "verifier"},
    )
    await db_async.commit()
    monkeypatch.setattr(modern, "google_ready", lambda: None)

    async def claims(*_args):
        return {
            "sub": "google-subject",
            "email": "old@example.com",
            "hd": "example.com",
            "email_verified": True,
            "nonce": "nonce",
        }

    monkeypatch.setattr(modern, "google_claims", claims)
    response = await async_client.post(
        "/api/v1/auth/google/complete",
        json={"state": state, "code": "code", "browser_binding": "a" * 64},
    )
    assert response.status_code == 403
    await db_async.refresh(user)
    assert user.email_verified_at is None


# The web callback (apps/web/auth/src/lib/google-failure.ts, NO_ACCOUNT_DETAIL)
# matches this exact sentence to show the "no account" page. If this text changes,
# change the web constant in the same PR.
NO_ACCOUNT_DETAIL = "No active Barrels account is available for that Google email."


async def _google_complete(
    async_client, db_async, monkeypatch, claims_in, *, agreed=True
):
    state = await modern.issue(
        db_async,
        "google",
        data={
            "binding": "a" * 64,
            "nonce": "nonce",
            "verifier": "verifier",
            **(AGREED if agreed else {}),
        },
    )
    await db_async.commit()
    monkeypatch.setattr(modern, "google_ready", lambda: None)

    async def claims(*_args):
        return {"hd": None, "email_verified": True, "nonce": "nonce", **claims_in}

    monkeypatch.setattr(modern, "google_claims", claims)
    return await async_client.post(
        "/api/v1/auth/google/complete",
        json={"state": state, "code": "code", "browser_binding": "a" * 64},
    )


async def _users_with_email(db_async, email):
    from sqlalchemy import func, select

    from src.auth.models import User

    return list(
        (
            await db_async.execute(
                select(User).where(func.lower(User.email) == email.lower())
            )
        ).scalars()
    )


@pytest.mark.asyncio
async def test_google_new_email_creates_one_account_and_one_linked_identity(
    async_client, db_async, monkeypatch
):
    from sqlalchemy import select

    from src.audit.models import AuditEntry
    from src.auth.modern_models import ExternalIdentity

    email = "brand-new-google@newdomain.example.org"
    response = await _google_complete(
        async_client,
        db_async,
        monkeypatch,
        {"sub": "new-google-sub", "email": email, "given_name": "Ana"},
    )
    assert response.status_code == 200
    assert response.json()["requires_totp"] is False
    db_async.expire_all()
    users = await _users_with_email(db_async, email)
    assert len(users) == 1
    user = users[0]
    user_id = user.id
    assert user.is_active
    assert user.email_verified_at is not None
    assert user.registration_pending is True
    assert user.first_name == "Ana"
    audit_rows = (
        (
            await db_async.execute(
                select(AuditEntry).where(
                    AuditEntry.entity_id == str(user.id),
                    AuditEntry.action == "google_sign_up",
                )
            )
        )
        .scalars()
        .all()
    )
    assert len(audit_rows) == 1
    # The identity is linked when the sign-in is finished.
    finish = await async_client.post(
        "/api/v1/auth/google/finish",
        json={"challenge": response.json()["challenge"], "totp_code": ""},
    )
    assert finish.status_code == 200
    db_async.expire_all()
    identity = await db_async.get(ExternalIdentity, ("new-google-sub", "google"))
    assert identity is not None
    assert identity.user_id == user_id

    # The same Google account arriving again creates nothing. A
    # linked identity signs in without the hd claim.
    again = await _google_complete(
        async_client,
        db_async,
        monkeypatch,
        {"sub": "new-google-sub", "email": email},
    )
    assert again.status_code == 200
    assert len(await _users_with_email(db_async, email)) == 1
    managed = await _google_complete(
        async_client,
        db_async,
        monkeypatch,
        {"sub": "new-google-sub", "email": email, "hd": "newdomain.example.org"},
    )
    assert managed.status_code == 200
    assert len(await _users_with_email(db_async, email)) == 1


@pytest.mark.asyncio
async def test_google_unverified_email_is_refused_and_creates_nothing(
    async_client, db_async, monkeypatch
):
    email = "unverified-google@example.org"
    response = await _google_complete(
        async_client,
        db_async,
        monkeypatch,
        {"sub": "unverified-sub", "email": email, "email_verified": False},
    )
    assert response.status_code == 400
    assert await _users_with_email(db_async, email) == []


@pytest.mark.asyncio
async def test_google_nonce_mismatch_is_refused_and_creates_nothing(
    async_client, db_async, monkeypatch
):
    email = "wrong-nonce-google@example.org"
    response = await _google_complete(
        async_client,
        db_async,
        monkeypatch,
        {"sub": "wrong-nonce-sub", "email": email, "nonce": "another-nonce"},
    )
    assert response.status_code == 400
    assert await _users_with_email(db_async, email) == []


@pytest.mark.asyncio
async def test_google_inactive_account_is_refused_with_the_pinned_detail(
    async_client, db_async, monkeypatch
):
    from src.auth.models import User
    from src.auth.utils import get_password_hash

    user = User(
        email="inactive-google@example.org",
        username="inactive-google",
        first_name="In",
        last_name="Active",
        hashed_password=get_password_hash("Initial-password-123!"),
        is_active=False,
    )
    db_async.add(user)
    await db_async.commit()
    response = await _google_complete(
        async_client,
        db_async,
        monkeypatch,
        {"sub": "inactive-sub", "email": "Inactive-Google@example.org", "hd": None},
    )
    assert response.status_code == 403
    assert response.json()["detail"] == NO_ACCOUNT_DETAIL
    assert len(await _users_with_email(db_async, user.email)) == 1


@pytest.mark.asyncio
async def test_google_existing_account_is_not_widened_or_linked(
    async_client, db_async, monkeypatch
):
    from src.auth.models import User
    from src.auth.modern_models import ExternalIdentity
    from src.auth.utils import get_password_hash

    user = User(
        email="existing-google@example.org",
        username="existing-google",
        first_name="Ex",
        last_name="Isting",
        hashed_password=get_password_hash("Initial-password-123!"),
    )
    db_async.add(user)
    await db_async.commit()
    # Non-gmail without a matching hd: refused for an existing account, as before.
    response = await _google_complete(
        async_client,
        db_async,
        monkeypatch,
        {"sub": "existing-sub", "email": user.email, "hd": None},
    )
    assert response.status_code == 403
    # Pinned: apps/web/auth/src/lib/google-failure.ts DOMAIN_DETAIL.
    assert response.json()["detail"] == (
        "Use verified email/password; Google must manage this email domain."
    )
    assert await db_async.get(ExternalIdentity, ("existing-sub", "google")) is None
    assert len(await _users_with_email(db_async, user.email)) == 1
    await db_async.refresh(user)
    assert user.email_verified_at is None


@pytest.mark.asyncio
async def test_google_suppressed_email_is_refused(async_client, db_async, monkeypatch):
    from src.notifications.models import EmailSuppression, SuppressionReason
    from src.utils.email_hash import hash_email

    email = "suppressed-google@example.org"
    db_async.add(
        EmailSuppression(
            email_hash=hash_email(email), reason=SuppressionReason.COMPLAINT.value
        )
    )
    await db_async.commit()
    response = await _google_complete(
        async_client, db_async, monkeypatch, {"sub": "supp-sub", "email": email}
    )
    assert response.status_code == 403
    assert response.json()["detail"] == NO_ACCOUNT_DETAIL
    assert await _users_with_email(db_async, email) == []


@pytest.mark.asyncio
async def test_google_erased_contact_email_is_refused(
    async_client, db_async, monkeypatch
):
    from src.contacts import service as contacts_service
    from src.organisations.models import MembershipRole
    from tests.factories import make_user
    from tests.organisations.support import make_org

    owner = await make_user(db_async)
    org = await make_org(
        db_async,
        "Erasure shop",
        members=((owner, MembershipRole.OWNER),),
        apps=("contacts",),
    )
    email = "erased-google@example.org"
    contact = await contacts_service.upsert_contact(
        db_async, org.id, email=email, name="Gone", phone=None, source="bookings"
    )
    await contacts_service.erase_contact(db_async, contact)
    await db_async.commit()
    response = await _google_complete(
        async_client, db_async, monkeypatch, {"sub": "erased-sub", "email": email}
    )
    assert response.status_code == 403
    assert await _users_with_email(db_async, email) == []


@pytest.mark.asyncio
async def test_google_signup_can_require_hd_for_non_gmail(
    async_client, db_async, monkeypatch
):
    monkeypatch.setattr(modern.auth_settings, "GOOGLE_SIGNUP_REQUIRE_HD", True)
    email = "needs-hd@example.org"
    refused = await _google_complete(
        async_client, db_async, monkeypatch, {"sub": "hd-sub", "email": email}
    )
    assert refused.status_code == 403
    assert await _users_with_email(db_async, email) == []
    allowed = await _google_complete(
        async_client,
        db_async,
        monkeypatch,
        {"sub": "hd-sub", "email": email, "hd": "example.org"},
    )
    assert allowed.status_code == 200


@pytest.mark.asyncio
async def test_google_signup_is_rate_limited_by_address(
    async_client, db_async, monkeypatch
):
    class Closed:
        async def allow(self, _identifier: str) -> bool:
            return False

    monkeypatch.setattr(modern, "google_signup_ip_limit", Closed())
    email = "limited-google@example.org"
    response = await _google_complete(
        async_client, db_async, monkeypatch, {"sub": "limited-sub", "email": email}
    )
    assert response.status_code == 429
    assert response.json()["detail"] == "Too many sign-ups. Try again later."
    assert await _users_with_email(db_async, email) == []


@pytest.mark.asyncio
async def test_google_identity_cannot_be_linked_to_two_users(
    async_client, db_async, monkeypatch
):
    email = "link-once@example.org"
    first = await _google_complete(
        async_client, db_async, monkeypatch, {"sub": "link-sub", "email": email}
    )
    await async_client.post(
        "/api/v1/auth/google/finish",
        json={"challenge": first.json()["challenge"], "totp_code": ""},
    )
    # A different mailbox on the same Google subject signs in as the first user.
    second = await _google_complete(
        async_client,
        db_async,
        monkeypatch,
        {"sub": "link-sub", "email": "someone-else@example.org"},
    )
    assert second.status_code == 403
    # Pinned: apps/web/auth/src/lib/google-failure.ts EMAIL_MISMATCH_DETAIL.
    assert second.json()["detail"] == (
        "Google email does not match this account. Verify the current email first."
    )
    assert await _users_with_email(db_async, "someone-else@example.org") == []


@pytest.mark.asyncio
async def test_google_browser_mismatch_returns_the_pinned_detail(
    async_client, db_async, monkeypatch
):
    state = await modern.issue(
        db_async,
        "google",
        data={"binding": "a" * 64, "nonce": "nonce", "verifier": "verifier"},
    )
    await db_async.commit()
    monkeypatch.setattr(modern, "google_ready", lambda: None)
    response = await async_client.post(
        "/api/v1/auth/google/complete",
        json={"state": state, "code": "code", "browser_binding": "b" * 64},
    )
    assert response.status_code == 400
    # Pinned: apps/web/auth/src/lib/google-failure.ts BROWSER_MISMATCH_DETAIL.
    assert response.json()["detail"] == "Google sign-in browser mismatch"


@pytest.mark.asyncio
async def test_google_spent_state_returns_the_pinned_detail(
    async_client, db_async, monkeypatch
):
    _ = db_async
    monkeypatch.setattr(modern, "google_ready", lambda: None)
    response = await async_client.post(
        "/api/v1/auth/google/complete",
        json={"state": "u" * 43, "code": "code", "browser_binding": "a" * 64},
    )
    assert response.status_code == 400
    # Pinned: apps/web/auth/src/lib/google-failure.ts STATE_EXPIRED_DETAIL.
    assert response.json()["detail"] == (
        "Link expired or already used. Request a new link."
    )


@pytest.mark.asyncio
async def test_google_mfa_failure_consumes_login_challenge(async_client, db_async):
    from src.auth.models import User
    from src.auth.utils import get_password_hash

    user = User(
        email="mfa@example.com",
        username="mfa",
        first_name="Test",
        last_name="MFA",
        hashed_password=get_password_hash("Initial-password-123!"),
        totp_enabled=True,
        totp_secret="JBSWY3DPEHPK3PXP",
    )
    db_async.add(user)
    await db_async.commit()
    token = await modern.issue(
        db_async,
        "google-login",
        user_id=user.id,
        data={"subject": "mfa-subject", "email": user.email},
    )
    await db_async.commit()
    response = await async_client.post(
        "/api/v1/auth/google/finish", json={"challenge": token, "totp_code": ""}
    )
    assert response.status_code == 400
    assert await db_async.get(AuthChallenge, modern.digest(token)) is None


@pytest.mark.asyncio
async def test_security_status_never_exposes_session_secrets_and_mfa_cannot_be_reset(
    db_async,
):
    from src.auth import service
    from src.auth.models import User

    user = User(
        email="security@example.com",
        username="security",
        first_name="Security",
        last_name="Test",
        hashed_password="unused",
        totp_enabled=True,
        totp_secret="PRIVATE",
        roles=[],
    )
    db_async.add(user)
    await db_async.commit()
    _, token = await service.create_session(
        session=db_async, user=user, client_type="web", app_name="auth"
    )
    result = await modern.account_security(session=db_async, user=user)
    assert result.totp_enabled
    assert len(result.sessions) == 1
    assert token not in result.model_dump_json()
    assert "PRIVATE" not in result.model_dump_json()
    with pytest.raises(AppException):
        await service.begin_totp_setup(session=db_async, user=user)
    assert user.totp_enabled
    assert user.totp_secret == "PRIVATE"


@pytest.mark.asyncio
async def test_security_status_lists_session_device_details(db_async):
    from src.auth import service
    from src.auth.models import User

    user = User(
        email="devices@example.com",
        username="devices",
        first_name="Device",
        last_name="Test",
        hashed_password="unused",
        roles=[],
    )
    db_async.add(user)
    await db_async.commit()
    await service.create_session(
        session=db_async,
        user=user,
        client_type="web",
        app_name="auth",
        user_agent="Mozilla/5.0 (Windows NT 10.0) Chrome/140.0",
        ip_address="203.0.113.7",
    )
    result = await modern.account_security(session=db_async, user=user)
    [listed] = result.sessions
    assert listed.user_agent == "Mozilla/5.0 (Windows NT 10.0) Chrome/140.0"
    assert listed.ip_address == "203.0.113.7"


@pytest.mark.asyncio
async def test_security_status_reports_when_the_password_last_changed(db_async):
    from src.auth import service
    from src.auth.models import User

    user = User(
        email="changed@example.com",
        username="changed",
        first_name="Changed",
        last_name="Test",
        hashed_password="unused",
        roles=[],
    )
    db_async.add(user)
    await db_async.commit()
    before = await modern.account_security(session=db_async, user=user)
    assert before.password_changed_at is None

    await service.set_password(
        session=db_async, user=user, new_password="a-brand-new-password"
    )
    after = await modern.account_security(session=db_async, user=user)
    assert after.password_changed_at is not None


def _mock_google(monkeypatch, handler):
    real_client = httpx.AsyncClient
    monkeypatch.setattr(
        modern.httpx,
        "AsyncClient",
        lambda **kw: real_client(transport=httpx.MockTransport(handler), **kw),
    )
    monkeypatch.setattr(modern.auth_settings, "GOOGLE_CLIENT_ID", "client-id-01")
    monkeypatch.setattr(
        modern.auth_settings, "GOOGLE_CLIENT_SECRET", SecretStr("secret-value-01")
    )


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("body", "expected"),
    [
        ({"error": "redirect_uri_mismatch"}, "redirect_uri_mismatch"),
        ({"error": "invalid_client"}, "invalid_client"),
        ({"error": "secret-value-01 leaked@example.com"}, "other"),
        ({"error": 5}, "other"),
    ],
)
async def test_google_token_exchange_failure_logs_only_status_and_enum(
    monkeypatch, caplog, body, expected
):
    _mock_google(monkeypatch, lambda _r: httpx.Response(400, json=body))
    with (
        caplog.at_level("WARNING", logger=modern.logger.name),
        pytest.raises(httpx.HTTPStatusError),
    ):
        await modern.google_claims("auth-code-01", "verifier-01")
    assert [r.getMessage() for r in caplog.records] == [
        f"Google token exchange failed: status=400 error={expected}"
    ]


@pytest.mark.asyncio
async def test_google_certificate_failure_logs_status_and_other_for_non_json(
    monkeypatch, caplog
):
    def handler(request):
        if request.url.path == "/token":
            return httpx.Response(200, json={"id_token": "token-01"})
        return httpx.Response(503, text="secret-value-01 <html>")

    _mock_google(monkeypatch, handler)
    with (
        caplog.at_level("WARNING", logger=modern.logger.name),
        pytest.raises(httpx.HTTPStatusError),
    ):
        await modern.google_claims("auth-code-01", "verifier-01")
    assert [r.getMessage() for r in caplog.records] == [
        "Google certificate fetch failed: status=503 error=other"
    ]


@pytest.mark.asyncio
async def test_google_sign_in_retires_an_attackers_unverified_registration(
    async_client, db_async, monkeypatch
):
    from sqlalchemy import select

    from src.auth.models import Session as LoginSession
    from src.auth.models import User
    from src.auth.utils import get_password_hash

    attacker = User(
        email="victim-mailbox@gmail.com",
        username="pre-hijack",
        first_name="A",
        last_name="B",
        hashed_password=get_password_hash("Attacker-password-123!"),
        registration_pending=True,
        email_verified_at=None,
    )
    db_async.add(attacker)
    await db_async.commit()
    attacker_id = attacker.id
    db_async.add(
        LoginSession(
            user_id=attacker_id,
            session_token="attacker-session-token-01",
            expires_at=modern.utc_now() + modern.timedelta(days=1),
        )
    )
    await db_async.commit()
    complete = await _google_complete(
        async_client,
        db_async,
        monkeypatch,
        {"sub": "victim-sub", "email": "victim-mailbox@gmail.com"},
    )
    assert complete.status_code == 200
    finish = await async_client.post(
        "/api/v1/auth/google/finish",
        json={"challenge": complete.json()["challenge"], "totp_code": ""},
    )
    assert finish.status_code == 200
    db_async.expire_all()
    user = await db_async.get(User, attacker_id)
    assert user.email_verified_at is not None
    assert user.password_setup_pending is True
    from src.auth.utils import verify_password

    assert not verify_password("Attacker-password-123!", user.hashed_password)
    old = (
        (
            await db_async.execute(
                select(LoginSession).where(
                    LoginSession.user_id == attacker_id,
                    LoginSession.session_token == "attacker-session-token-01",
                )
            )
        )
        .scalars()
        .all()
    )
    assert old == []
