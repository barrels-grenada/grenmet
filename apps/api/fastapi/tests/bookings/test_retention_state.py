"""Bookings business events and customer retention state (#3996, ADR-0075 decision 7)."""

import uuid
from datetime import datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.bookings.events import (
    BOOKINGS_BUSINESS_EVENTS,
    event_for_status,
    events_for_creation,
)
from src.bookings.models import Booking, BookingStatus
from src.bookings.retention_state import (
    RetentionState,
    retention_state,
)
from src.utils.datetime import utc_now
from tests.bookings.test_public_bookings import API, Studio, _studio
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


def test_creation_counts_as_created_and_a_confirmed_start_also_as_confirmed() -> None:
    assert events_for_creation(BookingStatus.PENDING) == ("booking_created",)
    assert events_for_creation(BookingStatus.CONFIRMED) == (
        "booking_created",
        "booking_confirmed",
    )
    for status in BookingStatus:
        assert set(events_for_creation(status)) <= set(BOOKINGS_BUSINESS_EVENTS)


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


@pytest.mark.no_db_reset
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


async def _visit(
    db: AsyncSession,
    client: httpx.AsyncClient,
    studio: Studio,
    label: str,
    days_ago: tuple[int, ...],
) -> None:
    """One customer with a completed visit per entry, each `days` ago."""
    email = _email(label)
    for days in days_ago:
        booking_id = await _booking(
            db, client, studio, name=f"Person {label}", email=email
        )
        booking = await db.get(Booking, uuid.UUID(booking_id))
        assert booking is not None
        await _move_to_past(
            db, booking_id, days=(booking.starts_at - utc_now()).days + days + 1
        )
        await _set_status(db, booking_id, "completed")


async def test_counts_cover_every_state_and_leave_out_other_organisations(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client, providers=3)
    other = await _studio(db_async, async_client, providers=3)
    await _visit(db_async, async_client, studio, "a-new", (10,))
    await _visit(db_async, async_client, studio, "b-current", (200, 60))
    await _visit(db_async, async_client, studio, "c-risk", (140,))
    await _visit(db_async, async_client, studio, "d-dormant", (400,))
    await _visit(db_async, async_client, studio, "e-back", (500, 20))
    await _booking(db_async, async_client, studio, name="Soon", email=_email("soon"))
    # Another organisation's customers must never be counted here.
    await _visit(db_async, async_client, other, "x-new", (5,))
    await _visit(db_async, async_client, other, "y-dormant", (400,))
    await _booking(db_async, async_client, other, name="Soon", email=_email("osoon"))

    mine = await async_client.get(
        f"{API}/org/customers", headers=studio.headers, params={"retention": "true"}
    )
    theirs = await async_client.get(
        f"{API}/org/customers", headers=other.headers, params={"retention": "true"}
    )
    assert mine.json()["retention"]["counts"] == {
        "new": 2,
        "current": 1,
        "at_risk": 1,
        "dormant": 1,
        "resurrected": 1,
    }
    assert mine.json()["retention"]["total"] == 6
    assert theirs.json()["retention"]["counts"] == {
        "new": 2,
        "current": 0,
        "at_risk": 0,
        "dormant": 1,
        "resurrected": 0,
    }


async def test_retention_ignores_search_and_paging(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client, providers=2)
    await _visit(db_async, async_client, studio, "one", (10,))
    await _visit(db_async, async_client, studio, "two", (400,))
    response = await async_client.get(
        f"{API}/org/customers",
        headers=studio.headers,
        params={"retention": "true", "q": "one", "limit": 1, "offset": 1},
    )
    assert response.status_code == 200, response.text
    assert response.json()["retention"]["total"] == 2
