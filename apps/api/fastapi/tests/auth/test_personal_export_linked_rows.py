"""Download your data: what a business's contact record and an email address give.

The file holds what the account made itself, or what its link to a business covers:

- contact forms and weather data requests are not in the file at all;
- the text typed with a booking (note, name on the booking, reason) is not in it, and a
  business's record has no name, phone or address;
- bookings, their history and added services, waiting lists and consents are in it only
  when made at or after the latest ``link_account`` or ``merge`` audit row of the contact.
  A contact with no date for the link gives none. A claim that is the contact's first
  link, unlink or merge row gives every row; after any other row it counts from the claim;
- mailing lists are in it only when confirmed, and only their names.

The audit rows and the rows they date are written directly, with fixed dates.
"""

import json
import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta

import httpx
import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth import personal_export
from src.auth.models import User
from src.bookings.models import (
    Booking,
    Customer,
    Provider,
    Service,
    WaitlistEntry,
)
from src.contact_forms.models import ContactDataRequest, ContactMessage
from src.contacts import service as contacts_service
from src.contacts.models import ConsentPurpose, Contact, ContactConsent
from src.organisations.models import PlatformOrganisation
from src.subscriptions.models import ListSubscription
from src.utils.datetime import utc_now
from src.utils.email_hash import hash_email
from tests.bookings.email_code_helpers import book_known
from tests.bookings.test_account_link import _book_in, _signed_in_book
from tests.bookings.test_public_bookings import _slots, _studio
from tests.factories import make_user
from tests.organisations.support import headers_for

pytestmark = pytest.mark.asyncio


def _at(year: int, month: int, day: int, hour: int) -> datetime:
    """A naive UTC time, as the database columns hold it."""
    return datetime(year, month, day, hour, tzinfo=UTC).replace(tzinfo=None)


EARLIEST = _at(2026, 11, 1, 9)
BEFORE = _at(2026, 11, 20, 9)
LINK_AT = _at(2026, 12, 1, 10)
BETWEEN = _at(2026, 12, 5, 9)
AFTER = _at(2026, 12, 10, 9)

TYPED = {
    "name": "Marker Typed Name",
    "phone": "+1 473 555 0177",
    "note": "marker typed note",
    "reason": "marker typed reason",
    "contact address": "marker-contact@example.com",
}
FORM = {
    "subject": "marker form subject",
    "message": "marker form message",
    "organisation": "Marker Form Organisation",
    "purpose": "marker form purpose",
}


@dataclass
class Business:
    org_id: str
    contact_id: str
    customer_id: uuid.UUID
    service_id: str
    provider_id: str
    count: int = 0


def _address() -> str:
    return f"member-{uuid.uuid4().hex[:8]}@example.com"


async def _business(db: AsyncSession, user_id: uuid.UUID) -> Business:
    """A business with a contact record held by the account, written directly."""
    org_id = f"org-{uuid.uuid4().hex[:10]}"
    db.add(
        PlatformOrganisation(
            id=org_id, slug=f"slug-{org_id}", name=f"Studio {org_id}", kind="business"
        )
    )
    await db.flush()
    contact = Contact(
        organisation_id=org_id,
        source="test",
        email=TYPED["contact address"],
        email_hash=hash_email(TYPED["contact address"]),
        name=TYPED["name"],
        phone=TYPED["phone"],
        user_id=user_id,
    )
    provider = Provider(organisation_id=org_id, name="Chair")
    service = Service(organisation_id=org_id, name="Service", duration_min=30)
    db.add_all([contact, provider, service])
    await db.flush()
    customer = Customer(organisation_id=org_id, contact_id=contact.id)
    db.add(customer)
    await db.flush()
    return Business(org_id, contact.id, customer.id, service.id, provider.id)


async def _row(
    db: AsyncSession,
    b: Business,
    action: str,
    made_at: datetime,
    *,
    claim: bool = False,
) -> None:
    """The value-free history row ``contacts.service`` writes for a link change."""
    changes = [{"field": "account", "old": None, "new": "linked", "sensitive": False}]
    if claim:
        changes.append(
            {"field": "via", "old": None, "new": "claim", "sensitive": False}
        )
    db.add(
        AuditEntry(
            entity_type="platform_organisation",
            entity_id=b.org_id,
            record_type="contact",
            record_id=b.contact_id,
            organisation_id=b.org_id,
            action=action,
            changes=changes,
            created_at=made_at,
        )
    )


