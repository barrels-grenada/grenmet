"""Sign-up is the agreement to the Terms and Privacy Notice (#3419)."""

import re

import pytest
from sqlalchemy import select

from src.auth import app_service, terms
from src.auth import modern_service as modern
from src.auth.models import TermsAcceptance, User
from tests.auth.agreed import AGREED

BASE = "/api/v1/auth"
NEW_EMAIL = "agrees@example.com"


@pytest.fixture(autouse=True)
def _fixed_code(monkeypatch):
    monkeypatch.setattr(app_service, "new_code", lambda: "123456")
    monkeypatch.setattr(app_service, "send_email", lambda **_: None)


async def _code_sign_in(async_client, email, start_extra=None):
    await async_client.post(
        f"{BASE}/email-code/start", json={"email": email, **(start_extra or {})}
    )
    return await async_client.post(
        f"{BASE}/email-code/verify", json={"email": email, "code": "123456"}
    )


async def _user(db_async, email) -> User | None:
    return await db_async.scalar(select(User).where(User.email == email))


async def _rows(db_async, user_id) -> list[TermsAcceptance]:
    db_async.expire_all()
    return list(
        await db_async.scalars(
            select(TermsAcceptance).where(TermsAcceptance.user_id == user_id)
        )
    )


@pytest.mark.asyncio
async def test_email_sign_up_without_agreement_is_refused_and_creates_nothing(
    async_client, db_async
):
    refused = await _code_sign_in(async_client, NEW_EMAIL)
    assert refused.status_code == 400
    assert refused.json()["detail"] == terms.NOT_AGREED_DETAIL
    assert await _user(db_async, NEW_EMAIL) is None
    # The code was not spent: it is still the missing agreement that refuses, not
    # a wrong or used-up code.
    again = await async_client.post(
        f"{BASE}/email-code/verify", json={"email": NEW_EMAIL, "code": "123456"}
    )
    assert again.json()["detail"] == terms.NOT_AGREED_DETAIL


@pytest.mark.asyncio
async def test_a_past_published_version_never_locks_a_new_person_out(
    async_client, db_async, monkeypatch
):
    """A page one release behind sends the previous published version: the account
    is created, that version is recorded as sent, and the Agree screen follows."""
    monkeypatch.setattr(terms, "CURRENT_TERMS_VERSION", "2027-01-15")
    monkeypatch.setattr(terms, "CURRENT_PRIVACY_VERSION", "2027-01-15")
    monkeypatch.setattr(
        terms, "KNOWN_TERMS_VERSIONS", frozenset({AGREED["terms_version"]})
    )
    monkeypatch.setattr(
        terms, "KNOWN_PRIVACY_VERSIONS", frozenset({AGREED["privacy_version"]})
    )
    response = await _code_sign_in(async_client, NEW_EMAIL, AGREED)
    assert response.status_code == 200, response.text
    user = await _user(db_async, NEW_EMAIL)
    assert user is not None
    rows = await _rows(db_async, user.id)
    assert [row.terms_version for row in rows] == [AGREED["terms_version"]]
    headers = {"Authorization": f"Bearer {response.json()['access_token']}"}
    status = (await async_client.get(f"{BASE}/users/me/terms", headers=headers)).json()
    assert status["needs_acceptance"] is True
    agreed = await async_client.post(
        f"{BASE}/users/me/terms",
        json={
            "terms_version": status["terms_version"],
            "privacy_version": status["privacy_version"],
        },
        headers=headers,
    )
    assert agreed.json()["needs_acceptance"] is False


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "bad",
    [
        "0000-00-00",
        "2099-01-01",
        "2020-01-01",
        terms.CURRENT_TERMS_VERSION + "\n",
        "yes",
    ],
)
async def test_a_version_the_api_never_published_is_refused(
    async_client, db_async, bad
):
    """The API is the version source: a caller-chosen string is never stored."""
    refused = await _code_sign_in(
        async_client, NEW_EMAIL, {"terms_version": bad, "privacy_version": bad}
    )
    assert refused.status_code == 400
    assert await _user(db_async, NEW_EMAIL) is None
    assert (await db_async.scalar(select(TermsAcceptance).limit(1))) is None


