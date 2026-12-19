"""What an app reads, asked once on first use (ADR-0072 decision 2, #2541).

By default a self-service app receives the person's id, name and email, never
``is_superuser``. Every other field it declares in ``AppDefinition.profile_fields``
(``photo``, ``phone``) reaches it only after the person agreed on the consent
screen. The consent is stored on the connection with the list it showed, so a
changed list asks again, and Leave withdraws every grant.
"""

from dataclasses import replace
from typing import get_args

import pytest
from pydantic import SecretStr
from sqlalchemy import select

from src.audit.models import AuditEntry
from src.auth import app_consent, apps, service
from src.auth.app_schemas import ConsentFieldName, ProfileFieldName
from src.auth.apps import PROFILE_FIELD_MENU, AppDefinition
from src.auth.config import auth_settings
from src.auth.models import AppConnection, AppFieldGrant, User, UserImage
from src.utils.datetime import utc_now
from tests.auth.test_app_handoff import (
    CLIENT_SECRET,
    _account_session,
    _redeem,
    _state,
)

EVENTS = "/api/v1/auth/apps/events"
BOOKINGS = "/api/v1/auth/apps/bookings"
CONTROL = "/api/v1/auth/apps/barrels-admin"
ACCOUNT_APPS = "/api/v1/auth/account/apps"
PHONE = "+14735550101"


@pytest.fixture
async def seeded(monkeypatch, db_async):
    from src.auth import app_service
    from src.auth.permissions import seed_permissions_and_roles_async

    await seed_permissions_and_roles_async(db_async)
    for name in (
        "EVENTS_SSO_CLIENT_SECRET",
        "BOOKINGS_SSO_CLIENT_SECRET",
        "BARRELS_ADMIN_SSO_CLIENT_SECRET",
    ):
        monkeypatch.setattr(auth_settings, name, SecretStr(CLIENT_SECRET))
    monkeypatch.setattr(app_service, "send_email", lambda **_: None)


def _declare(monkeypatch, revision: int = 1, **fields: tuple[str, ...]) -> None:
    """Make the registry declare these fields, at this revision, for these apps."""
    original = apps._apps

    def patched() -> dict[str, AppDefinition]:
        registry = original()
        for key, declared in fields.items():
            registry[key] = replace(
                registry[key],
                profile_fields=declared,
                profile_fields_revision=revision,
            )
        return registry

    monkeypatch.setattr(apps, "_apps", patched)


async def _start(async_client, secret, state, *, base=EVENTS, consent=None):
    body: dict = {"session_token": secret, "state": state}
    if consent is not None:
        body["consent_fields"], body["consent_version"] = consent
    return await async_client.post(f"{base}/handoff", json=body)


async def _sign_in(async_client, secret, *, base=EVENTS, consent=None):
    state = _state()
    started = await _start(async_client, secret, state, base=base, consent=consent)
    assert started.status_code == 200, started.text
    redeemed = await _redeem(async_client, started.json()["code"], state, base=base)
    assert redeemed.status_code == 200, redeemed.text
    return redeemed.json()


async def _status(async_client, secret, app_key="events"):
    return await async_client.post(
        f"{ACCOUNT_APPS}/{app_key}/consent", json={"session_token": secret}
    )


async def _user(db_async, email="staffer@example.com") -> User:
    user = await db_async.scalar(select(User).where(User.email == email))
    assert user is not None
    return user


def _asks(response) -> bool:
    return (
        response.status_code == 409
        and response.json().get("code") == app_consent.CONSENT_REQUIRED_CODE
    )


def test_the_registry_offers_only_the_fixed_menu():
    events = apps.get_app("events")
    with pytest.raises(ValueError, match="menu"):
        replace(events, profile_fields=("national_id",))  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="twice"):
        replace(events, profile_fields=("photo", "photo"))
    with pytest.raises(ValueError, match="staff"):
        replace(apps.get_app("gaa-admin"), profile_fields=("photo",))
    # The API's field names are the registry's menu, after the defaults.
    assert get_args(ProfileFieldName) == PROFILE_FIELD_MENU
    assert get_args(ConsentFieldName) == (
        *app_consent.DEFAULT_FIELDS,
        *PROFILE_FIELD_MENU,
    )
    with pytest.raises(ValueError, match="revision"):
        replace(events, profile_fields_revision=0)
    # Every real app keeps the default: nothing beyond id, name and email yet.
    assert all(not app.profile_fields for app in apps.all_apps())


