"""Scan jobs and single-use grant links (#4002, ADR-0076 amendment 2)."""

import base64
import hashlib
import uuid
from datetime import timedelta

import httpx
import pytest
from cryptography.fernet import Fernet
from pydantic import SecretStr
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import service as auth_service
from src.auth import totp
from src.auth.config import auth_settings
from src.auth.models import User
from src.auth.utils import create_access_token
from src.events import scan_keys
from src.events.config import events_settings
from src.events.models import Listing, ScanGrant, ScanJob
from src.events.service import scan_jobs
from src.main import app
from src.organisations import service as organisations
from src.organisations.models import (
    MembershipRole,
    OrganisationStatus,
    PlatformOrganisation,
)
from src.utils import signed_token
from src.utils.datetime import utc_now
from tests.events.support import SessionFactory, activity_rows
from tests.events.test_paid_orders import Shop, _shop, make_user
from tests.factories import assign_role, make_role_with_permission
from tests.organisations.support import headers_for, make_org

ORG = "/api/v1/events/org"
REDEEM = "/api/v1/events/me/scan-grants/redeem"
SIGNING_KEY = "scan-signing-test-key-0123456789abcdef"


@pytest.fixture(autouse=True)
def _totp_keys(monkeypatch: pytest.MonkeyPatch) -> None:
    """So a test can enrol an authenticator for a ticketing session."""
    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )


@pytest.fixture(autouse=True)
def _signing_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(events_settings, "SCAN_SIGNING_KEY", SecretStr(SIGNING_KEY))


def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    )


async def _create(shop: Shop) -> httpx.Response:
    async with _client() as client:
        return await client.post(
            f"{ORG}/events/{shop.listing_id}/scan-jobs",
            headers=headers_for(shop.owner, shop.organisation_id),
        )


async def _redeem(user_headers: dict[str, str], token: str) -> httpx.Response:
    async with _client() as client:
        return await client.post(REDEEM, headers=user_headers, json={"token": token})


