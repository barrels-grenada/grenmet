"""Bookings' part of "Download your data": the text typed with a booking (#2921).

``booking.notes`` holds the customer's note when the booking was made on the public page,
and the business's words when it was entered in the Studio or imported. A booking does not
show which account typed a note, a name or a reason, so none of them is given out, from any
source. The cases go through the real page, the real Studio form and the real import, so a
new way to write a note is asked the same question. Every writer names its ``source``,
which the file shows as who entered the booking.
"""

import ast
import json
import uuid
from pathlib import Path

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import personal_export
from src.auth.models import User
from src.bookings.models import Booking
from src.contacts import service as contacts_service
from src.contacts.models import Contact
from tests.bookings import test_acuity_import as acuity
from tests.bookings.test_account_link import _signed_in_book
from tests.bookings.test_public_bookings import API, _slots, _studio
from tests.factories import make_user
from tests.organisations.support import headers_for

API_FOLDER = Path(__file__).parents[2]
BY_THE_BUSINESS = "Always late, her sister asks us not to mention the bill"
BY_THE_CUSTOMER = "Please call when you are ready for me"


def _name(node: ast.expr) -> str:
    return node.attr if isinstance(node, ast.Attribute) else getattr(node, "id", "")


def _writers(source: str) -> list[tuple[int, bool]]:
    """Each place that makes a booking, by line, and whether it names the ``source``. An
    ``insert(Booking)`` never does here: it has to be looked at by a person."""
    found = []
    for node in ast.walk(ast.parse(source)):
        if not isinstance(node, ast.Call):
            continue
        if _name(node.func) == "Booking":
            found.append((node.lineno, "source" in {k.arg for k in node.keywords}))
        elif _name(node.func) == "insert" and any(
            _name(argument) == "Booking" for argument in node.args
        ):
            found.append((node.lineno, False))
    return found


def test_every_writer_of_a_booking_says_who_typed_it() -> None:
    """``Booking.source`` is ``online`` when nobody names it, and the file says who entered
    the booking from it. So a new writer has to say what it is."""
    writers = {
        f"{path.relative_to(API_FOLDER)}:{line}": named
        for folder in ("src", "scripts")
        for path in (API_FOLDER / folder).rglob("*.py")
        for line, named in _writers(path.read_text())
    }
    assert len(writers) >= 3  # the page, the Studio and the import
    silent = [place for place, named in writers.items() if not named]
    assert not silent, f"Name the source of the booking: {silent}"


def test_the_look_for_writers_sees_each_way_to_make_a_booking() -> None:
    seen = _writers(
        "Booking(notes='x')\nmodels.Booking(source='studio')\ninsert(Booking).values(a=1)"
    )
    assert seen == [(1, False), (2, True), (3, False)]


async def _person(db: AsyncSession) -> User:
    return await make_user(db, email=f"kim-{uuid.uuid4().hex[:8]}@example.com")


async def _bookings_of(db: AsyncSession, user: User) -> tuple[list[dict], str]:
    made = await personal_export.build_export(db, user_id=user.id)
    rows = [s["rows"] for s in made["sections"] if s["key"] == "bookings"]
    return (rows[0] if rows else []), json.dumps(made, ensure_ascii=False)


async def test_no_note_typed_with_a_booking_is_in_the_file_whoever_typed_it(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    person = await _person(db_async)
    studio = await _studio(db_async, async_client)
    online = await _signed_in_book(
        async_client,
        studio,
        headers_for(person),
        customer_email=person.email,
        notes=BY_THE_CUSTOMER,
    )
    assert online.status_code == 201, online.text
    entered = await async_client.post(
        f"{API}/org/bookings",
        headers={**studio.headers, "Idempotency-Key": uuid.uuid4().hex},
        json={
            "service_id": studio.service_id,
            "provider_id": studio.provider_ids[0],
            "starts_at": (await _slots(async_client, studio))[-1],
            "customer_name": "Kim Example",
            "customer_email": person.email,
            "notes": BY_THE_BUSINESS,
        },
    )
    assert entered.status_code == 201, entered.text
    stored = set(
        await db_async.scalars(
            select(Booking.notes).where(Booking.organisation_id == studio.org_id)
        )
    )
    assert stored == {BY_THE_CUSTOMER, BY_THE_BUSINESS}

    rows, dump = await _bookings_of(db_async, person)
    assert {r["entered"] for r in rows} == {"online", "by the business"}
    assert BY_THE_BUSINESS not in dump
    assert BY_THE_CUSTOMER not in dump
    assert "Notes, names and reasons typed with a booking" in dump


async def test_an_imported_note_stays_out_also_after_the_booking_is_claimed(
    db_async: AsyncSession,
) -> None:
    person = await _person(db_async)
    salon = await acuity._salon(db_async)
    header = acuity._fixture().splitlines()[0]
    report = await acuity._run(
        db_async,
        salon,
        apply=True,
        csv_text=f'''{header}
9001,"November 20, 2026 9:00 am","December 3, 2026 10:00 am",,Kim,Example,"473-555-0123",{person.email},Luxe Classic,Jeriann,210.00,Yes,0.00,,"{BY_THE_BUSINESS}",,,Dry
''',
    )
    assert report.created == 1
    (booking,) = await acuity._bookings(db_async, salon.org_id)
    assert booking.notes == BY_THE_BUSINESS

    # Not linked to the account yet: not in the file, which says where to claim it.
    rows, dump = await _bookings_of(db_async, person)
    assert rows == []
    assert "Claim past bookings in My bookings" in dump

    contact_id = await db_async.scalar(
        select(Contact.id).where(Contact.organisation_id == salon.org_id)
    )
    assert contact_id is not None
    await contacts_service.claim_by_verified_email(
        db_async, user_id=person.id, contact_ids=[contact_id]
    )
    await db_async.commit()
    rows, dump = await _bookings_of(db_async, person)
    assert [(r["service"], r["entered"]) for r in rows] == [
        ("Luxe Classic", "by the business")
    ]
    assert BY_THE_BUSINESS not in dump
