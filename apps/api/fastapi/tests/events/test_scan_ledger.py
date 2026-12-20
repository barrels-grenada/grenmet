"""Scan ticket list and sync: the server door ledger decides (#4004)."""

import asyncio
import uuid
from datetime import timedelta
from typing import Any

import httpx
import pytest
from cryptography.fernet import Fernet
from pydantic import SecretStr
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.config import auth_settings
from src.auth.models import User
from src.events import scan_keys, tickets
from src.events.config import events_settings
from src.events.models import Admission, Listing, Order, ScanGrant, ScanJob, Ticket
from src.events.service import scan_jobs
from src.main import app
from src.organisations.models import MembershipRole
from src.rate_limit import limiter
from src.utils.datetime import utc_now
from tests.events.support import SessionFactory, activity_rows
from tests.events.test_paid_orders import Shop, _shop, make_user
from tests.events.test_scan_jobs import (
    _app_headers,
    _close_window,
    _create,
    _redeem,
)
from tests.organisations.support import headers_for, make_org
from tests.utils.lock_waits import wait_until_blocked

ORG = "/api/v1/events/org"
ME = "/api/v1/events/me"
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


async def _job(shop: Shop) -> str:
    async with _client() as client:
        response = await client.post(
            f"{ORG}/events/{shop.listing_id}/scan-jobs",
            headers=headers_for(shop.owner, shop.organisation_id),
        )
    assert response.status_code == 201, response.text
    return response.json()["job_id"]


async def _end(shop: Shop, job_id: str) -> None:
    async with _client() as client:
        response = await client.post(
            f"{ORG}/events/{shop.listing_id}/scan-jobs/{job_id}/end",
            headers=headers_for(shop.owner, shop.organisation_id),
        )
    assert response.status_code == 200, response.text


async def _ticket(
    events_db: SessionFactory, shop: Shop, *, status: str = "valid"
) -> str:
    async with events_db() as events:
        order = Order(
            listing_id=shop.listing_id,
            user_id=None,
            channel="outlet",
            payment_method="cash_outlet",
            status="confirmed",
            total_minor=0,
            collected_minor=0,
            buyer_name="Walk-in",
        )
        events.add(order)
        await events.flush()
        code = tickets.new_code()
        events.add(
            Ticket(
                order_id=order.id,
                listing_id=shop.listing_id,
                tier_id=shop.tier_id,
                code=code,
                status=status,
            )
        )
        await events.commit()
        return code


async def _list(
    shop: Shop, job_id: str, *, headers: dict[str, str] | None = None
) -> httpx.Response:
    async with _client() as client:
        return await client.post(
            f"{ME}/scan-jobs/{job_id}/ticket-list",
            headers=headers or headers_for(shop.owner),
        )


async def _sync(
    shop: Shop,
    job_id: str,
    scans: list[dict[str, Any]],
    *,
    headers: dict[str, str] | None = None,
) -> httpx.Response:
    async with _client() as client:
        return await client.post(
            f"{ME}/scan-jobs/{job_id}/scans",
            headers=headers or headers_for(shop.owner),
            json={"scans": scans},
        )


def _token(job_id: str, code: str) -> str:
    key = scan_keys.derive_job_key(uuid.UUID(job_id), signing_key=SIGNING_KEY)
    return scan_keys.job_token(key, code)


def _scan(client_id: str, value: str) -> dict[str, Any]:
    return {"client_id": client_id, "value": value}


async def _admissions(events_db: SessionFactory) -> int:
    async with events_db() as events:
        return int(
            await events.scalar(select(func.count()).select_from(Admission)) or 0
        )


# --- ticket list ----------------------------------------------------------------------


