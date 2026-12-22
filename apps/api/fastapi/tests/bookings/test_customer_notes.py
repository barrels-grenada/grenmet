"""Private client notes (#2054): what a business keeps about a customer.

Colour formula, allergies, preferences. Any signed-in member reads and writes them; an
API key never does, and they never appear on a booking read, so a kiosk or partner key
with `bookings.read` cannot see health detail. Erasing the contact clears them; merging
two contacts keeps both customers' notes.
"""

import uuid

import httpx
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import User
from src.bookings.models import Customer, CustomerNoteVersion
from src.bookings.schemas import STAFF_NOTES_MAX
from tests.bookings.test_public_bookings import API, Studio, _book, _slots, _studio
from tests.factories import drop_name

CONTACTS = "/api/v1/contacts"
KEYS = "/api/v1/organisations/org/api-keys"


async def _customer(
    client: httpx.AsyncClient, studio: Studio, slot: int = 0, **overrides: object
) -> str:
    """Book one slot and return the customer id the Studio sees on the booking."""
    starts_at = (await _slots(client, studio))[slot]
    made = await _book(client, studio, starts_at, **overrides)
    assert made.status_code == 201, made.text
    booking_id = made.json()["booking"]["id"]
    detail = await client.get(
        f"{API}/org/bookings/{booking_id}", headers=studio.headers
    )
    assert detail.status_code == 200, detail.text
    return str(detail.json()["customer"]["id"])


def _url(customer_id: str) -> str:
    return f"{API}/org/customers/{customer_id}/notes"


