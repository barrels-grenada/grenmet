"""A volunteer's ticket list, guest search and scan sync (#4003)."""

import uuid
from typing import Any

import httpx
import pytest
from pydantic import SecretStr
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.events import scan_keys, scan_schemas, tickets
from src.events.config import events_settings
from src.events.models import (
    Admission,
    MemberProfile,
    Order,
    ScanVolunteerInvite,
    Ticket,
)
from src.events.service import scan_sync
from src.organisations import service as organisations
from src.organisations.models import OrganisationStatus, PlatformOrganisation
from src.utils.datetime import utc_now
from tests.events.support import SessionFactory, activity_rows
from tests.events.test_paid_orders import Shop, make_user
from tests.events.test_scan_ledger import _admissions, _client, _scan, _ticket
from tests.events.test_scan_volunteers import (
    OPEN,
    ORG,
    OTHER_PHONE,
    PHONE,
    SIGNING_KEY,
    _open,
    _ready,
)
from tests.organisations.support import headers_for

VOL = "/api/v1/events/scan-volunteer"


@pytest.fixture(autouse=True)
def _signing_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(events_settings, "SCAN_SIGNING_KEY", SecretStr(SIGNING_KEY))


def _headers(token: str, device: str = PHONE) -> dict[str, str]:
    return {"X-Scan-Invite": token, "X-Scan-Device": device}


async def _post(
    path: str, token: str, *, device: str = PHONE, json: Any = None
) -> httpx.Response:
    async with _client() as client:
        return await client.post(
            f"{VOL}/{path}", headers=_headers(token, device), json=json
        )


def _token(job_id: str, invite_id: str, code: str) -> str:
    key = scan_keys.derive_invite_key(
        uuid.UUID(job_id), uuid.UUID(invite_id), signing_key=SIGNING_KEY
    )
    return scan_keys.job_token(key, code)


async def _named_ticket(
    events_db: SessionFactory, shop: Shop, db: AsyncSession, name: str
) -> str:
    user = await make_user(db)
    async with events_db() as events:
        events.add(
            MemberProfile(
                user_id=user.id, handle=f"h{uuid.uuid4().hex[:10]}", display_name=name
            )
        )
        order = Order(
            listing_id=shop.listing_id,
            user_id=user.id,
            channel="online",
            payment_method="none",
            status="confirmed",
            total_minor=0,
            collected_minor=0,
        )
        events.add(order)
        await events.flush()
        code = tickets.new_code()
        events.add(
            Ticket(
                order_id=order.id,
                listing_id=shop.listing_id,
                tier_id=shop.tier_id,
                user_id=user.id,
                code=code,
            )
        )
        await events.commit()
    return code


async def _bound(
    db: AsyncSession, events_db: SessionFactory
) -> tuple[Shop, str, dict[str, Any]]:
    shop, job_id, invite = await _ready(db, events_db)
    assert (await _open(invite["invite_token"])).status_code == 200
    return shop, job_id, invite


