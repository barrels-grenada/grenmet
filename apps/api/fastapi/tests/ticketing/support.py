"""Helpers for the Printix tests: events, tickets, pairings and scanner calls."""

import uuid
from datetime import date, datetime, timedelta
from typing import Any

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from src.config import settings
from src.ticketing import service
from src.ticketing.models import TicketingEvent, TicketingPairing, TicketingTicket
from src.utils.datetime import utc_now

ADMIN = f"{settings.API_V1_STR}/ticketing/admin"
SCANNER = f"{settings.API_V1_STR}/ticketing/public"


def in_hours(hours: float) -> datetime:
    return utc_now() + timedelta(hours=hours)


#: The dates of an event still to come, for a create call. Worked out from today: a
#: written date passes one day, and the organiser's route refuses one over a year ahead.
UPCOMING = {
    "event_date": (utc_now() + timedelta(days=30)).date().isoformat(),
    "closes_at": (utc_now() + timedelta(days=31)).isoformat() + "Z",
}


async def make_event(
    db: AsyncSession,
    *,
    name: str = "Boxing Day Gala",
    closes_at: datetime | None = None,
    status: str = "open",
) -> TicketingEvent:
    """An event with a future close unless ``closes_at`` says otherwise."""
    event = TicketingEvent(
        id=uuid.uuid4(),
        name=name,
        event_date=date(2026, 12, 26),
        closes_at=closes_at or in_hours(48),
        status=status,
        created_at=utc_now(),
    )
    db.add(event)
    await db.commit()
    return event


async def make_ticket(
    db: AsyncSession,
    event: TicketingEvent,
    number: str,
    barcode: str | None = None,
    *,
    status: str = "valid",
) -> TicketingTicket:
    ticket = TicketingTicket(
        id=uuid.uuid4(),
        event_id=event.id,
        printed_number=number,
        barcode_value=barcode or number,
        status=status,
        created_at=utc_now(),
    )
    db.add(ticket)
    await db.commit()
    return ticket


async def make_pairing(
    db: AsyncSession,
    event: TicketingEvent,
    *,
    gate: str = "Gate 1",
    expires_at: datetime | None = None,
    allow_typed_numbers: bool = False,
) -> tuple[TicketingPairing, str]:
    """A pairing and its one-time secret, created through the service."""
    return await service.create_pairing(
        db,
        event.id,
        gate=gate,
        expires_at=expires_at,
        allow_typed_numbers=allow_typed_numbers,
        actor_id=None,
    )


def bearer(secret: str | None) -> dict[str, str]:
    return {} if secret is None else {"Authorization": f"Bearer {secret}"}


async def scan(
    client: httpx.AsyncClient, secret: str | None, value: str
) -> httpx.Response:
    return await client.post(
        f"{SCANNER}/admissions", headers=bearer(secret), json={"value": value}
    )


def outcome_of(response: httpx.Response) -> str:
    body: dict[str, Any] = response.json()
    return str(body["outcome"])
