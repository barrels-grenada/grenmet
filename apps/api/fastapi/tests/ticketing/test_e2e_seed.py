"""The browser-journey seed: refuses outside local, and a rerun starts clean."""

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.ticketing import e2e_seed
from src.ticketing.models import TicketingTicket

from .support import outcome_of, scan

pytestmark = pytest.mark.usefixtures("db_async")


@pytest.mark.parametrize("environment", ["staging", "production"])
def test_the_seed_refuses_outside_local(environment: str) -> None:
    with pytest.raises(e2e_seed.E2eSeedRefusedError, match="ENVIRONMENT=local"):
        e2e_seed.check_allowed(environment)


async def test_the_seeded_ticket_is_admitted_once_and_a_rerun_resets_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    await e2e_seed.seed_scan_journey(db_async)
    await db_async.commit()

    first = await scan(async_client, e2e_seed.PAIRING_SECRET, e2e_seed.TICKET_NUMBER)
    second = await scan(async_client, e2e_seed.PAIRING_SECRET, e2e_seed.TICKET_NUMBER)
    assert outcome_of(first) == "admitted"
    assert outcome_of(second) == "already_admitted"

    await e2e_seed.seed_scan_journey(db_async)
    await db_async.commit()
    count = await db_async.scalar(
        select(func.count(TicketingTicket.id)).where(
            TicketingTicket.barcode_value == e2e_seed.TICKET_BARCODE
        )
    )
    assert count == 1
    again = await scan(async_client, e2e_seed.PAIRING_SECRET, e2e_seed.TICKET_BARCODE)
    assert outcome_of(again) == "admitted"