@pytest.mark.asyncio
async def test_a_returning_account_cannot_record_an_unpublished_version(
    async_client, db_async
):
    first = await _code_sign_in(async_client, NEW_EMAIL, AGREED)
    assert first.status_code == 200
    second = await _code_sign_in(
        async_client,
        NEW_EMAIL,
        {"terms_version": "0000-00-00", "privacy_version": "0000-00-00"},
    )
    assert second.status_code == 200  # sign-in itself is never blocked
    user = await _user(db_async, NEW_EMAIL)
    assert user is not None
    assert {row.terms_version for row in await _rows(db_async, user.id)} == {
        AGREED["terms_version"]
    }


@pytest.mark.asyncio
async def test_an_older_published_version_never_becomes_the_newest_row(
    async_client, db_async, monkeypatch
):
    """Two published versions: a returning sign-in from a page one release behind
    sends the older one. It records nothing, so the Agree screen does not return."""
    older = AGREED
    newer = {"terms_version": "2027-01-15", "privacy_version": "2027-01-15"}
    monkeypatch.setattr(
        terms, "KNOWN_TERMS_VERSIONS", frozenset({older["terms_version"]})
    )
    monkeypatch.setattr(
        terms, "KNOWN_PRIVACY_VERSIONS", frozenset({older["privacy_version"]})
    )
    monkeypatch.setattr(terms, "CURRENT_TERMS_VERSION", newer["terms_version"])
    monkeypatch.setattr(terms, "CURRENT_PRIVACY_VERSION", newer["privacy_version"])
    first = await _code_sign_in(async_client, NEW_EMAIL, newer)
    assert first.status_code == 200, first.text
    user = await _user(db_async, NEW_EMAIL)
    assert user is not None
    user_id = user.id
    again = await _code_sign_in(async_client, NEW_EMAIL, older)
    assert again.status_code == 200, again.text
    assert [row.terms_version for row in await _rows(db_async, user_id)] == [
        newer["terms_version"]
    ]
    headers = {"Authorization": f"Bearer {again.json()['access_token']}"}
    status = await async_client.get(f"{BASE}/users/me/terms", headers=headers)
    assert status.json()["needs_acceptance"] is False


@pytest.mark.asyncio
async def test_a_sign_in_without_versions_still_works_then_gate_asks(
    async_client, db_async
):
    """The page could not fetch the versions: an existing account signs in with
    nothing sent, records nothing, and the gate sends it to the Agree screen."""
    first = await _code_sign_in(async_client, NEW_EMAIL, AGREED)
    assert first.status_code == 200
    user = await _user(db_async, NEW_EMAIL)
    assert user is not None
    user_id = user.id
    for row in await _rows(db_async, user_id):
        await db_async.delete(row)
    await db_async.commit()
    again = await _code_sign_in(async_client, NEW_EMAIL)
    assert again.status_code == 200
    assert await _rows(db_async, user_id) == []
    headers = {"Authorization": f"Bearer {again.json()['access_token']}"}
    status = await async_client.get(f"{BASE}/users/me/terms", headers=headers)
    assert status.json()["needs_acceptance"] is True


@pytest.mark.asyncio
@pytest.mark.usefixtures("db_async")
async def test_the_current_versions_are_public(async_client):
    response = await async_client.get(f"{BASE}/terms/current")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == AGREED


