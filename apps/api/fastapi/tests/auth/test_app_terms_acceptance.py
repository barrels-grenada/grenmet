"""The app-scoped email-code sign-up records the agreement like the account's (#3444)."""

import pytest
from sqlalchemy import select

from src.auth import app_service, terms
from src.auth.models import TermsAcceptance, User
from src.models import Message
from tests.auth.agreed import AGREED

BASE = "/api/v1/auth/apps/events"
EMAIL = "events-agrees@example.com"


@pytest.fixture(autouse=True)
async def _seeded(monkeypatch, db_async):
    from src.auth.permissions import seed_permissions_and_roles_async

    await seed_permissions_and_roles_async(db_async)
    monkeypatch.setattr(app_service, "new_code", lambda: "123456")
    monkeypatch.setattr(app_service, "send_email", lambda **_: None)


async def _sign_in(async_client, extra=None):
    start = await async_client.post(
        f"{BASE}/email-code/start", json={"email": EMAIL, **(extra or {})}
    )
    assert start.status_code == 200, start.text
    return await async_client.post(
        f"{BASE}/email-code/verify", json={"email": EMAIL, "code": "123456"}
    )


async def _rows(db_async) -> list[TermsAcceptance]:
    db_async.expire_all()
    user = await db_async.scalar(select(User).where(User.email == EMAIL))
    assert user is not None
    return list(
        await db_async.scalars(
            select(TermsAcceptance).where(TermsAcceptance.user_id == user.id)
        )
    )


@pytest.mark.asyncio
async def test_events_sign_up_records_versions_and_source(async_client, db_async):
    response = await _sign_in(async_client, AGREED)
    assert response.status_code == 200, response.text
    rows = await _rows(db_async)
    assert [(r.terms_version, r.privacy_version, r.source) for r in rows] == [
        (AGREED["terms_version"], AGREED["privacy_version"], terms.SOURCE_SIGN_UP)
    ]


@pytest.mark.asyncio
async def test_events_sign_up_without_versions_records_nothing(async_client, db_async):
    """Until every form sends versions, a sign-up without them still works; the
    Agree screen at the hub catches that account at its first sign-in."""
    response = await _sign_in(async_client)
    assert response.status_code == 200, response.text
    assert await _rows(db_async) == []


@pytest.mark.asyncio
async def test_events_never_records_an_unpublished_version(async_client, db_async):
    response = await _sign_in(
        async_client, {"terms_version": "1999-01-01", "privacy_version": "1999-01-01"}
    )
    assert response.status_code == 200, response.text
    assert await _rows(db_async) == []


@pytest.mark.asyncio
async def test_no_row_before_the_second_factor_passes(async_client, db_async):
    first = await _sign_in(async_client, AGREED)
    assert first.status_code == 200
    user = await db_async.scalar(select(User).where(User.email == EMAIL))
    assert user is not None
    user.totp_enabled = True
    db_async.add(user)
    await db_async.commit()
    before = len(await _rows(db_async))
    # A fresh code for a returning account with a second factor, none supplied.
    await async_client.post(f"{BASE}/email-code/start", json={"email": EMAIL, **AGREED})
    refused = await async_client.post(
        f"{BASE}/email-code/verify", json={"email": EMAIL, "code": "123456"}
    )
    assert refused.status_code != 200
    assert len(await _rows(db_async)) == before


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("app_key", "passed"), [("events", True), ("shopkeeper", False)]
)
async def test_only_a_form_with_the_agreement_line_passes_versions_on(
    async_client, monkeypatch, app_key, passed
):
    """Another person's start request cannot write a consent record for an app
    whose form never shows the agreement line (#3695)."""
    seen = {}

    async def fake_start(**kwargs):
        seen["agreement"] = kwargs["agreement"]
        return Message(message="sent")

    monkeypatch.setattr(app_service, "email_code_start", fake_start)
    response = await async_client.post(
        f"/api/v1/auth/apps/{app_key}/email-code/start",
        json={"email": EMAIL, **AGREED},
    )
    assert response.status_code == 200, response.text
    assert (seen["agreement"] is not None) is passed
