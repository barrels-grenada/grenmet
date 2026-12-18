"""Volunteer invite links for one Scan job and one device (#4003, ADR-0076 amendment 2)."""

import hashlib
import uuid
from datetime import timedelta
from typing import Any

import httpx
import pytest
from pydantic import SecretStr
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.events import scan_keys
from src.events.config import events_settings
from src.events.models import Listing, ScanVolunteerInvite
from src.main import app
from src.utils.datetime import utc_now
from tests.events.support import SessionFactory, activity_rows
from tests.events.test_paid_orders import Shop, _shop, make_user
from tests.organisations.support import headers_for

ORG = "/api/v1/events/org"
OPEN = "/api/v1/events/scan-volunteer/open"
SIGNING_KEY = "scan-signing-test-key-0123456789abcdef"
PHONE = "phone-one-0123456789abcdef"
OTHER_PHONE = "phone-two-0123456789abcdef"


@pytest.fixture(autouse=True)
def _signing_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(events_settings, "SCAN_SIGNING_KEY", SecretStr(SIGNING_KEY))


def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    )


async def _job(shop: Shop) -> str:
    async with _client() as client:
        response = await client.post(
            f"{ORG}/events/{shop.listing_id}/scan-jobs",
            headers=headers_for(shop.owner, shop.organisation_id),
        )
    assert response.status_code == 201, response.text
    job_id: str = response.json()["job_id"]
    return job_id


async def _invite(shop: Shop, job_id: str) -> httpx.Response:
    async with _client() as client:
        return await client.post(
            f"{ORG}/events/{shop.listing_id}/scan-jobs/{job_id}/volunteer-invites",
            headers=headers_for(shop.owner, shop.organisation_id),
        )


async def _open(token: str | None, device: str | None = PHONE) -> httpx.Response:
    headers = {}
    if token is not None:
        headers["X-Scan-Invite"] = token
    if device is not None:
        headers["X-Scan-Device"] = device
    async with _client() as client:
        return await client.post(OPEN, headers=headers)


async def _ready(
    db: AsyncSession, events_db: SessionFactory
) -> tuple[Shop, str, dict[str, Any]]:
    shop = await _shop(db, events_db)
    job_id = await _job(shop)
    response = await _invite(shop, job_id)
    assert response.status_code == 201, response.text
    return shop, job_id, response.json()