@pytest.mark.asyncio
async def test_list_holds_codes_and_tokens_only_for_valid_tickets(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    job = await _job(shop)
    good = await _ticket(events_db, shop)
    await _ticket(events_db, shop, status="cancelled")
    other = await _shop(db_async, events_db)
    await _ticket(events_db, other)
    response = await _list(shop, job)
    assert response.status_code == 200, response.text
    body = response.json()
    assert [row["code"] for row in body["tickets"]] == [good]
    assert body["tickets"][0]["token"] == _token(job, good)
    assert body["tickets"][0]["admitted"] is False
    # Nothing but the code, the token and the admitted flag: no personal data.
    assert set(body["tickets"][0]) == {"code", "token", "admitted"}
    assert body["job_id"] == job


@pytest.mark.asyncio
async def test_list_download_is_audited_with_ids_and_a_count_only(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    job = await _job(shop)
    code = await _ticket(events_db, shop)
    other = await _shop(db_async, events_db)
    other_job = await _job(other)
    assert (await _list(shop, job)).status_code == 200
    # A refused download (another organisation) leaves no row.
    assert (
        await _list(other, job, headers=headers_for(other.owner))
    ).status_code == 403
    rows = await activity_rows(events_db, action="scan_job.list_pulled")
    assert len(rows) == 1
    assert rows[0].entity_id == job
    assert rows[0].actor_id == shop.owner.id
    assert rows[0].summary["ticket_count"] == 1
    assert code not in str(rows[0].summary)
    assert not await activity_rows(
        events_db, action="scan_job.list_pulled", entity_id=other_job
    )


@pytest.mark.asyncio
async def test_list_marks_tickets_already_admitted(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    job = await _job(shop)
    code = await _ticket(events_db, shop)
    sync = await _sync(shop, job, [_scan("c1", _token(job, code))])
    assert sync.json()["results"][0]["outcome"] == "admitted"
    listed = (await _list(shop, job)).json()["tickets"]
    assert listed[0]["admitted"] is True


@pytest.mark.asyncio
async def test_list_for_an_ended_job_is_gone(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    job = await _job(shop)
    await _ticket(events_db, shop)
    await _end(shop, job)
    response = await _list(shop, job)
    assert response.status_code == 410
    assert response.json()["code"] == "SCAN_JOB_ENDED"


@pytest.mark.asyncio
async def test_list_needs_sign_in_the_door_key_and_the_right_organisation(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    job = await _job(shop)
    async with _client() as client:
        assert (
            await client.post(f"{ME}/scan-jobs/{job}/ticket-list")
        ).status_code == 401
    other = await _shop(db_async, events_db)
    assert (await _list(shop, job, headers=headers_for(other.owner))).status_code == 403
    member = await make_user(db_async)
    await make_org(
        db_async,
        "Plain Crew",
        members=((member, MembershipRole.MEMBER),),
        apps=("events",),
    )
    assert (await _list(shop, job, headers=headers_for(member))).status_code == 403
    assert (await _list(shop, str(uuid.uuid4()))).status_code == 404


# --- sync: the ledger decides ---------------------------------------------------------


@pytest.mark.asyncio
async def test_sync_admits_once_and_a_second_device_is_flagged_not_dropped(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    job = await _job(shop)
    code = await _ticket(events_db, shop)
    token = _token(job, code)
    first = await _sync(shop, job, [_scan("phone-a-1", token)])
    assert first.status_code == 200, first.text
    row = first.json()["results"][0]
    assert (row["client_id"], row["outcome"]) == ("phone-a-1", "admitted")
    second = await _sync(shop, job, [_scan("phone-b-1", token)])
    flagged = second.json()["results"][0]
    assert flagged["outcome"] == "duplicate"
    assert flagged["admitted_at"] is not None
    assert await _admissions(events_db) == 1
    # A device that retries its own upload gets its first answer again.
    replay = (await _sync(shop, job, [_scan("phone-a-1", token)])).json()["results"][0]
    assert (replay["outcome"], replay["repeat"]) == ("admitted", True)
    assert await _admissions(events_db) == 1
    rows = await activity_rows(events_db, action="ticket.admitted")
    assert len(rows) == 1


@pytest.mark.asyncio
async def test_sync_in_one_batch_flags_the_second_scan_of_a_ticket(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    job = await _job(shop)
    code = await _ticket(events_db, shop)
    token = _token(job, code)
    results = (await _sync(shop, job, [_scan("a", token), _scan("b", token)])).json()[
        "results"
    ]
    assert [r["outcome"] for r in results] == ["admitted", "duplicate"]


@pytest.mark.asyncio
async def test_concurrent_syncs_admit_a_ticket_exactly_once(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    job = await _job(shop)
    code = await _ticket(events_db, shop)
    token = _token(job, code)
    responses = await asyncio.gather(
        *(_sync(shop, job, [_scan(f"dev-{n}", token)]) for n in range(4))
    )
    outcomes = sorted(r.json()["results"][0]["outcome"] for r in responses)
    assert outcomes == ["admitted", "duplicate", "duplicate", "duplicate"]
    assert await _admissions(events_db) == 1


@pytest.mark.asyncio
async def test_sync_verifies_tokens_server_side(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    job = await _job(shop)
    code = await _ticket(events_db, shop)
    forged = _token(job, code)[:-3] + "AAA"
    another_job = _token(str(uuid.uuid4()), code)
    results = (
        await _sync(
            shop,
            job,
            [_scan("a", forged), _scan("b", another_job), _scan("c", "BS1.junk")],
        )
    ).json()["results"]
    assert [r["outcome"] for r in results] == ["refused"] * 3
    assert await _admissions(events_db) == 0
    # The printed ticket QR (signed with the application key) is also accepted.
    qr = tickets.qr_token(code)
    ok = (await _sync(shop, job, [_scan("d", qr)])).json()["results"][0]
    assert ok["outcome"] == "admitted"


@pytest.mark.asyncio
async def test_sync_refuses_other_events_and_dead_tickets(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    job = await _job(shop)
    elsewhere = await _shop(db_async, events_db)
    foreign = await _ticket(events_db, elsewhere)
    dead = await _ticket(events_db, shop, status="cancelled")
    results = (
        await _sync(
            shop,
            job,
            [
                _scan("a", _token(job, foreign)),
                _scan("b", _token(job, dead)),
                _scan("c", _token(job, tickets.new_code())),
            ],
        )
    ).json()["results"]
    assert [r["outcome"] for r in results] == ["refused"] * 3
    assert await _admissions(events_db) == 0


@pytest.mark.asyncio
async def test_sync_for_an_ended_job_refuses_every_token(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    job = await _job(shop)
    code = await _ticket(events_db, shop)
    token = _token(job, code)
    await _end(shop, job)
    response = await _sync(shop, job, [_scan("a", token)])
    assert response.status_code == 200
    row = response.json()["results"][0]
    assert (row["outcome"], row["reason"]) == ("refused", "job_ended")
    assert await _admissions(events_db) == 0


@pytest.mark.asyncio
async def test_sync_is_refused_once_the_caller_loses_the_door_key(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    job = await _job(shop)
    code = await _ticket(events_db, shop)
    stranger = await make_user(db_async)
    refused = await _sync(
        shop, job, [_scan("a", _token(job, code))], headers=headers_for(stranger)
    )
    assert refused.status_code == 403
    assert await _admissions(events_db) == 0


@pytest.mark.asyncio
async def test_sync_batch_is_bounded(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    job = await _job(shop)
    too_many = [_scan(f"c{n}", "x") for n in range(501)]
    assert (await _sync(shop, job, too_many)).status_code == 422
    assert (await _sync(shop, job, [])).status_code == 200


# --- end-vs-redeem race (#4002 follow-up) ---------------------------------------------


@pytest.mark.asyncio
async def test_a_grant_cannot_be_consumed_after_its_job_ends(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    job = await _job(shop)
    async with events_db() as events:
        grant = await events.scalar(
            select(ScanGrant).where(ScanGrant.job_id == uuid.UUID(job))
        )
        assert grant is not None
        grant_id = grant.id
    await _end(shop, job)
    async with events_db() as events:
        won = await scan_jobs._consume(events, grant_id, shop.owner.id)
        assert won is False
        stored = await events.get(ScanGrant, grant_id)
        assert stored is not None
        assert stored.redeemed_at is None
        assert (await events.get(ScanJob, uuid.UUID(job))) is not None


@pytest.mark.asyncio
async def test_a_window_closing_mid_redeem_does_not_consume_the_grant(
    db_async: AsyncSession,
    events_db: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    shop = await _shop(db_async, events_db)
    created = (await _create(shop)).json()
    token = created["grant_token"]
    async with events_db() as events:
        grant = await events.scalar(
            select(ScanGrant).where(ScanGrant.job_id == uuid.UUID(created["job_id"]))
        )
        assert grant is not None
        grant_id = grant.id
    # The listing is open when the request reads it; its window closes before the
    # UPDATE (the clock moves while ``open_refusal`` runs its queries).
    real = scan_jobs.open_refusal

    async def closes_window(*args: Any, **kwargs: Any) -> str | None:
        async with events_db() as other:
            listing = await other.get(Listing, shop.listing_id)
            assert listing is not None
            _close_window(listing)
            await other.commit()
        return await real(*args, **kwargs)

    monkeypatch.setattr(scan_jobs, "open_refusal", closes_window)
    response = await _redeem(headers_for(shop.owner), token)
    assert response.status_code == 410, response.text
    async with events_db() as events:
        stored = await events.get(ScanGrant, grant_id, populate_existing=True)
        assert stored is not None
        assert stored.redeemed_at is None


# --- late sync of offline scans (#4004 follow-up) -------------------------------------


@pytest.mark.asyncio
async def test_late_sync_takes_scans_made_before_the_end_and_refuses_later_ones(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    job = await _job(shop)
    early = await _ticket(events_db, shop)
    late = await _ticket(events_db, shop)
    unstamped = await _ticket(events_db, shop)
    before = utc_now() - timedelta(minutes=5)
    await _end(shop, job)
    after = utc_now() + timedelta(minutes=5)
    results = (
        await _sync(
            shop,
            job,
            [
                {**_scan("a", _token(job, early)), "scanned_at": before.isoformat()},
                {**_scan("b", _token(job, late)), "scanned_at": after.isoformat()},
                _scan("c", _token(job, unstamped)),
            ],
        )
    ).json()["results"]
    assert [(r["outcome"], r["reason"]) for r in results] == [
        ("admitted", None),
        ("refused", "scanned_after_end"),
        ("refused", "job_ended"),
    ]
    assert await _admissions(events_db) == 1
    async with events_db() as events:
        stored = await events.scalar(select(Admission))
        assert stored is not None
        assert stored.scan_job_id == uuid.UUID(job)
        assert stored.scanned_at is not None


@pytest.mark.asyncio
async def test_a_job_ended_before_the_end_time_existed_takes_no_late_scan(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    job = await _job(shop)
    code = await _ticket(events_db, shop)
    await _end(shop, job)
    async with events_db() as events:
        await events.execute(
            text("UPDATE events.scan_jobs SET ended_at = NULL WHERE id = :id"),
            {"id": uuid.UUID(job)},
        )
        await events.commit()
    stamped = {
        **_scan("a", _token(job, code)),
        "scanned_at": (utc_now() - timedelta(hours=1)).isoformat(),
    }
    row = (await _sync(shop, job, [stamped])).json()["results"][0]
    assert (row["outcome"], row["reason"]) == ("refused", "job_ended")


# --- lock order (#4040 review) --------------------------------------------------------


@pytest.mark.asyncio
async def test_a_scan_waits_on_the_listing_before_it_locks_the_ticket(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    """An event cancel holds the listing and then wants the tickets; a scan that
    took the ticket first and then needed the listing would deadlock with it."""
    shop = await _shop(db_async, events_db)
    job = await _job(shop)
    code = await _ticket(events_db, shop)
    async with events_db() as canceller, events_db() as probe:
        await canceller.execute(
            text("SELECT id FROM events.listings WHERE id = :id FOR UPDATE"),
            {"id": shop.listing_id},
        )
        task = asyncio.create_task(_sync(shop, job, [_scan("a", _token(job, code))]))
        await wait_until_blocked(session_factory=events_db)
        assert not task.done()  # waiting on the listing
        free = await probe.scalar(
            text("SELECT id FROM events.tickets WHERE code = :code FOR UPDATE NOWAIT"),
            {"code": code},
        )
        assert free is not None  # the scan holds no ticket lock while it waits
        await probe.rollback()
        await canceller.commit()
        response = await asyncio.wait_for(task, timeout=10)
    assert response.json()["results"][0]["outcome"] == "admitted"


# --- rate limits ----------------------------------------------------------------------


@pytest.mark.asyncio
async def test_list_and_sync_are_limited_per_account(
    db_async: AsyncSession,
    events_db: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    shop = await _shop(db_async, events_db)
    job = await _job(shop)
    monkeypatch.setattr(limiter, "enabled", True)
    limiter.reset()
    try:
        await _hit_limits(shop, job)
    finally:
        limiter.reset()


async def _hit_limits(shop: Shop, job: str) -> None:
    listed = [(await _list(shop, job)).status_code for _ in range(21)]
    assert listed[:20] == [200] * 20
    assert listed[20] == 429
    synced = [(await _sync(shop, job, [])).status_code for _ in range(61)]
    assert synced[:60] == [200] * 60
    assert synced[60] == 429


# --- scan log (audit download) --------------------------------------------------------


async def _log(
    shop: Shop, *, headers: dict[str, str] | None = None, listing: str | None = None
) -> httpx.Response:
    async with _client() as client:
        return await client.get(
            f"{ORG}/events/{listing or shop.listing_id}/scan-log",
            headers=headers or headers_for(shop.owner, shop.organisation_id),
        )


@pytest.mark.asyncio
async def test_scan_log_lists_admissions_of_this_event_only(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    job = await _job(shop)
    code = await _ticket(events_db, shop)
    other = await _shop(db_async, events_db)
    other_job = await _job(other)
    other_code = await _ticket(events_db, other)
    await _sync(shop, job, [_scan("a", _token(job, code))])
    await _sync(other, other_job, [_scan("b", _token(other_job, other_code))])
    response = await _log(shop)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["count"] == 1
    entry = body["data"][0]
    assert entry["ticket_code"] == code
    assert entry["scan_job_id"] == job
    assert entry["admitted_by"] == str(shop.owner.id)
    assert set(entry) == {
        "admission_id",
        "ticket_code",
        "admitted_at",
        "scanned_at",
        "method",
        "admitted_by",
        "scan_job_id",
    }
    # Another organisation's event is not visible.
    assert (
        await _log(
            other,
            headers=headers_for(shop.owner, shop.organisation_id),
            listing=str(other.listing_id),
        )
    ).status_code == 404


@pytest.mark.asyncio
async def test_scan_log_needs_its_own_key(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    member = await make_user(db_async)
    await make_org(
        db_async,
        "Door Only Crew",
        members=((member, MembershipRole.MEMBER),),
        apps=("events",),
    )
    async with _client() as client:
        assert (
            await client.get(f"{ORG}/events/{shop.listing_id}/scan-log")
        ).status_code == 401
    refused = await _log(shop, headers=headers_for(member, shop.organisation_id))
    assert refused.status_code in {403, 404}


@pytest.mark.asyncio
async def test_retry_of_an_admitted_scan_after_the_end_replays_its_answer(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    job = await _job(shop)
    code = await _ticket(events_db, shop)
    scan = _scan("phone-a-1", _token(job, code))
    first = (await _sync(shop, job, [scan])).json()["results"][0]
    assert first["outcome"] == "admitted"
    await _end(shop, job)
    again = (await _sync(shop, job, [scan])).json()["results"][0]
    assert (again["outcome"], again["repeat"]) == ("admitted", True)
    assert again["admitted_at"] == first["admitted_at"]
    assert await _admissions(events_db) == 1


@pytest.mark.asyncio
async def test_a_scan_time_in_the_future_is_clamped_to_now(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    job = await _job(shop)
    code = await _ticket(events_db, shop)
    future = utc_now() + timedelta(days=1)
    row = (
        await _sync(
            shop,
            job,
            [{**_scan("a", _token(job, code)), "scanned_at": future.isoformat()}],
        )
    ).json()["results"][0]
    assert row["outcome"] == "admitted"
    async with events_db() as events:
        stored = await events.scalar(select(Admission))
        assert stored is not None
        assert stored.scanned_at is not None
        assert stored.scanned_at <= utc_now() + timedelta(seconds=5)


@pytest.mark.asyncio
async def test_a_future_stamp_cannot_sneak_in_after_the_end(
    db_async: AsyncSession, events_db: SessionFactory
) -> None:
    shop = await _shop(db_async, events_db)
    job = await _job(shop)
    code = await _ticket(events_db, shop)
    await _end(shop, job)
    stamp = (utc_now() + timedelta(seconds=30)).isoformat()
    # Stamped within the skew but after the end: refused. A far-future stamp is
    # clamped to now, which is also after the end.
    far = (utc_now() + timedelta(days=1)).isoformat()
    results = (
        await _sync(
            shop,
            job,
            [
                {**_scan("a", _token(job, code)), "scanned_at": stamp},
                {**_scan("b", _token(job, code)), "scanned_at": far},
            ],
        )
    ).json()["results"]
    assert [r["reason"] for r in results] == ["scanned_after_end"] * 2


# --- the Scan app's own (ticketing) sessions ---------------------------------------


@pytest.mark.asyncio
async def test_a_ticketing_session_may_list_and_sync(
    db_async: AsyncSession,
    events_db: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", "enforce")
    shop = await _shop(db_async, events_db)
    job = await _job(shop)
    code = await _ticket(events_db, shop)
    headers = await _app_headers(
        db_async,
        shop.owner,
        "ticketing",
        role_key="app.ticketing.access",
        mfa=True,
    )
    listed = await _list(shop, job, headers=headers)
    assert listed.status_code == 200, listed.text
    assert [row["code"] for row in listed.json()["tickets"]] == [code]
    synced = await _sync(shop, job, [_scan("c1", _token(job, code))], headers=headers)
    assert synced.status_code == 200, synced.text
    assert synced.json()["results"][0]["outcome"] == "admitted"


@pytest.mark.asyncio
async def test_a_ticketing_token_without_the_app_access_is_401(
    db_async: AsyncSession,
    events_db: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", "enforce")
    shop = await _shop(db_async, events_db)
    job = await _job(shop)
    headers = await _app_headers(db_async, shop.owner, "ticketing", role_key=None)
    assert (await _list(shop, job, headers=headers)).status_code == 401
    assert (await _sync(shop, job, [], headers=headers)).status_code == 401


@pytest.mark.asyncio
async def test_a_privileged_ticketing_session_without_the_authenticator_is_refused(
    db_async: AsyncSession,
    events_db: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The same per-request check as the ticketing routes: a superuser whose session
    did not pass the authenticator."""
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", "enforce")
    shop = await _shop(db_async, events_db)
    job = await _job(shop)
    row = await db_async.get(User, shop.owner.id)
    assert row is not None
    row.is_superuser = True
    await db_async.commit()
    headers = await _app_headers(db_async, shop.owner, "ticketing", role_key=None)
    assert (await _list(shop, job, headers=headers)).status_code == 403
    assert (await _sync(shop, job, [], headers=headers)).status_code == 403


@pytest.mark.asyncio
async def test_ordinary_door_staff_on_an_unverified_ticketing_session_are_refused(
    db_async: AsyncSession,
    events_db: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Not privileged, only a door member: the ticketing app still needs a session that
    passed the authenticator (``require_mfa_session`` is not skipped for them)."""
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", "enforce")
    shop = await _shop(db_async, events_db)
    job = await _job(shop)
    headers = await _app_headers(
        db_async, shop.owner, "ticketing", role_key="app.ticketing.access", mfa=False
    )
    assert (await _list(shop, job, headers=headers)).status_code == 403
    assert (await _sync(shop, job, [], headers=headers)).status_code == 403


@pytest.mark.asyncio
async def test_an_account_session_is_not_asked_for_the_authenticator(
    db_async: AsyncSession,
    events_db: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Only the privileged ticketing app is gated: account sessions work as before."""
    monkeypatch.setattr(auth_settings, "AUTH_PRIVILEGED_MFA_MODE", "enforce")
    shop = await _shop(db_async, events_db)
    job = await _job(shop)
    listed = await _list(shop, job)
    assert listed.status_code == 200, listed.text
