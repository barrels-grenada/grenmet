"""GMS climate data requests: stored, mailed to the inbox, confirmed to the requester."""

import uuid
from datetime import timedelta

import httpx
import pytest
from pydantic import SecretStr
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox, recipients
from src.auth import service as auth_service
from src.auth.config import auth_settings
from src.auth.permissions import seed_permissions_and_roles_async
from src.auth.utils import create_access_token
from src.contact_forms.config import contact_settings
from src.contact_forms.models import ContactDataRequest
from src.email_config import email_settings
from src.main import app
from src.notifications import service as notification_service
from src.notifications.models import OutboundEmail
from tests.conftest import EmailSendCall
from tests.email_payload import payload_html

_URL = "/api/v1/contact/data-requests"


def _payload(**overrides: object) -> dict[str, object]:
    unique = uuid.uuid4().hex[:10]
    return {
        "name": "Dr Ada Researcher",
        "email": f"ada-{unique}@example.com",
        "organisation": f"Org {unique}",
        "purpose": "Flood risk study <b>for</b> the south coast.",
        "parameters": ["rainfall", "temperature"],
        "stations": "Maurice Bishop International Airport",
        "period_start": "2000-01-01",
        "period_end": "2020-12-31",
        "data_format": "csv",
        "intended_use": "academic",
        "consent": True,
        **overrides,
    }


async def _stored(db: AsyncSession, organisation: str) -> ContactDataRequest | None:
    db.expire_all()
    return await db.scalar(
        select(ContactDataRequest).where(
            ContactDataRequest.organisation == organisation
        )
    )


async def _mails(db: AsyncSession, to_email: str) -> list[OutboundEmail]:
    db.expire_all()
    return list(
        (
            await db.scalars(
                select(OutboundEmail).where(OutboundEmail.to_email == to_email)
            )
        ).all()
    )