async def _made(db: AsyncSession, b: Business, made_at: datetime, ref: str) -> None:
    """A booking, a consent and a waiting-list entry, all made at ``made_at``."""
    b.count += 1
    starts = made_at + timedelta(days=30 + b.count)
    db.add_all(
        [
            Booking(
                organisation_id=b.org_id,
                provider_id=b.provider_id,
                service_id=b.service_id,
                customer_id=b.customer_id,
                starts_at=starts,
                ends_at=starts + timedelta(minutes=30),
                blocked_from=starts,
                blocked_until=starts + timedelta(minutes=30),
                currency="XCD",
                reference=ref,
                booked_name=TYPED["name"],
                notes=TYPED["note"],
                cancel_reason=TYPED["reason"],
                created_at=made_at,
            ),
            ContactConsent(
                contact_id=b.contact_id,
                organisation_id=b.org_id,
                purpose="marketing",
                granted=True,
                source="test",
                recorded_at=made_at,
            ),
            WaitlistEntry(
                organisation_id=b.org_id,
                service_id=b.service_id,
                contact_id=b.contact_id,
                wanted_on=date(2027, 2, 3) + timedelta(days=b.count),
                window_from=540,
                window_to=720,
                expires_at=utc_now() + timedelta(days=5),
                created_at=made_at,
            ),
        ]
    )


async def _file_of(db: AsyncSession, user_id: uuid.UUID) -> tuple[dict, str]:
    db.expire_all()
    made = await personal_export.build_export(db, user_id=user_id)
    return made, json.dumps(made, ensure_ascii=False)


def _rows(made: dict, key: str) -> list[dict]:
    found = [s["rows"] for s in made["sections"] if s["key"] == key]
    return found[0] if found else []


def _refs(made: dict) -> list[str]:
    return sorted(r["reference"] for r in _rows(made, "bookings"))


def _no_typed_text(dump: str) -> None:
    found = [place for place, text in TYPED.items() if text in dump]
    assert not found, f"Typed text in the file: {found}"


async def _account_with_business(
    db: AsyncSession,
) -> tuple[uuid.UUID, Business]:
    user = await make_user(db, email=_address())
    user_id = user.id
    return user_id, await _business(db, user_id)


async def _all_rows(db: AsyncSession, b: Business) -> None:
    await _made(db, b, EARLIEST, "REF-EARLIEST")
    await _made(db, b, BEFORE, "REF-BEFORE")
    await _made(db, b, BETWEEN, "REF-BETWEEN")
    await _made(db, b, AFTER, "REF-AFTER")
    await db.commit()


async def test_only_rows_made_since_the_link_are_in_the_file(
    db_async: AsyncSession,
) -> None:
    user_id, b = await _account_with_business(db_async)
    await _row(db_async, b, "link_account", LINK_AT)
    await _all_rows(db_async, b)

    made, dump = await _file_of(db_async, user_id)
    assert _refs(made) == ["REF-AFTER", "REF-BETWEEN"]
    assert len(_rows(made, "booking_waiting_lists")) == 2
    assert len(_rows(made, "business_consents")) == 2
    _no_typed_text(dump)


async def test_a_contact_with_no_date_for_the_link_gives_nothing(
    db_async: AsyncSession,
) -> None:
    user_id, b = await _account_with_business(db_async)
    await _all_rows(db_async, b)

    made, dump = await _file_of(db_async, user_id)
    assert _rows(made, "bookings") == []
    assert _rows(made, "booking_waiting_lists") == []
    assert _rows(made, "business_consents") == []
    (record,) = _rows(made, "business_records")
    assert record["linked_at"] is None
    _no_typed_text(dump)


async def test_a_business_record_has_the_business_and_the_link_time_only(
    db_async: AsyncSession,
) -> None:
    user_id, b = await _account_with_business(db_async)
    await _row(db_async, b, "link_account", LINK_AT)
    await db_async.commit()

    made, dump = await _file_of(db_async, user_id)
    (record,) = _rows(made, "business_records")
    assert set(record) == {"business", "linked_at"}
    assert record["linked_at"] == "2026-12-01T10:00:00Z"
    _no_typed_text(dump)


async def test_the_latest_merge_row_counts_like_a_link_row(
    db_async: AsyncSession,
) -> None:
    user_id, b = await _account_with_business(db_async)
    await _row(db_async, b, "link_account", LINK_AT)
    await _row(db_async, b, "merge", _at(2026, 12, 7, 9))
    await _all_rows(db_async, b)

    made, dump = await _file_of(db_async, user_id)
    assert _refs(made) == ["REF-AFTER"]
    _no_typed_text(dump)


async def test_a_claim_that_is_the_first_row_gives_older_rows_but_no_typed_text(
    db_async: AsyncSession,
) -> None:
    user_id, b = await _account_with_business(db_async)
    await _row(db_async, b, "link_account", LINK_AT, claim=True)
    await _all_rows(db_async, b)

    made, dump = await _file_of(db_async, user_id)
    assert len(_refs(made)) == 4
    assert len(_rows(made, "business_consents")) == 4
    _no_typed_text(dump)
    said = " ".join(
        [s["note"] for s in made["sections"]]
        + [i["what"] + i["why"] for i in made["not_included"]]
    )
    assert "or that you claimed" in said
    assert "unless you claimed them" in said
    assert "If we have no date for the link, none are in the file." in said