#: Every declared list each app has had, oldest first, as (revision, fields). To
#: change an app's ``profile_fields``, raise its ``profile_fields_revision`` by one
#: and append the new pair here; never edit or remove an entry, so a list that
#: returns to an earlier shape still gets a new consent version (#2541).
FIELD_HISTORY: dict[str, list[tuple[int, tuple[str, ...]]]] = {}


def test_declared_field_lists_only_move_forward():
    for app in apps.all_apps():
        history = FIELD_HISTORY.get(app.key, [])
        if not history:
            assert not app.profile_fields, f"{app.key}: add it to FIELD_HISTORY"
            assert app.profile_fields_revision == 1, app.key
            continue
        assert history[-1] == (app.profile_fields_revision, app.profile_fields)
        revisions = [revision for revision, _ in history]
        assert revisions == list(range(1, len(history) + 1)), app.key


@pytest.mark.asyncio
async def test_first_use_asks_and_second_use_does_not(
    async_client, db_async, seeded, monkeypatch
):
    _ = seeded
    _declare(monkeypatch, events=("photo",))
    secret = await _account_session(db_async)

    first = await _start(async_client, secret, _state())
    assert _asks(first), first.text

    status = (await _status(async_client, secret)).json()
    assert status["consent_required"] is True
    assert status["fields"] == ["name", "email", "photo"]
    assert status["version"] == "1:name,email,photo"
    assert status["granted_fields"] == []

    await _sign_in(async_client, secret, consent=(["photo"], status["version"]))

    second = await _start(async_client, secret, _state())
    assert second.status_code == 200, second.text
    status = (await _status(async_client, secret)).json()
    assert status["consent_required"] is False
    assert status["granted_fields"] == ["photo"]
    assert status["consented_at"] is not None

    user = await _user(db_async)
    connection = await db_async.scalar(
        select(AppConnection).where(
            AppConnection.user_id == user.id, AppConnection.removed_at.is_(None)
        )
    )
    assert connection is not None
    assert connection.consent_fields == "1:name,email,photo"
    audit = await db_async.scalar(
        select(AuditEntry).where(
            AuditEntry.action == "app_consent",
            AuditEntry.entity_id == str(user.id),
        )
    )
    assert audit is not None


@pytest.mark.asyncio
async def test_a_bookings_sign_in_without_photo_consent_returns_no_photo(
    async_client, db_async, seeded, monkeypatch
):
    _ = seeded
    _declare(monkeypatch, bookings=("photo", "phone"))
    secret = await _account_session(db_async)
    user = await _user(db_async)
    user.phone_e164 = PHONE
    user.phone_verified_at = utc_now()
    db_async.add(UserImage(user_id=user.id, object_key=f"users/{user.id}/p/abc"))
    db_async.add(user)
    await db_async.commit()

    version = "1:name,email,photo,phone"
    body = await _sign_in(
        async_client, secret, base=BOOKINGS, consent=(["phone"], version)
    )
    assert body["user"]["has_photo"] is None
    assert body["user"]["phone"] == PHONE
    assert body["user"]["email"] == "staffer@example.com"

    # Granting the photo too shows it.
    body = await _sign_in(
        async_client, secret, base=BOOKINGS, consent=(["phone", "photo"], version)
    )
    assert body["user"]["has_photo"] is True

    # Declining it on a later consent withdraws the earlier grant.
    body = await _sign_in(
        async_client, secret, base=BOOKINGS, consent=(["phone"], version)
    )
    assert body["user"]["has_photo"] is None
    withdrawn = await db_async.scalar(
        select(AppFieldGrant).where(
            AppFieldGrant.field == "photo", AppFieldGrant.withdrawn_at.is_not(None)
        )
    )
    assert withdrawn is not None


@pytest.mark.asyncio
async def test_a_changed_field_list_asks_again(
    async_client, db_async, seeded, monkeypatch
):
    _ = seeded
    _declare(monkeypatch, events=("photo",))
    secret = await _account_session(db_async)
    await _sign_in(async_client, secret, consent=(["photo"], "1:name,email,photo"))
    assert (await _start(async_client, secret, _state())).status_code == 200

    _declare(monkeypatch, revision=2, events=("photo", "phone"))
    again = await _start(async_client, secret, _state())
    assert _asks(again), again.text
    # A screen showing the old list is not consent to the new one.
    stale = await _start(
        async_client, secret, _state(), consent=(["photo"], "1:name,email,photo")
    )
    assert _asks(stale), stale.text
    await _sign_in(
        async_client, secret, consent=(["photo"], "2:name,email,photo,phone")
    )
    assert (await _start(async_client, secret, _state())).status_code == 200


