"""The kind of a booking's mails in a test environment (#3041).

A customer is answered everywhere when the address is proven: by the emailed code, which
a deposit always needs, or by the signed-in account with that address. Every other mail
follows the list of testers. Production writes to every customer.
"""

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox, recipients
from src.email_config import email_settings
from src.notifications import outbox_handlers
from tests.bookings.email_code_helpers import (
    create_booking_request,
    get_proof,
    known_studio,
)
from tests.bookings.test_deposits import _deposit_studio
from tests.bookings.test_pay_after_acceptance import _accept, _waive_online_payment
from tests.bookings.test_public_bookings import API, Studio, _book, _slots, _studio
from tests.conftest import EmailSendCall
from tests.factories import make_user
from tests.organisations.support import headers_for

CUSTOMER = "customer@example.com"
TESTER = "tester@example.com"

BUSINESS = "Babydoll Beauty Bar"
RECEIVED = f"We received your booking request at {BUSINESS}"
CONFIRMED = f"Your booking at {BUSINESS} is confirmed"
MOVED = f"Your booking at {BUSINESS} has a new time"
CANCELLED = f"Your booking at {BUSINESS} was cancelled"
ACCEPTED = f"{BUSINESS} accepted your booking request: pay to confirm"

#: Where the case runs, the customer's address, and whether it is written to.
CASES = pytest.mark.parametrize(
    ("environment", "address", "written"),
    [
        ("production", CUSTOMER, True),
        ("staging", CUSTOMER, False),
        ("staging", TESTER, True),
    ],
)


@pytest.fixture(autouse=True)
def staging(monkeypatch: pytest.MonkeyPatch) -> None:
    """A test environment with a mail provider and one tester on its list."""
    monkeypatch.setattr(email_settings, "EMAILS_FROM_EMAIL", "noreply@example.org")
    monkeypatch.setattr(email_settings, "RESEND_API_KEY", "re_test")
    monkeypatch.setattr(email_settings, "EMAIL_RENDER_URL", None)
    monkeypatch.setattr(email_settings, "NON_PRODUCTION_RECIPIENTS", TESTER)
    monkeypatch.setattr(recipients.settings, "ENVIRONMENT", "staging")


async def _left_for(
    db: AsyncSession, calls: list[EmailSendCall], address: str
) -> list[str]:
    """The subjects that reached the provider for ``address``, codes left out."""
    db.expire_all()
    await outbox.drain(db, only_topics=[outbox_handlers.EMAIL_SEND])
    subjects = [call["subject"] for call in calls if call["email_to"] == address]
    return sorted(s for s in subjects if not s.endswith("booking code"))


async def _proven_request(
    db: AsyncSession, client: httpx.AsyncClient
) -> tuple[Studio, dict[str, object]]:
    """A request with a deposit, so with the emailed code."""
    studio = await _deposit_studio(db, client, requires_confirmation=True)
    slot = (await _slots(client, studio))[0]
    proof = await get_proof(db, client, studio, slot, CUSTOMER)
    made = await _book(client, studio, slot, customer_email=CUSTOMER, email_proof=proof)
    assert made.status_code == 201, made.text
    return studio, made.json()


async def _cancel(client: httpx.AsyncClient, receipt: dict[str, object]) -> None:
    token = receipt["manage_token"]
    answer = await client.post(f"{API}/public/bookings/{token}/cancel", json={})
    assert answer.status_code == 200, answer.text


@CASES
async def test_a_free_booking_from_a_new_customer(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    outbound_email_calls: list[EmailSendCall],
    environment: str,
    address: str,
    written: bool,
) -> None:
    monkeypatch.setattr(recipients.settings, "ENVIRONMENT", environment)
    studio = await _studio(db_async, async_client)
    slots = await _slots(async_client, studio)
    made = await _book(async_client, studio, slots[0], customer_email=address)
    assert made.status_code == 201, made.text
    token = made.json()["manage_token"]
    moved = await async_client.post(
        f"{API}/public/bookings/{token}/reschedule", json={"starts_at": slots[-1]}
    )
    assert moved.status_code == 200, moved.text
    await _cancel(async_client, made.json())

    left = await _left_for(db_async, outbound_email_calls, address)
    assert left == (sorted([CONFIRMED, MOVED, CANCELLED]) if written else [])


@CASES
async def test_an_accepted_request_from_a_new_customer(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
    outbound_email_calls: list[EmailSendCall],
    environment: str,
    address: str,
    written: bool,
) -> None:
    monkeypatch.setattr(recipients.settings, "ENVIRONMENT", environment)
    studio = await _studio(db_async, async_client, requires_confirmation=True)
    slot = (await _slots(async_client, studio))[0]
    made = await _book(async_client, studio, slot, customer_email=address)
    assert made.status_code == 201, made.text
    accepted = await _accept(async_client, studio, made.json()["booking"]["id"])
    assert accepted.status_code == 200, accepted.text

    left = await _left_for(db_async, outbound_email_calls, address)
    assert left == (sorted([RECEIVED, CONFIRMED]) if written else [])


async def test_a_code_proves_the_address_of_a_free_booking(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    outbound_email_calls: list[EmailSendCall],
) -> None:
    """The first booking makes the address known, so the second one needs the code."""
    studio, slots = await known_studio(db_async, async_client, email=CUSTOMER)
    assert await _left_for(db_async, outbound_email_calls, CUSTOMER) == []
    proof = await get_proof(db_async, async_client, studio, slots[-1], CUSTOMER)
    made = await create_booking_request(
        async_client, studio, slots[-1], proof, email=CUSTOMER
    )
    assert made.status_code == 201, made.text
    assert await _left_for(db_async, outbound_email_calls, CUSTOMER) == [CONFIRMED]


@pytest.mark.parametrize("own", [True, False])
async def test_a_signed_in_person_is_answered_at_their_own_address(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    outbound_email_calls: list[EmailSendCall],
    own: bool,
) -> None:
    person = await make_user(db_async, verified=True)
    address = str(person.email) if own else CUSTOMER
    studio = await _studio(db_async, async_client)
    made = await create_booking_request(
        async_client,
        studio,
        (await _slots(async_client, studio))[0],
        None,
        email=address,
        headers=headers_for(person),
    )
    assert made.status_code == 201, made.text
    left = await _left_for(db_async, outbound_email_calls, address)
    assert left == ([CONFIRMED] if own else [])


async def test_a_deposit_proves_the_address_for_every_later_mail(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    outbound_email_calls: list[EmailSendCall],
) -> None:
    studio, receipt = await _proven_request(db_async, async_client)
    accepted = await _accept(async_client, studio, receipt["booking"]["id"])
    assert accepted.json()["status"] == "pending_payment"
    await _cancel(async_client, receipt)

    left = await _left_for(db_async, outbound_email_calls, CUSTOMER)
    assert left == sorted([RECEIVED, ACCEPTED, CANCELLED])


async def test_a_waived_deposit_still_proves_the_address(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    outbound_email_calls: list[EmailSendCall],
) -> None:
    studio, receipt = await _proven_request(db_async, async_client)
    await _waive_online_payment(db_async, studio, "switched")
    accepted = await _accept(async_client, studio, receipt["booking"]["id"])
    assert accepted.json()["accepted_without_payment"] is True

    left = await _left_for(db_async, outbound_email_calls, CUSTOMER)
    assert left == sorted([RECEIVED, CONFIRMED])
