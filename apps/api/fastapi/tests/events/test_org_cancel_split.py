"""Cancelling an order or an event has its own key, split from refunds and
listings (#3424). Organisation keys: no migration, bundles carry both."""

import inspect
import logging
import uuid
from types import MappingProxyType
from typing import Any

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.events.service import cancellation
from src.organisations import role_bundles
from tests.events.support import SessionFactory
from tests.events.test_org_orders import (
    ORG,
    _desk,
    _paid,
    _pending,
    _shop_with_events,
)
from tests.events.test_org_permissions import _member
from tests.organisations.support import headers_for


def _bundles(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        role_bundles,
        "ROLE_BUNDLES",
        MappingProxyType(
            {
                **role_bundles.ROLE_BUNDLES,
                "test-old-only": frozenset(
                    {"events.refunds.issue", "events.listings.manage"}
                ),
                "test-order-cancel-only": frozenset({"events.orders.cancel"}),
                "test-event-cancel-only": frozenset({"events.listings.cancel"}),
                "test-cancel-and-refund": frozenset(
                    {"events.listings.cancel", "events.listings.cancel_refund"}
                ),
                "test-cancel-refund-only": frozenset({"events.listings.cancel_refund"}),
            }
        ),
    )


@pytest.mark.asyncio
async def test_order_cancel_needs_its_own_key(
    db_async: AsyncSession,
    events_db: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _bundles(monkeypatch)
    shop = await _shop_with_events(db_async, events_db, allocation=10)
    order_id = (await _pending(db_async, shop))[0]
    old = await _member(db_async, shop, "test-old-only")
    other = await _member(db_async, shop, "test-event-cancel-only")
    right = await _member(db_async, shop, "test-order-cancel-only")
    async with await _desk() as client:
        for user in (old, other):
            refused = await client.post(
                f"{ORG}/orders/{order_id}/cancel",
                headers=headers_for(user, shop.organisation_id),
                json={"refund": "none"},
            )
            assert refused.status_code == 403, refused.text
        allowed = await client.post(
            f"{ORG}/orders/{order_id}/cancel",
            headers=headers_for(right, shop.organisation_id),
            json={"refund": "none"},
        )
        assert allowed.status_code == 200, allowed.text


@pytest.mark.asyncio
async def test_event_cancel_needs_its_own_key(
    db_async: AsyncSession,
    events_db: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _bundles(monkeypatch)
    shop = await _shop_with_events(db_async, events_db, allocation=10)
    old = await _member(db_async, shop, "test-old-only")
    other = await _member(db_async, shop, "test-order-cancel-only")
    right = await _member(db_async, shop, "test-event-cancel-only")
    body = {"confirm": True, "refund": "none"}
    url = f"{ORG}/events/{shop.listing_id}/cancel"
    async with await _desk() as client:
        for user in (old, other):
            refused = await client.post(
                url, headers=headers_for(user, shop.organisation_id), json=body
            )
            assert refused.status_code == 403, refused.text
        allowed = await client.post(
            url, headers=headers_for(right, shop.organisation_id), json=body
        )
        assert allowed.status_code == 200, allowed.text


def test_default_bundles_keep_every_holder_of_the_old_keys() -> None:
    bundles = role_bundles.ROLE_BUNDLES
    holders = [k for k, v in bundles.items() if "events.listings.manage" in v]
    assert holders == ["events-manager"]
    assert all("events.listings.cancel" in bundles[k] for k in holders)
    holders = [k for k, v in bundles.items() if "events.refunds.issue" in v]
    assert holders == ["events-refunds"]
    assert all("events.orders.cancel" in bundles[k] for k in holders)


@pytest.mark.asyncio
async def test_cancel_with_paid_sales_needs_the_cancel_refund_key(
    db_async: AsyncSession,
    events_db: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _bundles(monkeypatch)
    shop = await _shop_with_events(db_async, events_db, allocation=10)
    await _paid(db_async, shop)
    cancel_only = await _member(db_async, shop, "test-event-cancel-only")
    refund_only = await _member(db_async, shop, "test-cancel-refund-only")
    both = await _member(db_async, shop, "test-cancel-and-refund")
    url = f"{ORG}/events/{shop.listing_id}/cancel"
    async with await _desk() as client:
        for user in (cancel_only, refund_only):
            refused = await client.post(
                url,
                headers=headers_for(user, shop.organisation_id),
                json={"confirm": True, "refund": "full"},
            )
            assert refused.status_code == 403, refused.text
        # `none` does not skip the key: a cancelled event is refunded in full.
        refused = await client.post(
            url,
            headers=headers_for(cancel_only, shop.organisation_id),
            json={"confirm": True, "refund": "none"},
        )
        assert refused.status_code == 403, refused.text
        allowed = await client.post(
            url,
            headers=headers_for(both, shop.organisation_id),
            json={"confirm": True, "refund": "full"},
        )
        assert allowed.status_code == 200, allowed.text
        assert allowed.json()["orders_refunded"] == 1


@pytest.mark.asyncio
async def test_unpaid_event_cancel_needs_only_the_cancel_key(
    db_async: AsyncSession,
    events_db: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _bundles(monkeypatch)
    shop = await _shop_with_events(db_async, events_db, allocation=10)
    await _pending(db_async, shop)
    cancel_only = await _member(db_async, shop, "test-event-cancel-only")
    async with await _desk() as client:
        allowed = await client.post(
            f"{ORG}/events/{shop.listing_id}/cancel",
            headers=headers_for(cancel_only, shop.organisation_id),
            json={"confirm": True, "refund": "full"},
        )
    assert allowed.status_code == 200, allowed.text


def test_default_manager_keeps_paid_cancel_and_gains_no_refund_key() -> None:
    bundles = role_bundles.ROLE_BUNDLES
    assert "events.listings.cancel_refund" in bundles["events-manager"]
    assert "events.refunds.issue" not in bundles["events-manager"]
    holders = [k for k, v in bundles.items() if "events.listings.cancel_refund" in v]
    assert holders == ["events-manager"]
    assert "events.listings.cancel" in bundles["events-manager"]


@pytest.mark.asyncio
async def test_paid_money_is_read_after_the_listing_lock(
    db_async: AsyncSession,
    events_db: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A payment that commits while the cancel waits for the lock must be seen, so
    the paid-money check runs after the listing is locked, in the same transaction."""
    _bundles(monkeypatch)
    shop = await _shop_with_events(db_async, events_db, allocation=10)
    cancel_only = await _member(db_async, shop, "test-event-cancel-only")
    calls: list[str] = []
    real_refresh = AsyncSession.refresh
    real_check = cancellation.event_holds_paid_money

    async def refresh(
        self: AsyncSession,
        instance: object,
        attribute_names: Any = None,
        with_for_update: Any = None,
    ) -> None:
        if with_for_update:
            calls.append("lock")
        await real_refresh(
            self, instance, attribute_names, with_for_update=with_for_update
        )

    async def check(db: AsyncSession, organisation_id: str, listing_id: Any) -> bool:
        calls.append("check")
        return await real_check(db, organisation_id, listing_id)

    monkeypatch.setattr(AsyncSession, "refresh", refresh)
    monkeypatch.setattr(cancellation, "event_holds_paid_money", check)
    async with await _desk() as client:
        response = await client.post(
            f"{ORG}/events/{shop.listing_id}/cancel",
            headers=headers_for(cancel_only, shop.organisation_id),
            json={"confirm": True, "refund": "full"},
        )
    assert response.status_code == 200, response.text
    assert calls.index("lock") < calls.index("check")


def test_cancel_for_organisation_requires_the_refund_gate() -> None:
    parameter = inspect.signature(
        cancellation.cancel_event_for_organisation
    ).parameters["refund_gate"]
    assert parameter.kind is inspect.Parameter.KEYWORD_ONLY
    assert parameter.default is inspect.Parameter.empty


@pytest.mark.asyncio
async def test_cancel_for_organisation_without_the_gate_is_a_type_error(
    db_async: AsyncSession,
) -> None:
    call: Any = cancellation.cancel_event_for_organisation
    with pytest.raises(TypeError):
        await call(db_async, None, "org", uuid.uuid4(), "none")


@pytest.mark.asyncio
async def test_refused_refund_gate_logs_a_denial_without_personal_data(
    db_async: AsyncSession,
    events_db: SessionFactory,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    _bundles(monkeypatch)
    shop = await _shop_with_events(db_async, events_db, allocation=10)
    await _paid(db_async, shop)
    cancel_only = await _member(db_async, shop, "test-event-cancel-only")
    caplog.set_level(logging.WARNING)
    async with await _desk() as client:
        refused = await client.post(
            f"{ORG}/events/{shop.listing_id}/cancel",
            headers=headers_for(cancel_only, shop.organisation_id),
            json={"confirm": True, "refund": "full"},
        )
    assert refused.status_code == 403, refused.text
    records = [
        r
        for r in caplog.records
        if r.getMessage() == "Organisation permission denied"
        and getattr(r, "event_id", None) == str(shop.listing_id)
    ]
    assert len(records) == 1
    record = records[0]
    assert record.levelno == logging.WARNING
    assert record.user_id == str(cancel_only.id)
    assert record.organisation_id == shop.organisation_id
    assert record.permission_key == "events.listings.cancel_refund"
    assert cancel_only.email not in caplog.text