@pytest.mark.asyncio
async def test_no_agreement_row_is_written_before_the_second_factor(
    async_client, db_async
):
    first = await _code_sign_in(async_client, NEW_EMAIL, AGREED)
    assert first.status_code == 200
    user = await _user(db_async, NEW_EMAIL)
    assert user is not None
    for row in await _rows(db_async, user.id):
        await db_async.delete(row)
    user.totp_enabled = True
    db_async.add(user)
    await db_async.commit()
    refused = await _code_sign_in(async_client, NEW_EMAIL, AGREED)
    assert refused.status_code != 200
    assert await _rows(db_async, user.id) == []


@pytest.mark.asyncio
async def test_agreement_rows_cannot_be_deleted_with_the_account_row(
    async_client, db_async
):
    from sqlalchemy.exc import IntegrityError

    await _code_sign_in(async_client, NEW_EMAIL, AGREED)
    user = await _user(db_async, NEW_EMAIL)
    assert user is not None
    await db_async.delete(user)
    with pytest.raises(IntegrityError):
        await db_async.commit()
    await db_async.rollback()


@pytest.mark.asyncio
async def test_email_sign_up_records_versions_and_time(async_client, db_async):
    response = await _code_sign_in(async_client, NEW_EMAIL, AGREED)
    assert response.status_code == 200, response.text
    user = await _user(db_async, NEW_EMAIL)
    assert user is not None
    rows = await _rows(db_async, user.id)
    assert len(rows) == 1
    assert rows[0].terms_version == terms.CURRENT_TERMS_VERSION
    assert rows[0].privacy_version == terms.CURRENT_PRIVACY_VERSION
    assert rows[0].source == terms.SOURCE_SIGN_UP
    assert rows[0].accepted_at is not None
    headers = {"Authorization": f"Bearer {response.json()['access_token']}"}
    status = await async_client.get(f"{BASE}/users/me/terms", headers=headers)
    assert status.status_code == 200
    assert status.json()["needs_acceptance"] is False


@pytest.mark.asyncio
async def test_google_sign_up_without_agreement_is_refused(
    async_client, db_async, monkeypatch
):
    from tests.auth.test_modern_auth import _google_complete, _users_with_email

    email = "google-no-agree@example.org"
    refused = await _google_complete(
        async_client,
        db_async,
        monkeypatch,
        {"sub": "no-agree-sub", "email": email},
        agreed=False,
    )
    assert refused.status_code == 400
    assert refused.json()["detail"] == terms.NOT_AGREED_DETAIL
    assert await _users_with_email(db_async, email) == []


@pytest.mark.asyncio
async def test_google_sign_up_records_the_agreement(
    async_client, db_async, monkeypatch
):
    from tests.auth.test_modern_auth import _google_complete

    email = "google-agrees@example.org"
    response = await _google_complete(
        async_client, db_async, monkeypatch, {"sub": "agree-sub", "email": email}
    )
    assert response.status_code == 200
    user = await _user(db_async, email)
    assert user is not None
    user_id = user.id
    # Nothing is recorded until the sign-in is finished (any second factor passed).
    assert await _rows(db_async, user_id) == []
    finish = await async_client.post(
        f"{BASE}/google/finish",
        json={"challenge": response.json()["challenge"], "totp_code": ""},
    )
    assert finish.status_code == 200
    assert [row.source for row in await _rows(db_async, user_id)] == [
        terms.SOURCE_SIGN_UP
    ]


@pytest.mark.asyncio
async def test_failed_google_finish_leaves_no_row_and_the_gate_asks(
    async_client, db_async, monkeypatch
):
    """`google_complete` commits the account, `google_finish` never runs: no sign-up
    row is written, and the account's next sign-in lands on the Agree screen."""
    from tests.auth.test_modern_auth import _google_complete

    email = "google-unfinished@example.org"
    response = await _google_complete(
        async_client, db_async, monkeypatch, {"sub": "unfinished-sub", "email": email}
    )
    assert response.status_code == 200
    user = await _user(db_async, email)
    assert user is not None
    user_id = user.id
    assert await _rows(db_async, user_id) == []
    # The account is later signed in by email code, sending no versions.
    again = await _code_sign_in(async_client, email)
    assert again.status_code == 200, again.text
    assert await _rows(db_async, user_id) == []
    headers = {"Authorization": f"Bearer {again.json()['access_token']}"}
    status = await async_client.get(f"{BASE}/users/me/terms", headers=headers)
    assert status.json()["needs_acceptance"] is True