async def test_request_is_stored_mailed_and_confirmed(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    inbox = f"gms-{uuid.uuid4().hex[:8]}@example.com"
    monkeypatch.setattr(contact_settings, "GMS_DATA_REQUEST_RECIPIENT", inbox)
    payload = _payload()
    resp = await async_client.post(_URL, json=payload)
    assert resp.status_code == 202
    assert resp.json() == {"ok": True}

    stored = await _stored(db_async, str(payload["organisation"]))
    assert stored is not None
    assert stored.site == "gms-data-request"
    assert stored.parameters == ["rainfall", "temperature"]
    assert stored.data_format == "csv"
    assert stored.consent_at is not None

    [to_gms] = await _mails(db_async, inbox)
    assert to_gms.template == "card"
    assert to_gms.html is None
    html = payload_html({"props": to_gms.props})
    assert "<b>" not in html
    assert "&lt;b&gt;for&lt;/b&gt;" in html  # the purpose is escaped text
    assert "Purpose:" in html
    assert "Flood risk study" in html
    assert "rainfall, temperature" in html
    assert "2000-01-01 to 2020-12-31" in html
    assert "Maurice Bishop International Airport" in html
    assert "academic" in html
    assert str(payload["organisation"]) in html
    assert str(payload["email"]) in html
    [confirm] = await _mails(db_async, str(payload["email"]))
    assert confirm.transactional is True
    assert confirm.subject == "We received your climate data request"
    confirm_html = payload_html({"props": confirm.props})
    assert "Hello Dr Ada Researcher," in confirm_html
    assert "typical turnaround is 10 to 20 working days" in confirm_html
    assert "<a " not in confirm_html


async def test_without_recipient_only_confirmation_is_sent(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(contact_settings, "GMS_DATA_REQUEST_RECIPIENT", None)
    payload = _payload()
    resp = await async_client.post(_URL, json=payload)
    assert resp.status_code == 202
    assert await _stored(db_async, str(payload["organisation"])) is not None
    assert len(await _mails(db_async, str(payload["email"]))) == 1


async def test_honeypot_is_dropped_silently(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    payload = _payload(website="http://spam.example")
    resp = await async_client.post(_URL, json=payload)
    assert resp.status_code == 202
    assert await _stored(db_async, str(payload["organisation"])) is None
    assert await _mails(db_async, str(payload["email"])) == []


@pytest.mark.parametrize(
    "overrides",
    [
        {"consent": False},
        {"parameters": []},
        {"parameters": ["gold"]},
        {"period_start": "2021-01-01", "period_end": "2020-01-01"},
        {"data_format": "docx"},
        {"email": "not-an-email"},
        {"purpose": "short"},
    ],
)
async def test_invalid_requests_are_rejected(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    overrides: dict[str, object],
) -> None:
    payload = _payload(**overrides)
    resp = await async_client.post(_URL, json=payload)
    assert resp.status_code in {400, 422}
    assert await _stored(db_async, str(payload["organisation"])) is None


_ME_URL = "/api/v1/contact/me/data-requests"


def _me_payload(**overrides: object) -> dict[str, object]:
    body = _payload(**overrides)
    for key in ("name", "email"):
        body.pop(key)
    return body


async def test_me_route_requires_sign_in(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    payload = _me_payload()
    resp = await async_client.post(_ME_URL, json=payload)
    assert resp.status_code == 401
    assert await _stored(db_async, str(payload["organisation"])) is None


async def test_me_route_stores_the_account_name_and_email(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    normal_user_token_headers_async: dict[str, str],
) -> None:
    # A name or email in the body is ignored: identity is the account's.
    payload = {**_me_payload(), "name": "Someone Else", "email": "x@example.com"}
    resp = await async_client.post(
        _ME_URL, json=payload, headers=normal_user_token_headers_async
    )
    assert resp.status_code == 202
    stored = await _stored(db_async, str(payload["organisation"]))
    assert stored is not None
    assert stored.name == "Test User"
    assert stored.email == email_settings.EMAIL_TEST_USER.lower()
    [confirm] = await _mails(db_async, stored.email)
    assert confirm.subject == "We received your climate data request"


async def test_me_route_validates_the_request(
    async_client: httpx.AsyncClient,
    normal_user_token_headers_async: dict[str, str],
) -> None:
    resp = await async_client.post(
        _ME_URL,
        json=_me_payload(consent=False),
        headers=normal_user_token_headers_async,
    )
    assert resp.status_code in {400, 422}


async def test_anonymous_route_is_deprecated_and_still_works(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    paths = app.openapi()["paths"]
    assert paths["/api/v1/contact/data-requests"]["post"]["deprecated"] is True
    assert not paths[_ME_URL]["post"].get("deprecated")
    payload = _payload()
    resp = await async_client.post(_URL, json=payload)
    assert resp.status_code == 202
    assert await _stored(db_async, str(payload["organisation"])) is not None


async def test_me_route_accepts_the_gms_site_session_and_refuses_other_apps(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The GMS site signs people in through single sign-on (registry key `weather`)."""
    from tests.auth.test_app_handoff import _account_session, _redeem, _start, _state

    await seed_permissions_and_roles_async(db_async)
    secret = "weather-test-client-secret"
    monkeypatch.setattr(auth_settings, "WEATHER_SSO_CLIENT_SECRET", SecretStr(secret))
    base = "/api/v1/auth/apps/weather"
    session_secret = await _account_session(db_async, email="gms-requester@example.com")
    state = _state()
    started = await _start(async_client, session_secret, state, join=True, base=base)
    assert started.status_code == 200, started.text
    redeemed = await _redeem(
        async_client, started.json()["code"], state, base=base, secret=secret
    )
    assert redeemed.status_code == 200, redeemed.text
    payload = _me_payload()
    ok = await async_client.post(
        _ME_URL,
        json=payload,
        headers={"Authorization": f"Bearer {redeemed.json()['access_token']}"},
    )
    assert ok.status_code == 202, ok.text
    stored = await _stored(db_async, str(payload["organisation"]))
    assert stored is not None
    assert stored.email == "gms-requester@example.com"

    user = await auth_service.get_user_by_email(
        session=db_async, email="gms-requester@example.com"
    )
    assert user is not None
    events = create_access_token(user.id, timedelta(minutes=5), app="events")
    refused = await async_client.post(
        _ME_URL, json=_me_payload(), headers={"Authorization": f"Bearer {events}"}
    )
    assert refused.status_code == 401


async def test_me_route_stores_a_long_account_name_without_truncating(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    normal_user_token_headers_async: dict[str, str],
) -> None:
    """First plus last name can reach 201 characters; the column holds 255."""
    user = await auth_service.get_user_by_email(
        session=db_async, email=email_settings.EMAIL_TEST_USER
    )
    assert user is not None
    user.first_name = "A" * 100
    user.last_name = "B" * 100
    db_async.add(user)
    await db_async.commit()
    payload = _me_payload()
    resp = await async_client.post(
        _ME_URL, json=payload, headers=normal_user_token_headers_async
    )
    assert resp.status_code == 202, resp.text
    stored = await _stored(db_async, str(payload["organisation"]))
    assert stored is not None
    assert stored.name == f"{'A' * 100} {'B' * 100}"


@pytest.mark.parametrize(
    ("environment", "signed_in", "written"),
    [
        ("production", False, True),
        ("production", True, True),
        ("staging", False, False),
        ("staging", True, True),
    ],
)
async def test_outside_production_only_the_signed_in_person_is_answered(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    outbound_email_calls: list[EmailSendCall],
    normal_user_token_headers_async: dict[str, str],
    environment: str,
    signed_in: bool,
    written: bool,
) -> None:
    """In a test environment the answer to the older route follows the list of testers
    (#3041). The request is stored either way."""
    monkeypatch.setattr(email_settings, "EMAILS_FROM_EMAIL", "noreply@example.org")
    monkeypatch.setattr(email_settings, "RESEND_API_KEY", "re_test")
    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", None)
    monkeypatch.setattr(email_settings, "NON_PRODUCTION_RECIPIENTS", "tester@team.test")
    monkeypatch.setattr(recipients.settings, "ENVIRONMENT", environment)
    if signed_in:
        payload, address = _me_payload(), email_settings.EMAIL_TEST_USER.lower()
        answer = await async_client.post(
            _ME_URL, json=payload, headers=normal_user_token_headers_async
        )
    else:
        payload = _payload()
        address = str(payload["email"])
        answer = await async_client.post(_URL, json=payload)
    assert answer.status_code == 202, answer.text
    assert await _stored(db_async, str(payload["organisation"])) is not None

    await outbox.drain(db_async, only_topics=[notification_service.EMAIL_DELIVER])
    confirmations = [
        call
        for call in outbound_email_calls
        if call["email_to"] == address
        and call["subject"] == "We received your climate data request"
    ]
    assert len(confirmations) == int(written)
