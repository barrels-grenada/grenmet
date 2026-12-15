"""Bookings business events and customer retention state (#3996, ADR-0075 decision 7)."""

import uuid
from datetime import datetime, timedelta
from typing import Any

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from src.bookings.events import (
    BOOKINGS_BUSINESS_EVENTS,
    event_for_status,
)
from src.bookings.models import Booking, BookingStatus
from src.bookings.retention_state import (
    RetentionState,
    retention_state,
)
from src.utils.datetime import utc_now
from tests.bookings.test_public_bookings import API, _studio
from tests.bookings.test_studio_customers import (
    _booking,
    _email,
    _move_to_past,
    _set_status,
)

NOW = utc_now()


def _ago(days: int) -> datetime:
    return NOW - timedelta(days=days)


def test_event_names_are_unique_snake_case_and_cover_every_status() -> None:
    assert len(set(BOOKINGS_BUSINESS_EVENTS)) == len(BOOKINGS_BUSINESS_EVENTS)
    assert all(
        name.islower() and name.replace("_", "").isalpha()
        for name in BOOKINGS_BUSINESS_EVENTS
    )
    for status in BookingStatus:
        assert event_for_status(status) in BOOKINGS_BUSINESS_EVENTS
    assert {
        "booking_created",
        "booking_confirmed",
        "booking_cancelled",
    } <= set(BOOKINGS_BUSINESS_EVENTS)


def test_new_first_visit_within_thirty_days() -> None:
    assert (
        retention_state([_ago(10)], has_upcoming=False, now=NOW) is RetentionState.NEW
    )


def test_new_when_only_an_upcoming_booking() -> None:
    assert retention_state([], has_upcoming=True, now=NOW) is RetentionState.NEW


def test_no_visit_and_nothing_upcoming_is_not_counted() -> None:
    assert retention_state([], has_upcoming=False, now=NOW) is None


def test_current_last_visit_within_ninety_days() -> None:
    visits = [_ago(200), _ago(60)]
    assert (
        retention_state(visits, has_upcoming=False, now=NOW) is RetentionState.CURRENT
    )


def test_at_risk_between_ninety_and_one_eighty_days() -> None:
    assert (
        retention_state([_ago(100), _ago(120)], has_upcoming=False, now=NOW)
        is RetentionState.AT_RISK
    )


def test_dormant_after_one_eighty_days() -> None:
    assert (
        retention_state([_ago(400)], has_upcoming=False, now=NOW)
        is RetentionState.DORMANT
    )


def test_resurrected_returns_after_a_dormant_gap() -> None:
    visits = [_ago(500), _ago(20)]
    assert (
        retention_state(visits, has_upcoming=False, now=NOW)
        is RetentionState.RESURRECTED
    )


def test_a_dormant_customer_with_an_upcoming_booking_stays_dormant() -> None:
    assert (
        retention_state([_ago(400)], has_upcoming=True, now=NOW)
        is RetentionState.DORMANT
    )


async def test_route_counts_each_state_and_sends_no_personal_data(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client, providers=3)
    ids: dict[str, str] = {}
    for label, days in (("new", 10), ("current", 60), ("dormant", 400)):
        ids[label] = await _booking(
            db_async,
            async_client,
            studio,
            name=f"Person {label}",
            email=_email(label),
        )
        booking = await db_async.get(Booking, uuid.UUID(ids[label]))
        assert booking is not None
        # Start exactly `days` days before now, whatever slot was booked.
        await _move_to_past(
            db_async,
            ids[label],
            days=(booking.starts_at - utc_now()).days + days + 1,
        )
        await _set_status(db_async, ids[label], "completed")
    # A cancelled booking is never a visit, and the customer is not counted.
    cancelled = await _booking(
        db_async, async_client, studio, name="Cancelled", email=_email("cx")
    )
    await _set_status(db_async, cancelled, "cancelled")

    response = await async_client.get(
        f"{API}/org/customers",
        headers=studio.headers,
        params={"retention": "true"},
    )
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    assert body["retention"]["counts"] == {
        "new": 1,
        "current": 1,
        "at_risk": 0,
        "dormant": 1,
        "resurrected": 0,
    }
    assert body["retention"]["total"] == 3
    assert set(body["retention"]) == {"total", "counts"}


async def test_route_refuses_without_sign_in(
    async_client: httpx.AsyncClient,
) -> None:
    response = await async_client.get(
        f"{API}/org/customers", params={"retention": "true"}
    )
    assert response.status_code in (401, 403)


async def test_retention_is_left_out_unless_asked_for(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    response = await async_client.get(f"{API}/org/customers", headers=studio.headers)
    assert response.status_code == 200
    assert response.json()["retention"] is None