async def test_a_merge_made_by_the_service_dates_the_rows_that_follow(
    db_async: AsyncSession,
) -> None:
    """The merge row is written by ``merge_contacts`` itself, so a renamed action fails here."""
    user_id, b = await _account_with_business(db_async)
    await _row(db_async, b, "link_account", LINK_AT)
    other = Contact(
        organisation_id=b.org_id,
        source="test",
        email="marker-other@example.com",
        email_hash=hash_email("marker-other@example.com"),
    )
    db_async.add(other)
    await db_async.flush()
    other_id = other.id
    other_customer = Customer(organisation_id=b.org_id, contact_id=other_id)
    db_async.add(other_customer)
    await db_async.flush()
    await _made(db_async, b, AFTER, "REF-OWN")
    kept_customer = b.customer_id
    b.customer_id = other_customer.id
    await _made(db_async, b, AFTER, "REF-OTHER")
    b.customer_id = kept_customer
    actor_id = (await make_user(db_async)).id
    await db_async.commit()
    assert _refs((await _file_of(db_async, user_id))[0]) == ["REF-OWN"]

    actor = await db_async.get(User, actor_id)
    assert actor is not None
    await contacts_service.merge_contacts(
        db_async, actor, b.contact_id, other_id, organisation_id=b.org_id
    )
    await db_async.commit()
    made, dump = await _file_of(db_async, user_id)
    assert _rows(made, "bookings") == []

    await _made(db_async, b, utc_now(), "REF-AFTER-MERGE")
    await db_async.commit()
    made, dump = await _file_of(db_async, user_id)
    assert _refs(made) == ["REF-AFTER-MERGE"]
    assert "marker-other@example.com" not in dump


@pytest.mark.parametrize("earlier", ["unlink_account", "link_account", "merge"])
async def test_a_claim_after_another_row_counts_from_the_claim(
    db_async: AsyncSession, earlier: str
) -> None:
    user_id, b = await _account_with_business(db_async)
    await _row(db_async, b, earlier, _at(2026, 11, 25, 9))
    await _row(db_async, b, "link_account", LINK_AT, claim=True)
    await _all_rows(db_async, b)

    made, dump = await _file_of(db_async, user_id)
    assert _refs(made) == ["REF-AFTER", "REF-BETWEEN"]
    assert len(_rows(made, "business_consents")) == 2
    _no_typed_text(dump)


async def test_an_unlink_row_as_the_latest_gives_no_date(
    db_async: AsyncSession,
) -> None:
    user_id, b = await _account_with_business(db_async)
    await _row(db_async, b, "link_account", LINK_AT)
    await _row(db_async, b, "unlink_account", BETWEEN)
    await _all_rows(db_async, b)

    made, _ = await _file_of(db_async, user_id)
    assert _rows(made, "bookings") == []


@pytest.mark.parametrize("verified", [False, True])
async def test_contact_forms_and_data_requests_are_never_in_the_file(
    db_async: AsyncSession, verified: bool
) -> None:
    email = _address()
    person = await make_user(db_async, email=email, verified=verified)
    person_id = person.id
    db_async.add_all(
        [
            ContactMessage(
                site="gms",
                name=TYPED["name"],
                email=email,
                subject=FORM["subject"],
                message=FORM["message"],
            ),
            ContactDataRequest(
                site="gms",
                name=TYPED["name"],
                email=email,
                organisation=FORM["organisation"],
                purpose=FORM["purpose"],
                parameters=["temperature"],
                stations="MBIA",
                period_start=date(2026, 1, 1),
                period_end=date(2026, 1, 31),
                data_format="csv",
                intended_use="research",
                consent_at=utc_now(),
            ),
        ]
    )
    await db_async.commit()

    made, dump = await _file_of(db_async, person_id)
    keys = {s["key"] for s in made["sections"]}
    assert not keys & {"contact_messages", "data_requests"}
    assert not [text for text in FORM.values() if text in dump]
    assert any("contact form" in item["what"] for item in made["not_included"])