@pytest.mark.asyncio
async def test_invite_is_hashed_at_rest_short_lived_and_audited(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop, _, body = await _ready(db_async, events_db)
    token = body["invite_token"]
    assert body["invite_link"].endswith(f"/volunteer#invite={token}")
    async with events_db() as events:
        invite = await events.scalar(select(ScanVolunteerInvite))
        assert invite is not None
        assert invite.token_hash == hashlib.sha256(token.encode()).hexdigest()
        assert token not in str(
            [getattr(invite, c.name) for c in ScanVolunteerInvite.__table__.columns]
        )
        assert invite.organisation_id == shop.organisation_id
        assert invite.device_hash is None
        listing = await events.get(Listing, shop.listing_id)
        assert listing is not None
        # Access ends shortly after the event does, never before it.
        assert listing.ends_at < invite.access_expires_at
        assert invite.access_expires_at - listing.ends_at <= timedelta(hours=3)
        assert invite.invite_expires_at - invite.created_at <= timedelta(hours=24)
    rows = await activity_rows(events_db, action="scan_volunteer.invited")
    assert [r.actor_id for r in rows] == [shop.owner.id]
    assert token not in str(rows[0].__dict__)


@pytest.mark.asyncio
async def test_first_device_binds_and_gets_the_job_key_only(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    _, job_id, body = await _ready(db_async, events_db)
    first = await _open(body["invite_token"])
    assert first.status_code == 200, first.text
    session = first.json()
    assert session["job_id"] == job_id
    assert session["event_title"] == "Paid Fete"
    assert session["verification_key"] == scan_keys.encode_key(
        scan_keys.derive_invite_key(uuid.UUID(job_id), uuid.UUID(body["invite_id"]))
    )
    # Never the key staff devices get for the same job.
    assert session["verification_key"] != scan_keys.encode_key(
        scan_keys.derive_job_key(uuid.UUID(job_id))
    )
    assert SIGNING_KEY not in first.text
    # The same device may sync again.
    assert (await _open(body["invite_token"])).status_code == 200
    # A second device is refused, and so is a wrong token.
    refused = await _open(body["invite_token"], OTHER_PHONE)
    assert refused.status_code == 403
    assert (await _open("x" * 43)).status_code == 410
    async with events_db() as events:
        invite = await events.scalar(select(ScanVolunteerInvite))
        assert invite is not None
        assert invite.device_hash == hashlib.sha256(PHONE.encode()).hexdigest()
        assert PHONE not in str(
            [getattr(invite, c.name) for c in ScanVolunteerInvite.__table__.columns]
        )
    bound = await activity_rows(events_db, action="scan_volunteer.bound")
    assert len(bound) == 1
    assert bound[0].actor_id is None
    assert bound[0].entity_id == body["invite_id"]


@pytest.mark.asyncio
async def test_missing_credentials_are_401(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    _, _, body = await _ready(db_async, events_db)
    assert (await _open(None)).status_code == 401
    assert (await _open(body["invite_token"], None)).status_code == 401
    assert (await _open(body["invite_token"], "short")).status_code == 401


@pytest.mark.asyncio
async def test_revoke_cuts_the_device_off_on_its_next_call(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop, _, body = await _ready(db_async, events_db)
    assert (await _open(body["invite_token"])).status_code == 200
    url = f"{ORG}/events/{shop.listing_id}/scan-volunteer-invites/{body['invite_id']}/revoke"
    async with _client() as client:
        headers = headers_for(shop.owner, shop.organisation_id)
        assert (await client.post(url, headers=headers)).status_code == 200
        assert (await client.post(url, headers=headers)).status_code == 200
        assert (await client.post(url)).status_code == 401
    assert (await _open(body["invite_token"])).status_code == 410
    assert len(await activity_rows(events_db, action="scan_volunteer.revoked")) == 1


@pytest.mark.asyncio
async def test_a_revoked_link_cannot_be_first_opened(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop, _, body = await _ready(db_async, events_db)
    async with _client() as client:
        await client.post(
            f"{ORG}/events/{shop.listing_id}/scan-volunteer-invites/{body['invite_id']}/revoke",
            headers=headers_for(shop.owner, shop.organisation_id),
        )
    gone = await _open(body["invite_token"])
    assert gone.status_code == 410
    # Pins the shared EventsGrantGone default text and code for volunteers.
    assert gone.json()["code"] == "SCAN_GRANT_GONE"
    assert gone.json()["detail"] == "This link has expired or is no longer valid."


@pytest.mark.asyncio
async def test_expired_unopened_link_and_ended_event_are_gone(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    _, _, unopened = await _ready(db_async, events_db)
    _, _, opened = await _ready(db_async, events_db)
    assert (await _open(opened["invite_token"])).status_code == 200
    async with events_db() as events:
        for invite in (await events.scalars(select(ScanVolunteerInvite))).all():
            if invite.id == uuid.UUID(unopened["invite_id"]):
                invite.invite_expires_at = utc_now() - timedelta(seconds=1)
            else:
                invite.access_expires_at = utc_now() - timedelta(seconds=1)
        await events.commit()
    assert (await _open(unopened["invite_token"])).status_code == 410
    ended = await _open(opened["invite_token"])
    assert ended.status_code == 410
    assert ended.json()["code"] == "SCAN_GRANT_GONE"
    assert ended.json()["detail"] == "This link has expired or is no longer valid."


@pytest.mark.asyncio
async def test_invite_is_org_scoped(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    mine = await _shop(db_async, events_db)
    theirs = await _shop(db_async, events_db)
    their_job = await _job(theirs)
    async with _client() as client:
        url = (
            f"{ORG}/events/{theirs.listing_id}/scan-jobs/{their_job}/volunteer-invites"
        )
        # Another organisation's caller, and the wrong event for the job.
        crossed = await client.post(
            url, headers=headers_for(mine.owner, mine.organisation_id)
        )
        assert crossed.status_code == 404
        wrong_event = await client.post(
            f"{ORG}/events/{mine.listing_id}/scan-jobs/{their_job}/volunteer-invites",
            headers=headers_for(mine.owner, mine.organisation_id),
        )
        assert wrong_event.status_code == 404
        assert (await client.post(url)).status_code == 401
        stranger = await make_user(db_async)
        denied = await client.post(
            url, headers=headers_for(stranger, theirs.organisation_id)
        )
        assert denied.status_code in (403, 404)
        # Revoking another organisation's invite is a 404.
        ok = await _invite(theirs, their_job)
        revoke = await client.post(
            f"{ORG}/events/{theirs.listing_id}/scan-volunteer-invites/"
            f"{ok.json()['invite_id']}/revoke",
            headers=headers_for(mine.owner, mine.organisation_id),
        )
        assert revoke.status_code == 404


@pytest.mark.asyncio
async def test_no_invite_for_an_ended_event(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    job_id = await _job(shop)
    async with events_db() as events:
        listing = await events.get(Listing, shop.listing_id)
        assert listing is not None
        listing.starts_at = utc_now() - timedelta(hours=10)
        listing.ends_at = utc_now() - timedelta(hours=5)
        await events.commit()
    assert (await _invite(shop, job_id)).status_code == 409


@pytest.mark.asyncio
async def test_invite_is_503_without_a_signing_key(
    db_async: AsyncSession,
    events_db: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    shop = await _shop(db_async, events_db)
    job_id = await _job(shop)
    monkeypatch.setattr(events_settings, "SCAN_SIGNING_KEY", None)
    assert (await _invite(shop, job_id)).status_code == 503


@pytest.mark.asyncio
async def test_volunteer_credential_is_refused_on_export_messaging_and_edit(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    """The volunteer can scan and search guests only: every other surface refuses."""
    shop, _, body = await _ready(db_async, events_db)
    assert (await _open(body["invite_token"])).status_code == 200
    volunteer = {"X-Scan-Invite": body["invite_token"], "X-Scan-Device": PHONE}
    listing = shop.listing_id
    surfaces = [
        ("GET", f"/api/v1/events/manage/{listing}/settlement.csv"),
        ("GET", f"{ORG}/events/{listing}/attendees"),
        ("GET", f"{ORG}/events/{listing}/orders"),
        ("POST", f"/api/v1/events/threads/{uuid.uuid4()}/messages"),
        ("PATCH", "/api/v1/events/manage/organiser"),
        ("POST", "/api/v1/events/manage/listings"),
        ("POST", f"{ORG}/events/{listing}/cancel"),
        ("POST", f"{ORG}/events/{listing}/scan-jobs"),
    ]
    async with _client() as client:
        for method, url in surfaces:
            response = await client.request(method, url, headers=volunteer)
            assert response.status_code in (401, 403), (method, url, response.text)


async def _list(
    shop: Shop, *, user: Any = None, org: str | None = None
) -> httpx.Response:
    async with _client() as client:
        return await client.get(
            f"{ORG}/events/{shop.listing_id}/scan-volunteer-invites",
            headers=headers_for(user or shop.owner, org or shop.organisation_id),
        )


@pytest.mark.asyncio
async def test_list_shows_state_and_never_the_secret(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop, job_id, created = await _ready(db_async, events_db)
    empty = await _list(await _shop(db_async, events_db))
    assert empty.json() == {
        "open_job_id": None,
        "can_invite": True,
        "invites": [],
    }

    first = (await _list(shop)).json()
    assert first["open_job_id"] == job_id
    assert first["can_invite"] is True
    (row,) = first["invites"]
    assert row["invite_id"] == created["invite_id"]
    assert row["bound"] is False
    assert row["revoked"] is False
    assert set(row) == {
        "invite_id",
        "job_id",
        "created_at",
        "bound",
        "open_by",
        "access_until",
        "revoked",
    }
    assert created["invite_token"] not in (await _list(shop)).text

    assert (await _open(created["invite_token"])).status_code == 200
    async with _client() as client:
        await client.post(
            f"{ORG}/events/{shop.listing_id}/scan-volunteer-invites/"
            f"{created['invite_id']}/revoke",
            headers=headers_for(shop.owner, shop.organisation_id),
        )
    (after,) = (await _list(shop)).json()["invites"]
    assert after["bound"] is True
    assert after["revoked"] is True


@pytest.mark.asyncio
async def test_list_names_no_open_job_once_it_has_ended(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop, job_id, _ = await _ready(db_async, events_db)
    async with _client() as client:
        ended = await client.post(
            f"{ORG}/events/{shop.listing_id}/scan-jobs/{job_id}/end",
            headers=headers_for(shop.owner, shop.organisation_id),
        )
    assert ended.status_code == 200
    assert (await _list(shop)).json()["open_job_id"] is None


@pytest.mark.asyncio
async def test_list_is_org_scoped(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    mine = await _shop(db_async, events_db)
    theirs, _, _ = await _ready(db_async, events_db)
    assert (
        await _list(theirs, user=mine.owner, org=mine.organisation_id)
    ).status_code == 404
    async with _client() as client:
        anon = await client.get(
            f"{ORG}/events/{theirs.listing_id}/scan-volunteer-invites"
        )
    assert anon.status_code == 401
    stranger = await make_user(db_async)
    denied = await _list(theirs, user=stranger, org=theirs.organisation_id)
    assert denied.status_code in (403, 404)


@pytest.mark.asyncio
async def test_list_offers_no_job_once_the_event_is_over(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop, job_id, _ = await _ready(db_async, events_db)
    assert (await _list(shop)).json()["open_job_id"] == job_id
    async with events_db() as events:
        listing = await events.get(Listing, shop.listing_id)
        assert listing is not None
        listing.starts_at = utc_now() - timedelta(hours=10)
        listing.ends_at = utc_now() - timedelta(hours=5)
        await events.commit()
    body = (await _list(shop)).json()
    assert body["open_job_id"] is None
    assert body["can_invite"] is False
    async with _client() as client:
        refused = await client.post(
            f"{ORG}/events/{shop.listing_id}/scan-jobs",
            headers=headers_for(shop.owner, shop.organisation_id),
        )
    assert refused.status_code == 409
    assert refused.json()["code"] == "SCAN_JOB_ENDED"
    assert len(body["invites"]) == 1