@pytest.mark.asyncio
async def test_volunteer_lists_and_syncs_under_the_invite_key(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop, job_id, invite = await _bound(db_async, events_db)
    code = await _ticket(events_db, shop)
    token = invite["invite_token"]
    listed = await _post("ticket-list", token)
    assert listed.status_code == 200, listed.text
    row = listed.json()["tickets"][0]
    assert set(row) == {"code", "token", "admitted"}
    assert row["token"] == _token(job_id, invite["invite_id"], code)
    # The job key's token is not the invite key's: a volunteer holds the invite key only.
    job_key = scan_keys.derive_job_key(uuid.UUID(job_id), signing_key=SIGNING_KEY)
    assert row["token"] != scan_keys.job_token(job_key, code)
    synced = await _post("scans", token, json={"scans": [_scan("v1", row["token"])]})
    assert synced.status_code == 200, synced.text
    assert synced.json()["results"][0]["outcome"] == "admitted"
    # A job-key token is refused: the server verifies under the invite key.
    other = await _ticket(events_db, shop)
    forged = scan_keys.job_token(job_key, other)
    refused = await _post("scans", token, json={"scans": [_scan("v2", forged)]})
    assert refused.json()["results"][0]["reason"] == "invalid_token"
    assert await _admissions(events_db) == 1
    async with events_db() as events:
        admission = await events.scalar(select(Admission))
    assert admission is not None
    assert str(admission.admitted_by) == invite["invite_id"]
    rows = await activity_rows(events_db, action="ticket.admitted")
    assert rows[0].actor_id is None
    assert rows[0].summary["invite_id"] == invite["invite_id"]


@pytest.mark.asyncio
async def test_revoke_bites_on_the_next_list_and_sync(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop, job_id, invite = await _bound(db_async, events_db)
    code = await _ticket(events_db, shop)
    token = invite["invite_token"]
    async with _client() as client:
        revoked = await client.post(
            f"{ORG}/events/{shop.listing_id}/scan-volunteer-invites/"
            f"{invite['invite_id']}/revoke",
            headers=headers_for(shop.owner, shop.organisation_id),
        )
    assert revoked.status_code == 200, revoked.text
    scan = _scan("v1", _token(job_id, invite["invite_id"], code))
    assert (await _post("ticket-list", token)).status_code == 410
    assert (await _post("scans", token, json={"scans": [scan]})).status_code == 410
    assert (
        await _post("guest-search", token, json={"query": "ann"})
    ).status_code == 410
    assert await _admissions(events_db) == 0


@pytest.mark.asyncio
async def test_ledger_refuses_a_scan_when_the_invite_ends_mid_call(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop, job_id, invite = await _bound(db_async, events_db)
    code = await _ticket(events_db, shop)
    key = scan_keys.derive_invite_key(
        uuid.UUID(job_id), uuid.UUID(invite["invite_id"]), signing_key=SIGNING_KEY
    )
    async with events_db() as events:
        row = await events.get(ScanVolunteerInvite, uuid.UUID(invite["invite_id"]))
        assert row is not None
        row.revoked_at = utc_now()
        await events.commit()
    async with events_db() as events:
        result = await scan_sync.admit_one(
            events,
            job_id=uuid.UUID(job_id),
            user_id=uuid.UUID(invite["invite_id"]),
            key=key,
            scan=scan_schemas.ScanSubmission(
                client_id="c1", value=scan_keys.job_token(key, code)
            ),
            invite_id=uuid.UUID(invite["invite_id"]),
        )
    assert result.outcome == "refused"
    assert result.reason == "access_ended"
    assert await _admissions(events_db) == 0


@pytest.mark.asyncio
async def test_another_device_or_unopened_link_is_refused(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop, _, invite = await _ready(db_async, events_db)
    token = invite["invite_token"]
    # Not opened yet: no device is bound, so no data.
    assert (await _post("ticket-list", token)).status_code == 403
    assert (await _open(token)).status_code == 200
    assert (await _post("ticket-list", token, device=OTHER_PHONE)).status_code == 403
    assert (
        await _post("scans", token, device=OTHER_PHONE, json={"scans": []})
    ).status_code == 403
    assert (await _post("ticket-list", "nope-nope-nope-nope")).status_code == 410
    async with _client() as client:
        assert (await client.post(f"{VOL}/ticket-list")).status_code == 401
        assert (await client.post(OPEN)).status_code == 401
    assert shop.listing_id


@pytest.mark.asyncio
async def test_guest_search_returns_short_names_only(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop, job_id, invite = await _bound(db_async, events_db)
    token = invite["invite_token"]
    ann = await _named_ticket(events_db, shop, db_async, "Ann Bryan")
    await _named_ticket(events_db, shop, db_async, "Carl Dee")
    other = await _bound(db_async, events_db)
    await _named_ticket(events_db, other[0], db_async, "Annabel Other")
    found = await _post("guest-search", token, json={"query": " ANN "})
    assert found.status_code == 200, found.text
    body = found.json()
    assert body["truncated"] is False
    assert len(body["results"]) == 1
    result = body["results"][0]
    assert set(result) == {"name", "code", "token", "admitted"}
    assert result["name"] == "Ann B."
    assert result["code"] == ann
    assert result["token"] == _token(job_id, invite["invite_id"], ann)
    short = await _post("guest-search", token, json={"query": "an"})
    assert short.json()["results"] == []
    # Searching returns nothing on a name nobody holds.
    none = await _post("guest-search", token, json={"query": "zzzz"})
    assert none.json()["results"] == []


@pytest.mark.asyncio
async def test_volunteer_headers_open_no_other_route(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    """Export, messaging guests and editing the event stay refused, and the staff
    ticket list and sync do not take the invite."""
    shop, job_id, invite = await _bound(db_async, events_db)
    headers = _headers(invite["invite_token"])
    listing = shop.listing_id
    surfaces = [
        ("POST", f"/api/v1/events/me/scan-jobs/{job_id}/ticket-list"),
        ("POST", f"/api/v1/events/me/scan-jobs/{job_id}/scans"),
        ("GET", f"{ORG}/events/{listing}/scan-log"),
        ("GET", f"{ORG}/events/{listing}/scan-volunteer-invites"),
        ("GET", f"{ORG}/events/{listing}/attendees"),
        ("GET", f"/api/v1/events/manage/{listing}/settlement.csv"),
        ("POST", f"/api/v1/events/threads/{uuid.uuid4()}/messages"),
        ("POST", f"{ORG}/events/{listing}/messages"),
        ("PATCH", f"/api/v1/events/manage/listings/{listing}"),
        ("POST", f"{ORG}/events/{listing}/cancel"),
    ]
    async with _client() as client:
        for method, url in surfaces:
            response = await client.request(method, url, headers=headers)
            assert response.status_code in (401, 403, 404, 405), (
                method,
                url,
                response.text,
            )


@pytest.mark.asyncio
async def test_suspended_or_events_off_organisation_is_refused_on_every_route(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop, _, invite = await _bound(db_async, events_db)
    token = invite["invite_token"]
    calls: list[tuple[str, dict[str, Any] | None]] = [
        ("ticket-list", None),
        ("scans", {"scans": []}),
        ("guest-search", {"query": "ann"}),
    ]
    organisation = await db_async.get(PlatformOrganisation, shop.organisation_id)
    assert organisation is not None
    organisation.status = OrganisationStatus.SUSPENDED.value
    await db_async.commit()
    assert (await _open(token)).status_code == 410
    for path, body in calls:
        assert (await _post(path, token, json=body)).status_code == 410, path
    organisation.status = OrganisationStatus.ACTIVE.value
    await db_async.commit()
    await organisations.set_app_enabled(
        db_async, organisation_id=shop.organisation_id, app_key="events", enabled=False
    )
    await db_async.commit()
    for path, body in calls:
        assert (await _post(path, token, json=body)).status_code == 410, path
    await organisations.set_app_enabled(
        db_async, organisation_id=shop.organisation_id, app_key="events", enabled=True
    )
    await db_async.commit()
    assert (await _post("ticket-list", token)).status_code == 200