async def test_only_the_names_of_confirmed_mailing_lists_are_in_the_file(
    db_async: AsyncSession,
) -> None:
    email = _address()
    person = await make_user(db_async, email=email)
    person_id = person.id
    for key, status in (
        ("confirmedlist", "confirmed"),
        ("pendinglist", "pending"),
        ("endedlist", "unsubscribed"),
    ):
        db_async.add(
            ListSubscription(
                list_key=key,
                email=email,
                email_hash=None,
                status=status,
                requested_at=_at(2026, 1, 5, 8),
                confirmed_at=_at(2026, 1, 6, 8),
            )
        )
    await db_async.commit()

    made, dump = await _file_of(db_async, person_id)
    assert _rows(made, "mailing_lists") == [{"list": "confirmedlist"}]
    assert "pendinglist" not in dump
    assert "endedlist" not in dump
    assert "2026-01-05" not in dump
    assert "confirmed on your address" in dump


async def test_a_signed_in_booking_is_in_the_file_without_its_typed_text(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    email = _address()
    person = await make_user(db_async, email=email)
    person_id = person.id
    resp = await _signed_in_book(
        async_client,
        studio,
        headers_for(person),
        customer_email=email,
        customer_name=TYPED["name"],
        customer_phone=TYPED["phone"],
        notes=TYPED["note"],
    )
    assert resp.status_code == 201, resp.text
    await db_async.execute(
        update(Booking)
        .where(Booking.organisation_id == studio.org_id)
        .values(cancel_reason=TYPED["reason"])
    )
    await db_async.commit()

    made, dump = await _file_of(db_async, person_id)
    assert len(_rows(made, "bookings")) == 1
    assert len(_rows(made, "business_records")) == 1
    _no_typed_text(dump)


async def test_a_claimed_past_booking_is_in_the_file_without_its_typed_text(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    email = _address()
    slots = await _slots(async_client, studio)
    past = await book_known(
        db_async,
        async_client,
        studio,
        slots[0],
        customer_email=email,
        customer_name=TYPED["name"],
        customer_phone=TYPED["phone"],
        notes=TYPED["note"],
    )
    assert past.status_code == 201, past.text
    person = await make_user(db_async, email=email)
    person_id = person.id
    contact_id = await db_async.scalar(
        select(Contact.id).where(Contact.organisation_id == studio.org_id)
    )
    assert contact_id is not None
    await contacts_service.claim_by_verified_email(
        db_async, user_id=person_id, contact_ids=[contact_id]
    )
    await db_async.commit()

    made, dump = await _file_of(db_async, person_id)
    assert len(_rows(made, "bookings")) == 1
    _no_typed_text(dump)


async def test_each_person_downloads_their_own_contact_only(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    """Two people book at one business, one after the other, each with a contact of their
    own. Neither file has the other one's booking or choices. A merge of the
    first person's two contacts gives only what is made from then on."""
    studio = await _studio(db_async, async_client, providers=2)
    address = _address()
    first = await make_user(db_async, email=address)
    first_id = first.id
    await _book_in(async_client, studio, first, 0)
    earlier = await contacts_service.find_by_email(db_async, studio.org_id, address)
    assert earlier is not None
    earlier_id = earlier.id
    await contacts_service.unlink_account(db_async, first_id)
    first.email = _address()
    await db_async.commit()

    second = await make_user(db_async, email=address)
    second_id = second.id
    await _book_in(async_client, studio, second, 0)
    for contact_id in await db_async.scalars(
        select(Contact.id).where(Contact.organisation_id == studio.org_id)
    ):
        contact = await db_async.get_one(Contact, contact_id)
        await contacts_service.set_consent(
            db_async,
            contact,
            ConsentPurpose.MARKETING
            if contact_id == earlier_id
            else ConsentPurpose.SERVICE,
            True,
            source="test",
        )
    await db_async.commit()

    made, _ = await _file_of(db_async, first_id)
    assert _rows(made, "business_records") == []
    assert _refs(made) == []
    assert _rows(made, "business_consents") == []
    made, _ = await _file_of(db_async, second_id)
    own = _refs(made)
    assert len(own) == 1
    assert [row["purpose"] for row in _rows(made, "business_consents")] == ["service"]
    assert len(_rows(made, "business_records")) == 1

    # The first person books again, now under the new address, and staff merge.
    await _book_in(async_client, studio, await db_async.get_one(User, first_id), 0)
    again = await db_async.scalar(select(Contact).where(Contact.user_id == first_id))
    assert again is not None
    assert again.id != earlier_id
    made, _ = await _file_of(db_async, first_id)
    [later] = _refs(made)
    assert later not in own
    actor = await make_user(db_async)
    again = await db_async.scalar(select(Contact).where(Contact.user_id == first_id))
    assert again is not None
    await contacts_service.merge_contacts(
        db_async, actor, again.id, earlier_id, organisation_id=studio.org_id
    )
    await db_async.commit()

    made, _ = await _file_of(db_async, first_id)
    assert _refs(made) == []
    assert _rows(made, "business_consents") == []
    made, _ = await _file_of(db_async, second_id)
    assert _refs(made) == own
