"""Browser-journey seed for the gate scanner (#3073), run on demand, never at startup.

Creates one open event, one valid ticket and one gate pairing with a fixed
placeholder secret, so the "Browser journeys" workflow can pair the scanner app
and scan the ticket twice. The administrator routes need an authenticator and a
step-up, which a throwaway journey database does not have, so the journey cannot
make these through the API.

Refuses to run unless ``ENVIRONMENT`` is ``local``: the pairing secret is public
in the repository. Idempotent: a second run puts the ticket back to unscanned
and moves the close time forward, so a rerun against the same database starts
clean. Run it from ``apps/api/fastapi``::

    uv run --frozen --package fast-back python -m src.ticketing.e2e_seed

``scripts/verification/e2e-api.sh prepare`` runs it.
"""

import asyncio
import json
import sys
import uuid
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.config import settings
from src.utils.datetime import utc_now

from . import constants, service
from .models import TicketingEvent, TicketingPairing, TicketingTicket

EVENT_NAME = "Journey test event"
GATE = "Journey gate"
TICKET_NUMBER = "901"
TICKET_BARCODE = "e2e-ticket-barcode-0901"
# A placeholder, never a credential. The scanner app only accepts a pairing secret
# of 43 or more URL-safe characters (apps/pwa/printix/src/lib/pairing.ts).
PAIRING_SECRET = "e2e-gate-pairing-secret-0000000000000000001"
_CLOSES_IN = timedelta(days=30)


class E2eSeedRefusedError(RuntimeError):
    """The seed was asked to run outside a local database."""


def check_allowed(environment: str) -> None:
    if environment != "local":
        raise E2eSeedRefusedError(
            f"The scanner journey seed only runs with ENVIRONMENT=local, not {environment!r}."
        )


async def seed_scan_journey(session: AsyncSession) -> dict[str, str]:
    """Create or reset the journey event, ticket and pairing. Does not commit."""
    now = utc_now()
    closes_at = now + _CLOSES_IN
    event = await session.scalar(
        select(TicketingEvent).where(TicketingEvent.name == EVENT_NAME)
    )
    if event is None:
        event = TicketingEvent(
            id=uuid.uuid4(),
            name=EVENT_NAME,
            event_date=utc_now().date() + _CLOSES_IN,
            closes_at=closes_at,
            status=constants.TicketingEventStatus.OPEN.value,
            created_at=now,
        )
        session.add(event)
        await session.flush()
    else:
        event.closes_at = closes_at
        event.status = constants.TicketingEventStatus.OPEN.value
        event.closed_at = None

    ticket = await session.scalar(
        select(TicketingTicket).where(
            TicketingTicket.event_id == event.id,
            TicketingTicket.barcode_value == TICKET_BARCODE,
        )
    )
    if ticket is None:
        ticket = TicketingTicket(
            id=uuid.uuid4(),
            event_id=event.id,
            printed_number=TICKET_NUMBER,
            barcode_value=TICKET_BARCODE,
            created_at=now,
        )
        session.add(ticket)
    ticket.status = constants.TicketingTicketStatus.VALID.value
    ticket.admitted_at = None
    ticket.admitted_gate = None
    ticket.admitted_pairing = None

    token_hash = service.hash_secret(PAIRING_SECRET)
    pairing = await session.scalar(
        select(TicketingPairing).where(TicketingPairing.token_hash == token_hash)
    )
    if pairing is None:
        pairing = TicketingPairing(
            id=uuid.uuid4(),
            event_id=event.id,
            gate=GATE,
            token_hash=token_hash,
            created_at=now,
        )
        session.add(pairing)
    pairing.expires_at = closes_at + constants.PAIRING_DEFAULT_AFTER_CLOSE
    pairing.revoked_at = None
    pairing.allow_typed_numbers = True
    return {
        "event": EVENT_NAME,
        "gate": GATE,
        "printed_number": TICKET_NUMBER,
    }


async def run() -> int:
    from src.database import async_session_factory

    check_allowed(settings.ENVIRONMENT)
    async with async_session_factory() as session:
        result = await seed_scan_journey(session)
        await session.commit()
    sys.stdout.write(json.dumps(result) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(run()))