@pytest.mark.asyncio
async def test_google_start_keeps_the_versions_for_the_callback(
    async_client, db_async, monkeypatch
):
    monkeypatch.setattr(modern, "google_ready", lambda: None)
    monkeypatch.setattr(modern.auth_settings, "GOOGLE_CLIENT_ID", "id.example.test")
    monkeypatch.setattr(modern.auth_settings, "GOOGLE_REDIRECT_URI", "https://x/cb")
    started = await async_client.post(
        f"{BASE}/google/start", json={"browser_binding": "a" * 64, **AGREED}
    )
    assert started.status_code == 200
    state = re.search(r"state=([^&]+)", started.json()["authorization_url"])
    assert state is not None
    challenge = await modern.peek(db_async, state.group(1), "google")
    assert challenge.data["terms_version"] == terms.CURRENT_TERMS_VERSION
    assert challenge.data["privacy_version"] == terms.CURRENT_PRIVACY_VERSION


@pytest.mark.asyncio
async def test_a_new_version_shows_the_agree_screen_once(
    async_client, db_async, monkeypatch
):
    response = await _code_sign_in(async_client, NEW_EMAIL, AGREED)
    headers = {"Authorization": f"Bearer {response.json()['access_token']}"}
    monkeypatch.setattr(terms, "CURRENT_TERMS_VERSION", "2027-01-15")

    status = await async_client.get(f"{BASE}/users/me/terms", headers=headers)
    assert status.json()["needs_acceptance"] is True
    assert status.json()["accepted_terms_version"] == AGREED["terms_version"]

    # An old page still showing the previous version cannot agree to the new one.
    stale = await async_client.post(
        f"{BASE}/users/me/terms", json=AGREED, headers=headers
    )
    assert stale.status_code == 409

    shown = {
        "terms_version": "2027-01-15",
        "privacy_version": AGREED["privacy_version"],
    }
    accepted = await async_client.post(
        f"{BASE}/users/me/terms", json=shown, headers=headers
    )
    assert accepted.status_code == 200
    assert accepted.json()["needs_acceptance"] is False
    again = await async_client.post(
        f"{BASE}/users/me/terms", json=shown, headers=headers
    )
    assert again.status_code == 200
    user = await _user(db_async, NEW_EMAIL)
    assert user is not None
    rows = await _rows(db_async, user.id)
    # Sign-up row plus one re-accept row; agreeing twice added nothing.
    assert sorted(row.source for row in rows) == [
        terms.SOURCE_RE_ACCEPT,
        terms.SOURCE_SIGN_UP,
    ]


@pytest.mark.asyncio
async def test_an_account_with_no_record_needs_to_agree(async_client, db_async):
    response = await _code_sign_in(async_client, NEW_EMAIL, AGREED)
    headers = {"Authorization": f"Bearer {response.json()['access_token']}"}
    user = await _user(db_async, NEW_EMAIL)
    assert user is not None
    for row in await _rows(db_async, user.id):
        await db_async.delete(row)
    await db_async.commit()
    status = await async_client.get(f"{BASE}/users/me/terms", headers=headers)
    assert status.json()["needs_acceptance"] is True
    assert status.json()["accepted_at"] is None


@pytest.mark.asyncio
@pytest.mark.usefixtures("db_async")
async def test_the_terms_routes_need_a_signed_in_account(async_client):
    assert (await async_client.get(f"{BASE}/users/me/terms")).status_code == 401
    assert (
        await async_client.post(f"{BASE}/users/me/terms", json=AGREED)
    ).status_code == 401
