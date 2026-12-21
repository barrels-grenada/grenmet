"""Admin read of the mailing lists and who signed up to each (#2646)."""

import uuid

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.permissions import PERMISSIONS
from src.subscriptions.constants import SUBSCRIPTIONS_READ_PERMISSION
from src.subscriptions.models import ListSubscription, SubscriptionStatus
from src.utils.datetime import utc_now
from src.utils.email_hash import hash_email

_URL = "/api/v1/subscriptions/admin/lists"
_APP_LIST = "app-open-automotive"


def _address() -> str:
    return f"signup-{uuid.uuid4().hex[:10]}@example.com"


async def _row(
    db: AsyncSession, list_key: str, status: SubscriptionStatus
) -> ListSubscription:
    email = _address()
    unsubscribed = status == SubscriptionStatus.UNSUBSCRIBED
    row = ListSubscription(
        list_key=list_key,
        # Legacy rows may still hold an address after unsubscribing: the API must
        # never return it.
        email=email,
        email_hash=hash_email(email),
        status=status.value,
        confirmed_at=utc_now() if status != SubscriptionStatus.PENDING else None,
        unsubscribed_at=utc_now() if unsubscribed else None,
    )
    db.add(row)
    await db.commit()
    return row


def test_permission_key_is_in_the_catalog() -> None:
    assert SUBSCRIPTIONS_READ_PERMISSION == "subscriptions.read"
    assert SUBSCRIPTIONS_READ_PERMISSION in {p.key for p in PERMISSIONS}


async def test_reads_need_the_permission(
    async_client: httpx.AsyncClient,
    normal_user_token_headers_async: dict[str, str],
) -> None:
    for path in (_URL, f"{_URL}/gms-alerts", f"{_URL}/gms-alerts/subscribers"):
        resp = await async_client.get(path, headers=normal_user_token_headers_async)
        assert resp.status_code == 403, path


@pytest.mark.no_db_reset
async def test_reads_need_sign_in(async_client: httpx.AsyncClient) -> None:
    resp = await async_client.get(_URL)
    assert resp.status_code == 401


async def test_counts_per_list_include_empty_lists(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
) -> None:
    await _row(db_async, _APP_LIST, SubscriptionStatus.CONFIRMED)
    await _row(db_async, _APP_LIST, SubscriptionStatus.CONFIRMED)
    await _row(db_async, _APP_LIST, SubscriptionStatus.PENDING)
    await _row(db_async, _APP_LIST, SubscriptionStatus.UNSUBSCRIBED)

    resp = await async_client.get(_URL, headers=superuser_token_headers_async)
    assert resp.status_code == 200
    lists = {item["list_key"]: item for item in resp.json()["lists"]}
    app = lists[_APP_LIST]
    assert app["name"] == "Automotive"
    assert (app["pending"], app["confirmed"], app["unsubscribed"]) == (1, 2, 1)
    # A list nobody signed up to is shown with zeros, never hidden.
    assert (
        lists["signal"]["pending"],
        lists["signal"]["confirmed"],
        lists["signal"]["unsubscribed"],
    ) == (0, 0, 0)
    assert "email" not in app

    one = await async_client.get(
        f"{_URL}/{_APP_LIST}", headers=superuser_token_headers_async
    )
    assert one.status_code == 200
    assert one.json()["confirmed"] == 2


async def test_subscribers_paged_and_audited(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
) -> None:
    confirmed = await _row(db_async, _APP_LIST, SubscriptionStatus.CONFIRMED)
    pending = await _row(db_async, _APP_LIST, SubscriptionStatus.PENDING)
    await _row(db_async, _APP_LIST, SubscriptionStatus.UNSUBSCRIBED)
    confirmed_email, pending_email = confirmed.email, pending.email

    resp = await async_client.get(
        f"{_URL}/{_APP_LIST}/subscribers?page=1&size=1",
        headers=superuser_token_headers_async,
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["count"] == 2
    assert len(body["data"]) == 1

    resp = await async_client.get(
        f"{_URL}/{_APP_LIST}/subscribers", headers=superuser_token_headers_async
    )
    emails = {row["email"] for row in resp.json()["data"]}
    assert emails == {confirmed_email, pending_email}

    db_async.expire_all()
    entries = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.entity_type == "subscriptions",
                AuditEntry.entity_id == _APP_LIST,
                AuditEntry.action == "mailing_list_read",
            )
        )
    ).all()
    assert len(entries) == 2
    assert all(entry.actor_user_id is not None for entry in entries)
    # Counts only: no address in the audit entry.
    for entry in entries:
        assert confirmed_email not in str(entry.changes)
        assert pending_email not in str(entry.changes)


async def test_unsubscribed_rows_show_no_email(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
) -> None:
    await _row(db_async, "gms-newsletter", SubscriptionStatus.UNSUBSCRIBED)

    resp = await async_client.get(
        f"{_URL}/gms-newsletter/subscribers?status=unsubscribed",
        headers=superuser_token_headers_async,
    )
    assert resp.status_code == 200
    rows = resp.json()["data"]
    assert len(rows) == 1
    assert rows[0]["email"] is None
    assert rows[0]["status"] == "unsubscribed"


async def test_unknown_list_is_404(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    resp = await async_client.get(
        f"{_URL}/no-such-list/subscribers", headers=superuser_token_headers_async
    )
    assert resp.status_code == 404