def _b64(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


# --- keys ----------------------------------------------------------------------------


def test_job_key_is_derived_per_job_and_never_the_application_secret() -> None:
    first, second = uuid.uuid4(), uuid.uuid4()
    key = scan_keys.derive_job_key(first, signing_key=SIGNING_KEY)
    assert len(key) == scan_keys.KEY_BYTES
    assert key == scan_keys.derive_job_key(first, signing_key=SIGNING_KEY)
    assert key != scan_keys.derive_job_key(second, signing_key=SIGNING_KEY)
    assert key != scan_keys.derive_job_key(first, signing_key="another-signing-key")
    secret = auth_settings.SECRET_KEY.get_secret_value()
    assert secret.encode() not in key
    assert key != secret.encode()[: len(key)]


def test_job_token_known_answer_matches_the_device_format() -> None:
    job = uuid.UUID("11111111-2222-3333-4444-555555555555")
    key = scan_keys.derive_job_key(job, signing_key=SIGNING_KEY)
    token = scan_keys.job_token(key, "ABCDEFGHJK")
    prefix, code, tag = token.split(".")
    assert (prefix, code) == ("BS1", "ABCDEFGHJK")
    # The device computes HMAC-SHA256 over "<purpose>:<code>" and keeps 12 bytes.
    expected = signed_token.tag(
        key, b"events-scan-ticket:ABCDEFGHJK", length=12, encoding="b64url"
    )
    assert tag == expected
    assert (
        scan_keys.job_token(
            scan_keys.derive_job_key(uuid.uuid4(), signing_key=SIGNING_KEY),
            "ABCDEFGHJK",
        )
        != token
    )


# --- create --------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_create_returns_a_short_lived_link_and_stores_only_a_hash(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    response = await _create(shop)
    assert response.status_code == 201, response.text
    body = response.json()
    token = body["grant_token"]
    assert body["grant_link"].endswith(f"/open#grant={token}")
    assert body["state"] == "open"
    async with events_db() as events:
        job = await events.get(ScanJob, uuid.UUID(body["job_id"]))
        assert job is not None
        assert job.organisation_id == shop.organisation_id
        assert job.created_by == shop.owner.id
        assert job.listing_id == shop.listing_id
        grant = await events.scalar(select(ScanGrant).where(ScanGrant.job_id == job.id))
        assert grant is not None
        assert grant.token_hash == hashlib.sha256(token.encode()).hexdigest()
        assert token not in str(
            [getattr(grant, c.name) for c in ScanGrant.__table__.columns]
        )
        lifetime = grant.expires_at - grant.created_at
        assert timedelta(minutes=1) <= lifetime <= timedelta(minutes=30)
    rows = await activity_rows(events_db, action="scan_job.created")
    assert [r.entity_id for r in rows] == [body["job_id"]]
    assert rows[0].actor_id == shop.owner.id


@pytest.mark.asyncio
async def test_create_needs_sign_in_and_the_door_key(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    outsider = await make_user(db_async)
    async with _client() as client:
        url = f"{ORG}/events/{shop.listing_id}/scan-jobs"
        assert (await client.post(url)).status_code == 401
        # Not a member of the organisation.
        denied = await client.post(
            url, headers=headers_for(outsider, shop.organisation_id)
        )
        assert denied.status_code in (403, 404)


@pytest.mark.asyncio
async def test_create_for_another_organisations_event_is_404(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    mine = await _shop(db_async, events_db)
    theirs = await _shop(db_async, events_db)
    async with _client() as client:
        response = await client.post(
            f"{ORG}/events/{theirs.listing_id}/scan-jobs",
            headers=headers_for(mine.owner, mine.organisation_id),
        )
    assert response.status_code == 404
    async with events_db() as events:
        assert await events.scalar(select(ScanJob.id)) is None


@pytest.mark.asyncio
async def test_create_is_503_without_a_signing_key(
    db_async: AsyncSession,
    events_db: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(events_settings, "SCAN_SIGNING_KEY", None)
    shop = await _shop(db_async, events_db)
    response = await _create(shop)
    assert response.status_code == 503
    async with events_db() as events:
        assert await events.scalar(select(ScanJob.id)) is None


# --- redeem --------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_redeem_gives_the_job_key_once_and_never_the_application_secret(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    created = (await _create(shop)).json()
    door = await make_user(db_async)
    org = await make_org(
        db_async,
        "Door Crew",
        members=((door, MembershipRole.MEMBER),),
        apps=("events",),
    )
    del org  # a member of a different organisation
    owner_headers = headers_for(shop.owner)
    first = await _redeem(owner_headers, created["grant_token"])
    assert first.status_code == 200, first.text
    body = first.json()
    job_id = uuid.UUID(created["job_id"])
    assert body["job_id"] == created["job_id"]
    assert body["organisation_id"] == shop.organisation_id
    assert body["event_title"] == "Paid Fete"
    assert _b64(body["verification_key"]) == scan_keys.derive_job_key(job_id)
    assert body["token_format"] == {
        "prefix": "BS1",
        "purpose": "events-scan-ticket",
        "tag_bytes": 12,
    }
    secret = auth_settings.SECRET_KEY.get_secret_value()
    assert secret not in first.text
    assert SIGNING_KEY not in first.text
    # Reuse fails, whoever tries.
    second = await _redeem(owner_headers, created["grant_token"])
    assert second.status_code == 410
    assert second.json()["code"] == "SCAN_GRANT_USED"
    assert (await _redeem(headers_for(door), created["grant_token"])).status_code == 410
    opened = await activity_rows(events_db, action="scan_job.opened")
    assert [r.actor_id for r in opened] == [shop.owner.id]


@pytest.mark.asyncio
async def test_redeem_by_an_account_outside_the_organisation_is_refused_and_keeps_the_link(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    created = (await _create(shop)).json()
    other = await _shop(db_async, events_db)
    refused = await _redeem(headers_for(other.owner), created["grant_token"])
    assert refused.status_code == 403
    assert refused.json()["code"] == "SCAN_WRONG_ORGANISATION"
    stranger = await make_user(db_async)
    outsider = await _redeem(headers_for(stranger), created["grant_token"])
    assert outsider.status_code == 403
    assert outsider.json()["code"] == "SCAN_WRONG_ORGANISATION"
    # The rightful member can still open it: a refusal did not burn the link.
    ok = await _redeem(headers_for(shop.owner), created["grant_token"])
    assert ok.status_code == 200


@pytest.mark.asyncio
async def test_redeem_needs_sign_in(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    token = (await _create(shop)).json()["grant_token"]
    async with _client() as client:
        assert (await client.post(REDEEM, json={"token": token})).status_code == 401


@pytest.mark.asyncio
async def test_an_expired_link_is_gone(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    created = (await _create(shop)).json()
    async with events_db() as events:
        grant = await events.scalar(select(ScanGrant))
        assert grant is not None
        grant.expires_at = utc_now() - timedelta(seconds=1)
        await events.commit()
    response = await _redeem(headers_for(shop.owner), created["grant_token"])
    assert response.status_code == 410
    assert response.json()["code"] == "SCAN_GRANT_GONE"
    assert created["grant_token"] not in response.text


@pytest.mark.asyncio
async def test_a_lost_race_is_gone_when_the_link_expired_and_used_when_taken(
    db_async: AsyncSession,
    events_db: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    shop = await _shop(db_async, events_db)
    created = (await _create(shop)).json()
    real_consume = scan_jobs._consume

    async def expire_then_lose(
        db: AsyncSession, grant_id: uuid.UUID, user_id: uuid.UUID
    ) -> bool:
        del db, grant_id, user_id
        async with events_db() as events:
            grant = await events.scalar(select(ScanGrant))
            assert grant is not None
            grant.expires_at = utc_now() - timedelta(seconds=1)
            await events.commit()
        return False

    monkeypatch.setattr(scan_jobs, "_consume", expire_then_lose)
    expired = await _redeem(headers_for(shop.owner), created["grant_token"])
    assert expired.status_code == 410
    assert expired.json()["code"] == "SCAN_GRANT_GONE"

    # A genuine double redeem still says used.
    monkeypatch.setattr(scan_jobs, "_consume", real_consume)
    second = (await _create(shop)).json()
    assert (
        await _redeem(headers_for(shop.owner), second["grant_token"])
    ).status_code == 200
    again = await _redeem(headers_for(shop.owner), second["grant_token"])
    assert again.json()["code"] == "SCAN_GRANT_USED"


@pytest.mark.asyncio
async def test_a_lost_race_is_used_when_another_device_took_the_link(
    db_async: AsyncSession,
    events_db: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    shop = await _shop(db_async, events_db)
    created = (await _create(shop)).json()

    async def other_device_wins(
        db: AsyncSession, grant_id: uuid.UUID, user_id: uuid.UUID
    ) -> bool:
        del db, grant_id
        async with events_db() as events:
            grant = await events.scalar(select(ScanGrant))
            assert grant is not None
            grant.redeemed_at = utc_now()
            grant.redeemed_by = user_id
            await events.commit()
        return False

    monkeypatch.setattr(scan_jobs, "_consume", other_device_wins)
    response = await _redeem(headers_for(shop.owner), created["grant_token"])
    assert response.status_code == 410
    assert response.json()["code"] == "SCAN_GRANT_USED"


@pytest.mark.asyncio
async def test_a_lost_race_is_gone_when_the_purge_deleted_the_grant(
    db_async: AsyncSession,
    events_db: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    shop = await _shop(db_async, events_db)
    created = (await _create(shop)).json()

    async def purged_then_lose(
        db: AsyncSession, grant_id: uuid.UUID, user_id: uuid.UUID
    ) -> bool:
        del db, user_id
        async with events_db() as events:
            await events.execute(delete(ScanGrant).where(ScanGrant.id == grant_id))
            await events.commit()
        return False

    monkeypatch.setattr(scan_jobs, "_consume", purged_then_lose)
    response = await _redeem(headers_for(shop.owner), created["grant_token"])
    assert response.status_code == 410
    assert response.json()["code"] == "SCAN_GRANT_GONE"


@pytest.mark.asyncio
async def test_an_unknown_token_is_gone(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    response = await _redeem(headers_for(shop.owner), "x" * 43)
    assert response.status_code == 410
    # Unknown answers exactly like expired: a guessed token learns nothing.
    assert response.json()["code"] == "SCAN_GRANT_GONE"
    short = await _redeem(headers_for(shop.owner), "short")
    assert short.status_code == 422


# --- redeem checks the organisation like create does (#4002 follow-up) ---------------


@pytest.mark.asyncio
async def test_redeem_is_refused_for_a_suspended_organisation_and_keeps_the_link(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    created = (await _create(shop)).json()
    organisation = await db_async.get(PlatformOrganisation, shop.organisation_id)
    assert organisation is not None
    organisation.status = OrganisationStatus.SUSPENDED.value
    await db_async.commit()
    refused = await _redeem(headers_for(shop.owner), created["grant_token"])
    assert refused.status_code == 403
    assert refused.json()["code"] == "SCAN_ORGANISATION_UNAVAILABLE"
    organisation.status = OrganisationStatus.ACTIVE.value
    await db_async.commit()
    assert (
        await _redeem(headers_for(shop.owner), created["grant_token"])
    ).status_code == 200


@pytest.mark.asyncio
async def test_redeem_is_refused_when_the_events_app_is_switched_off(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    created = (await _create(shop)).json()
    await organisations.set_app_enabled(
        db_async, organisation_id=shop.organisation_id, app_key="events", enabled=False
    )
    await db_async.commit()
    refused = await _redeem(headers_for(shop.owner), created["grant_token"])
    assert refused.status_code == 403
    await organisations.set_app_enabled(
        db_async, organisation_id=shop.organisation_id, app_key="events", enabled=True
    )
    await db_async.commit()
    assert (
        await _redeem(headers_for(shop.owner), created["grant_token"])
    ).status_code == 200


@pytest.mark.asyncio
async def test_redeem_by_a_member_without_the_door_role_says_so(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    created = (await _create(shop)).json()
    plain = await make_user(db_async)
    await organisations.add_member(
        db_async,
        organisation_id=shop.organisation_id,
        user_id=plain.id,
        role=MembershipRole.MEMBER,
    )
    await db_async.commit()
    refused = await _redeem(headers_for(plain), created["grant_token"])
    assert refused.status_code == 403
    assert refused.json()["code"] == "SCAN_NO_DOOR_ROLE"
    assert (
        await _redeem(headers_for(shop.owner), created["grant_token"])
    ).status_code == 200


def _close_window(listing: Listing) -> None:
    """Move the event so far into the past that its Scan access window is over."""
    ended = utc_now() - timedelta(minutes=scan_jobs.ACCESS_GRACE_MINUTES + 1)
    listing.starts_at = ended - timedelta(hours=2)
    listing.ends_at = ended


async def _app_headers(
    db: AsyncSession,
    user: User,
    app: str,
    *,
    role_key: str | None,
    mfa: bool = False,
) -> dict[str, str]:
    """A live app session as the app's own sign-in creates it; ``mfa`` enrols an
    authenticator and stamps the session as passed."""
    row = await db.get(User, user.id)
    assert row is not None
    if mfa:
        row.totp_secret = totp.encrypt_secret(totp.generate_secret())
        row.totp_enabled = True
    if role_key is not None:
        role, _ = await make_role_with_permission(db, role_key)
        await assign_role(db, user=row, role=role)
    session_row, _ = await auth_service.create_session(
        session=db,
        user=row,
        app_name=app,
        enforce_approval=False,
        mfa_verified_at=utc_now() if mfa else None,
    )
    await db.commit()
    token = create_access_token(
        user.id,
        timedelta(minutes=auth_settings.ACCESS_TOKEN_EXPIRE_MINUTES),
        app=app,
        session_id=str(session_row.id),
    )
    return {"Authorization": f"Bearer {token}"}


@pytest.mark.asyncio
async def test_redeem_accepts_a_ticketing_session_and_a_pending_registration(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    """The Scan PWA signs in as ``ticketing`` (ADR-0076 amendment 2); a registration
    awaiting staff approval does not block, as on the org routes."""
    shop = await _shop(db_async, events_db)
    created = (await _create(shop)).json()
    door = await make_user(db_async)
    await organisations.add_member(
        db_async,
        organisation_id=shop.organisation_id,
        user_id=door.id,
        role=MembershipRole.OWNER,
    )
    row = await db_async.get(User, door.id)
    assert row is not None
    row.registration_pending = True
    await db_async.commit()
    headers = await _app_headers(
        db_async, door, "ticketing", role_key="app.ticketing.access", mfa=True
    )
    opened = await _redeem(headers, created["grant_token"])
    assert opened.status_code == 200, opened.text
    assert opened.json()["job_id"] == created["job_id"]


@pytest.mark.asyncio
async def test_redeem_refuses_another_apps_session_and_keeps_the_link(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    created = (await _create(shop)).json()
    headers = await _app_headers(
        db_async, shop.owner, "bookings", role_key="app.bookings.access"
    )
    refused = await _redeem(headers, created["grant_token"])
    assert refused.status_code == 401
    assert (
        await _redeem(headers_for(shop.owner), created["grant_token"])
    ).status_code == 200


@pytest.mark.asyncio
async def test_a_ticketing_session_of_another_organisations_member_is_refused(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    created = (await _create(shop)).json()
    outsider = await make_user(db_async)
    await make_org(
        db_async,
        "Other Door Crew",
        members=((outsider, MembershipRole.OWNER),),
        apps=("events",),
    )
    headers = await _app_headers(
        db_async, outsider, "ticketing", role_key="app.ticketing.access", mfa=True
    )
    refused = await _redeem(headers, created["grant_token"])
    assert refused.status_code == 403
    assert refused.json()["code"] == "SCAN_WRONG_ORGANISATION"


@pytest.mark.asyncio
async def test_redeem_is_gone_once_the_events_access_window_has_closed(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    created = (await _create(shop)).json()
    async with events_db() as events:
        listing = await events.get(Listing, shop.listing_id)
        assert listing is not None
        _close_window(listing)
        await events.commit()
    gone = await _redeem(headers_for(shop.owner), created["grant_token"])
    assert gone.status_code == 410
    assert gone.json()["code"] == "SCAN_GRANT_GONE"


@pytest.mark.asyncio
@pytest.mark.parametrize("how", ["job_ended", "window_closed"])
async def test_a_job_ended_between_the_read_and_the_consume_loses_the_race(
    db_async: AsyncSession,
    events_db: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
    how: str,
) -> None:
    shop = await _shop(db_async, events_db)
    created = (await _create(shop)).json()
    real_consume = scan_jobs._consume

    async def end_then_consume(
        db: AsyncSession, grant_id: uuid.UUID, user_id: uuid.UUID
    ) -> bool:
        async with events_db() as events:
            if how == "job_ended":
                job = await events.scalar(select(ScanJob))
                assert job is not None
                job.state = "ended"
            else:
                listing = await events.get(Listing, shop.listing_id)
                assert listing is not None
                _close_window(listing)
            await events.commit()
        return await real_consume(db, grant_id, user_id)

    monkeypatch.setattr(scan_jobs, "_consume", end_then_consume)
    response = await _redeem(headers_for(shop.owner), created["grant_token"])
    assert response.status_code == 410
    assert response.json()["code"] == "SCAN_GRANT_GONE"
    async with events_db() as events:
        grant = await events.scalar(select(ScanGrant))
        assert grant is not None
        assert grant.redeemed_at is None


# --- ending a job ---------------------------------------------------------------------


async def _end(
    shop: Shop, job_id: str, *, headers: dict[str, str] | None = None
) -> httpx.Response:
    async with _client() as client:
        return await client.post(
            f"{ORG}/events/{shop.listing_id}/scan-jobs/{job_id}/end",
            headers=headers or headers_for(shop.owner, shop.organisation_id),
        )


@pytest.mark.asyncio
async def test_ending_a_job_blocks_new_redeems_and_is_audited_once(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    created = (await _create(shop)).json()
    ended = await _end(shop, created["job_id"])
    assert ended.status_code == 200, ended.text
    assert ended.json()["state"] == "ended"
    assert ended.json()["job_id"] == created["job_id"]
    async with events_db() as events:
        job = await events.scalar(select(ScanJob))
        assert job is not None
        assert job.state == "ended"
    # The unredeemed link no longer opens the job.
    assert (
        await _redeem(headers_for(shop.owner), created["grant_token"])
    ).status_code == 410
    # Ending again is a no-op: one audit row.
    assert (await _end(shop, created["job_id"])).status_code == 200
    rows = await activity_rows(events_db, action="scan_job.ended")
    assert [r.actor_id for r in rows] == [shop.owner.id]


@pytest.mark.asyncio
async def test_ending_needs_the_door_key_and_the_right_organisation(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    created = (await _create(shop)).json()
    async with _client() as client:
        anonymous = await client.post(
            f"{ORG}/events/{shop.listing_id}/scan-jobs/{created['job_id']}/end"
        )
    assert anonymous.status_code == 401
    other = await _shop(db_async, events_db)
    foreign = await _end(
        shop,
        created["job_id"],
        headers=headers_for(other.owner, other.organisation_id),
    )
    assert foreign.status_code == 404
    unknown = await _end(shop, str(uuid.uuid4()))
    assert unknown.status_code == 404
    async with events_db() as events:
        job = await events.scalar(select(ScanJob))
        assert job is not None
        assert job.state == "open"


# --- housekeeping ---------------------------------------------------------------------


@pytest.mark.asyncio
async def test_purge_deletes_expired_and_used_grants_and_keeps_live_ones(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    used = (await _create(shop)).json()
    expired = (await _create(shop)).json()
    live = (await _create(shop)).json()
    assert (
        await _redeem(headers_for(shop.owner), used["grant_token"])
    ).status_code == 200
    async with events_db() as events:
        grant = await events.scalar(
            select(ScanGrant).where(ScanGrant.job_id == uuid.UUID(expired["job_id"]))
        )
        assert grant is not None
        grant.expires_at = utc_now() - timedelta(hours=2)
        await events.commit()
    assert await scan_jobs.purge_grants(db_async) == 2
    async with events_db() as events:
        left = (await events.scalars(select(ScanGrant.job_id))).all()
        assert left == [uuid.UUID(live["job_id"])]
        # Jobs stay: the device key derives from the job id and the ledger refers to it.
        assert len((await events.scalars(select(ScanJob.id))).all()) == 3