@pytest.mark.asyncio
async def test_an_undeclared_field_cannot_be_granted(
    async_client, db_async, seeded, monkeypatch
):
    _ = seeded
    _declare(monkeypatch, events=("photo",))
    secret = await _account_session(db_async)
    response = await _start(
        async_client, secret, _state(), consent=(["phone"], "1:name,email,photo")
    )
    assert response.status_code == 400, response.text
    half = await async_client.post(
        f"{EVENTS}/handoff",
        json={"session_token": secret, "state": _state(), "consent_fields": []},
    )
    assert half.status_code == 422


@pytest.mark.asyncio
async def test_leave_then_reuse_asks_again(async_client, db_async, seeded, monkeypatch):
    _ = seeded
    _declare(monkeypatch, events=("photo",))
    secret = await _account_session(db_async)
    await _sign_in(async_client, secret, consent=(["photo"], "1:name,email,photo"))

    left = await async_client.post(
        f"{ACCOUNT_APPS}/events/leave", json={"session_token": secret}
    )
    assert left.status_code == 200, left.text
    open_grants = await db_async.scalar(
        select(AppFieldGrant).where(AppFieldGrant.withdrawn_at.is_(None))
    )
    assert open_grants is None

    again = await _start(async_client, secret, _state())
    assert _asks(again), again.text
    status = (await _status(async_client, secret)).json()
    assert status["consent_required"] is True
    assert status["granted_fields"] == []


@pytest.mark.asyncio
async def test_account_deletion_withdraws_every_grant(
    async_client, db_async, seeded, monkeypatch
):
    _ = seeded
    _declare(monkeypatch, events=("photo",))
    secret = await _account_session(db_async)
    await _sign_in(async_client, secret, consent=(["photo"], "1:name,email,photo"))
    user = await _user(db_async)
    await service.delete_user(session=db_async, user=user)
    open_grants = await db_async.scalar(
        select(AppFieldGrant).where(AppFieldGrant.withdrawn_at.is_(None))
    )
    assert open_grants is None


@pytest.mark.asyncio
async def test_consent_is_private_to_each_person(
    async_client, db_async, seeded, monkeypatch
):
    _ = seeded
    _declare(monkeypatch, events=("photo",))
    alice = await _account_session(db_async, email="alice@example.com")
    bob = await _account_session(db_async, email="bob@example.com")
    await _sign_in(async_client, alice, consent=(["photo"], "1:name,email,photo"))

    bobs = (await _status(async_client, bob)).json()
    assert bobs["consent_required"] is True
    assert bobs["granted_fields"] == []
    assert bobs["consented_at"] is None
    assert _asks(await _start(async_client, bob, _state()))


@pytest.mark.asyncio
async def test_consent_status_needs_the_account_session(
    async_client, db_async, seeded, monkeypatch
):
    _ = seeded
    _declare(monkeypatch, events=("photo",))
    assert (await _status(async_client, "not-a-session")).status_code == 401
    # An app's own session is not the account session.
    secret = await _account_session(db_async)
    body = await _sign_in(
        async_client, secret, consent=(["photo"], "1:name,email,photo")
    )
    refused = await _status(async_client, body["session_token"])
    assert refused.status_code == 401
    assert (await _status(async_client, secret, "nope")).status_code == 404


@pytest.mark.asyncio
async def test_apps_that_declare_nothing_never_ask(async_client, db_async, seeded):
    _ = seeded
    secret = await _account_session(db_async)
    started = await _start(async_client, secret, _state())
    assert started.status_code == 200, started.text
    status = (await _status(async_client, secret)).json()
    assert status["consent_required"] is False
    assert status["fields"] == ["name", "email"]