async def test_a_member_writes_reads_and_clears_the_notes(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    customer_id = await _customer(async_client, studio)

    empty = await async_client.get(_url(customer_id), headers=studio.headers)
    assert empty.status_code == 200, empty.text
    assert empty.json() == {
        "customer_id": customer_id,
        "staff_notes": None,
        "updated_at": None,
        "updated_by_name": None,
    }

    saved = await async_client.put(
        _url(customer_id),
        headers=studio.headers,
        json={"staff_notes": "  Formula 6N + 20 vol\r\nAllergic to latex\x07  "},
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["staff_notes"] == "Formula 6N + 20 vol\nAllergic to latex"
    assert saved.json()["updated_at"] is not None
    again = await async_client.get(_url(customer_id), headers=studio.headers)
    assert again.json()["staff_notes"] == "Formula 6N + 20 vol\nAllergic to latex"

    cleared = await async_client.put(
        _url(customer_id), headers=studio.headers, json={"staff_notes": "   "}
    )
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["staff_notes"] is None
    assert cleared.json()["updated_at"] is None


async def test_notes_longer_than_the_limit_are_refused(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    customer_id = await _customer(async_client, studio)

    response = await async_client.put(
        _url(customer_id),
        headers=studio.headers,
        json={"staff_notes": "x" * (STAFF_NOTES_MAX + 1)},
    )

    assert response.status_code == 422, response.text


async def test_another_business_cannot_read_or_write_them(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    owner = await _studio(db_async, async_client)
    other = await _studio(db_async, async_client)
    customer_id = await _customer(async_client, owner)
    put = await async_client.put(
        _url(customer_id), headers=owner.headers, json={"staff_notes": "Private"}
    )
    assert put.status_code == 200, put.text

    read = await async_client.get(_url(customer_id), headers=other.headers)
    write = await async_client.put(
        _url(customer_id), headers=other.headers, json={"staff_notes": "Overwrite"}
    )
    unknown = await async_client.get(_url(str(uuid.uuid4())), headers=owner.headers)

    assert read.status_code == 404
    assert write.status_code == 404
    assert unknown.status_code == 404
    kept = await async_client.get(_url(customer_id), headers=owner.headers)
    assert kept.json()["staff_notes"] == "Private"


async def test_an_api_key_never_reads_or_writes_them(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    customer_id = await _customer(async_client, studio)
    key = await async_client.post(
        KEYS,
        headers=studio.headers,
        json={"name": "Kiosk", "scopes": ["bookings.read", "bookings.write"]},
    )
    assert key.status_code == 201, key.text
    bearer = {"Authorization": f"Bearer {key.json()['secret']}"}

    read = await async_client.get(_url(customer_id), headers=bearer)
    write = await async_client.put(
        _url(customer_id), headers=bearer, json={"staff_notes": "From a key"}
    )

    assert read.status_code in {401, 403}, read.text
    assert write.status_code in {401, 403}, write.text


async def test_a_booking_read_never_carries_the_notes(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    """The booking detail also answers API keys with `bookings.read`."""
    studio = await _studio(db_async, async_client)
    starts_at = (await _slots(async_client, studio))[0]
    made = await _book(async_client, studio, starts_at)
    booking = made.json()["booking"]
    detail = await async_client.get(
        f"{API}/org/bookings/{booking['id']}", headers=studio.headers
    )
    customer_id = detail.json()["customer"]["id"]
    await async_client.put(
        _url(customer_id), headers=studio.headers, json={"staff_notes": "Latex allergy"}
    )

    again = await async_client.get(
        f"{API}/org/bookings/{booking['id']}", headers=studio.headers
    )

    assert "Latex allergy" not in again.text
    assert "staff_notes" not in again.text


async def test_erasing_the_contact_clears_the_notes(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    customer_id = await _customer(async_client, studio)
    await async_client.put(
        _url(customer_id), headers=studio.headers, json={"staff_notes": "Latex allergy"}
    )
    contact_id = await db_async.scalar(
        select(Customer.contact_id).where(Customer.id == uuid.UUID(customer_id))
    )

    erased = await async_client.post(
        f"{CONTACTS}/org/contacts/{contact_id}/erase", headers=studio.headers
    )

    assert erased.status_code == 200, erased.text
    notes = await async_client.get(_url(customer_id), headers=studio.headers)
    assert notes.json() == {
        "customer_id": customer_id,
        "staff_notes": None,
        "updated_at": None,
        "updated_by_name": None,
    }


async def test_merging_two_contacts_keeps_both_customers_notes(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    kept = await _customer(
        async_client, studio, slot=0, customer_email=f"k-{uuid.uuid4().hex[:6]}@ex.com"
    )
    dropped = await _customer(
        async_client, studio, slot=1, customer_email=f"d-{uuid.uuid4().hex[:6]}@ex.com"
    )
    for customer_id, text in ((kept, "Formula 6N"), (dropped, "Latex allergy")):
        put = await async_client.put(
            _url(customer_id), headers=studio.headers, json={"staff_notes": text}
        )
        assert put.status_code == 200, put.text
    kept_contact, dropped_contact = [
        await db_async.scalar(
            select(Customer.contact_id).where(Customer.id == uuid.UUID(cid))
        )
        for cid in (kept, dropped)
    ]

    merged = await async_client.post(
        f"{CONTACTS}/org/contacts/{kept_contact}/merge",
        headers=studio.headers,
        json={"drop_contact_id": dropped_contact},
    )

    assert merged.status_code == 200, merged.text
    notes = await async_client.get(_url(kept), headers=studio.headers)
    assert notes.json()["staff_notes"] == "Formula 6N\n\nLatex allergy"
    gone = await async_client.get(_url(dropped), headers=studio.headers)
    assert gone.status_code == 404


async def test_an_erased_customer_takes_no_new_notes(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    """Erasure has already run, and nothing would clear notes written afterwards."""
    studio = await _studio(db_async, async_client)
    customer_id = await _customer(async_client, studio)
    contact_id = await db_async.scalar(
        select(Customer.contact_id).where(Customer.id == uuid.UUID(customer_id))
    )
    erased = await async_client.post(
        f"{CONTACTS}/org/contacts/{contact_id}/erase", headers=studio.headers
    )
    assert erased.status_code == 200, erased.text

    response = await async_client.put(
        _url(customer_id), headers=studio.headers, json={"staff_notes": "Latex"}
    )

    assert response.status_code == 409, response.text
    notes = await async_client.get(_url(customer_id), headers=studio.headers)
    assert notes.json()["staff_notes"] is None


async def test_merging_into_a_contact_with_no_customer_keeps_the_notes(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    """The kept contact has never booked: the dropped customer is re-pointed to it
    and keeps its notes, once."""
    studio = await _studio(db_async, async_client)
    customer_id = await _customer(async_client, studio)
    await async_client.put(
        _url(customer_id), headers=studio.headers, json={"staff_notes": "Formula 6N"}
    )
    dropped_contact = await db_async.scalar(
        select(Customer.contact_id).where(Customer.id == uuid.UUID(customer_id))
    )
    created = await async_client.post(
        f"{CONTACTS}/org/contacts",
        headers=studio.headers,
        json={"email": f"k-{uuid.uuid4().hex[:6]}@ex.com", "name": "Ada"},
    )
    assert created.status_code in {200, 201}, created.text
    kept_contact = created.json()["id"]

    merged = await async_client.post(
        f"{CONTACTS}/org/contacts/{kept_contact}/merge",
        headers=studio.headers,
        json={"drop_contact_id": dropped_contact},
    )

    assert merged.status_code == 200, merged.text
    notes = await async_client.get(_url(customer_id), headers=studio.headers)
    assert notes.json()["staff_notes"] == "Formula 6N"


def _history(customer_id: str) -> str:
    return f"{API}/org/customers/{customer_id}/notes/history"


async def test_every_save_is_kept_newest_first_with_who_saved_it(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    customer_id = await _customer(async_client, studio)
    for text in ("Formula 6N", "Formula 7N", ""):
        put = await async_client.put(
            _url(customer_id), headers=studio.headers, json={"staff_notes": text}
        )
        assert put.status_code == 200, put.text
    again = await async_client.put(
        _url(customer_id), headers=studio.headers, json={"staff_notes": "Latex"}
    )
    assert again.json()["updated_by_name"] == "Test User"

    history = await async_client.get(_history(customer_id), headers=studio.headers)

    assert history.status_code == 200, history.text
    versions = history.json()["versions"]
    assert [v["staff_notes"] for v in versions] == [
        "Latex",
        None,
        "Formula 7N",
        "Formula 6N",
    ]
    assert {v["source"] for v in versions} == {"edit"}
    assert {v["changed_by_name"] for v in versions} == {"Test User"}


async def test_an_editor_without_a_name_never_shows_part_of_their_email(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    customer_id = await _customer(async_client, studio)
    saved = await async_client.put(
        _url(customer_id), headers=studio.headers, json={"staff_notes": "Formula 6N"}
    )
    assert saved.json()["updated_by_name"] == "Test User"
    editor_id = await db_async.scalar(select(CustomerNoteVersion.changed_by_user_id))
    editor = await db_async.get(User, editor_id)
    assert editor is not None
    start = await drop_name(db_async, editor)

    notes = await async_client.get(_url(customer_id), headers=studio.headers)
    history = await async_client.get(_history(customer_id), headers=studio.headers)

    assert notes.json()["updated_by_name"] is None
    assert [v["changed_by_name"] for v in history.json()["versions"]] == [None]
    assert start not in notes.text + history.text


async def test_the_history_follows_the_same_access_rules(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    owner = await _studio(db_async, async_client)
    other = await _studio(db_async, async_client)
    customer_id = await _customer(async_client, owner)
    key = await async_client.post(
        KEYS, headers=owner.headers, json={"name": "Kiosk", "scopes": ["bookings.read"]}
    )
    bearer = {"Authorization": f"Bearer {key.json()['secret']}"}

    by_other = await async_client.get(_history(customer_id), headers=other.headers)
    by_key = await async_client.get(_history(customer_id), headers=bearer)

    assert by_other.status_code == 404
    assert by_key.status_code in {401, 403}


async def test_erasure_deletes_every_version(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    customer_id = await _customer(async_client, studio)
    for text in ("Latex allergy", "Latex and nut allergy"):
        await async_client.put(
            _url(customer_id), headers=studio.headers, json={"staff_notes": text}
        )
    contact_id = await db_async.scalar(
        select(Customer.contact_id).where(Customer.id == uuid.UUID(customer_id))
    )

    erased = await async_client.post(
        f"{CONTACTS}/org/contacts/{contact_id}/erase", headers=studio.headers
    )

    assert erased.status_code == 200, erased.text
    left = await db_async.scalar(
        select(func.count())
        .select_from(CustomerNoteVersion)
        .where(CustomerNoteVersion.customer_id == uuid.UUID(customer_id))
    )
    assert left == 0
    history = await async_client.get(_history(customer_id), headers=studio.headers)
    assert history.json()["versions"] == []


async def test_a_merge_moves_the_history_and_records_the_join(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    kept = await _customer(
        async_client, studio, slot=0, customer_email=f"k-{uuid.uuid4().hex[:6]}@ex.com"
    )
    dropped = await _customer(
        async_client, studio, slot=1, customer_email=f"d-{uuid.uuid4().hex[:6]}@ex.com"
    )
    for customer_id, text in ((kept, "Formula 6N"), (dropped, "Latex allergy")):
        await async_client.put(
            _url(customer_id), headers=studio.headers, json={"staff_notes": text}
        )
    kept_contact, dropped_contact = [
        await db_async.scalar(
            select(Customer.contact_id).where(Customer.id == uuid.UUID(cid))
        )
        for cid in (kept, dropped)
    ]

    merged = await async_client.post(
        f"{CONTACTS}/org/contacts/{kept_contact}/merge",
        headers=studio.headers,
        json={"drop_contact_id": dropped_contact},
    )

    assert merged.status_code == 200, merged.text
    versions = (await async_client.get(_history(kept), headers=studio.headers)).json()[
        "versions"
    ]
    assert versions[0] == {
        "staff_notes": "Formula 6N\n\nLatex allergy",
        "source": "merge",
        "changed_by_name": None,
        "changed_at": versions[0]["changed_at"],
    }
    assert {v["staff_notes"] for v in versions[1:]} == {"Formula 6N", "Latex allergy"}
    # The newest change was the merge: no one person wrote the joined text.
    notes = await async_client.get(_url(kept), headers=studio.headers)
    assert notes.json()["updated_by_name"] is None


async def test_saving_the_same_text_again_adds_no_version(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    customer_id = await _customer(async_client, studio)
    for _ in range(3):
        put = await async_client.put(
            _url(customer_id), headers=studio.headers, json={"staff_notes": "Same"}
        )
        assert put.status_code == 200, put.text

    history = await async_client.get(_history(customer_id), headers=studio.headers)

    assert [v["staff_notes"] for v in history.json()["versions"]] == ["Same"]