@pytest.mark.asyncio
async def test_self_service_apps_never_receive_is_superuser(
    async_client, db_async, seeded
):
    _ = seeded
    secret = await _account_session(db_async, email="owner@example.com")
    user = await _user(db_async, "owner@example.com")
    user.is_superuser = True
    db_async.add(user)
    await db_async.commit()

    body = await _sign_in(async_client, secret)
    assert body["user"]["is_superuser"] is False
    assert body["user"]["has_photo"] is None
    assert body["user"]["phone"] is None
    headers = {"Authorization": f"Bearer {body['access_token']}"}
    me = await async_client.get(f"{EVENTS}/me", headers=headers)
    assert me.status_code == 200, me.text
    assert me.json()["is_superuser"] is False

    refreshed = await async_client.post(
        "/api/v1/auth/sessions/refresh", json={"session_token": body["session_token"]}
    )
    assert refreshed.status_code == 200, refreshed.text
    assert refreshed.json()["user"]["is_superuser"] is False
    exchanged = await async_client.post(
        "/api/v1/auth/sessions/access-token",
        json={"session_token": refreshed.json()["session_token"]},
    )
    assert exchanged.status_code == 200, exchanged.text
    assert exchanged.json()["user"]["is_superuser"] is False


@pytest.mark.asyncio
async def test_staff_apps_keep_their_projection(async_client, db_async, seeded):
    _ = seeded
    secret = await _account_session(db_async, email="owner@example.com")
    user = await _user(db_async, "owner@example.com")
    user.is_superuser = True
    user.phone_e164 = PHONE
    user.phone_verified_at = utc_now()
    db_async.add(user)
    await db_async.commit()

    body = await _sign_in(async_client, secret, base=CONTROL)
    assert body["session"]["app_name"] == "barrels-admin"
    assert body["user"]["is_superuser"] is True
    assert body["user"]["email"] == "owner@example.com"
    assert body["user"]["phone"] is None
    assert body["user"]["has_photo"] is None
    status = (await _status(async_client, secret, "barrels-admin")).json()
    assert status["consent_required"] is False
    assert status["fields"] == []


@pytest.mark.asyncio
async def test_a_removed_then_re_added_field_asks_again(
    async_client, db_async, seeded, monkeypatch
):
    _ = seeded
    _declare(monkeypatch, events=("photo",))
    secret = await _account_session(db_async)
    user = await _user(db_async)
    db_async.add(UserImage(user_id=user.id, object_key=f"users/{user.id}/p/abc"))
    await db_async.commit()
    body = await _sign_in(
        async_client, secret, consent=(["photo"], "1:name,email,photo")
    )
    assert body["user"]["has_photo"] is True

    # The app stops asking for the photo, then asks for it again. Nobody signed in
    # in between, so the old grant is still open in the table.
    _declare(monkeypatch, revision=2, events=())
    _declare(monkeypatch, revision=3, events=("photo",))
    again = await _start(async_client, secret, _state())
    assert _asks(again), again.text
    status = (await _status(async_client, secret)).json()
    assert status["version"] == "3:name,email,photo"
    assert status["consent_required"] is True
    assert status["granted_fields"] == []
    # The app's live session reads no photo until the person answers again.
    refreshed = await async_client.post(
        "/api/v1/auth/sessions/refresh", json={"session_token": body["session_token"]}
    )
    assert refreshed.status_code == 200, refreshed.text
    assert refreshed.json()["user"]["has_photo"] is None


@pytest.mark.asyncio
async def test_a_concurrent_answer_does_not_fail_on_the_open_grant(
    db_async, seeded, monkeypatch
):
    """Two answers racing: the second still sees no grant, then inserts after the
    first committed one. The partial unique index must not turn that into a 500."""
    _ = seeded
    _declare(monkeypatch, events=("photo",))
    await _account_session(db_async)
    user = await _user(db_async)
    events = apps.get_app("events")
    for _attempt in range(2):
        await app_consent.record(
            db_async,
            user=user,
            app=events,
            fields=["photo"],
            shown_version="1:name,email,photo",
            source="sign_in",
        )
        await db_async.commit()

    async def stale(*_args, **_kwargs):
        return []

    monkeypatch.setattr(app_consent, "_granted", stale)
    await app_consent.record(
        db_async,
        user=user,
        app=events,
        fields=["photo"],
        shown_version="1:name,email,photo",
        source="sign_in",
    )
    await db_async.commit()
    open_rows = (
        await db_async.scalars(
            select(AppFieldGrant).where(AppFieldGrant.withdrawn_at.is_(None))
        )
    ).all()
    assert [row.field for row in open_rows] == ["photo"]
