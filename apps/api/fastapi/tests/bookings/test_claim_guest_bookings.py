"""Claim guest bookings by verified email (ADR-0058 decision 1, #2225).

``GET /bookings/me/claimable`` lists guest bookings made with the caller's VERIFIED
account email whose business contact no account holds; ``POST /bookings/me/claim``
links those contacts. Refused, never merged: an unverified address, another
person's booking, a contact linked to another account, an erased contact, an
email-change unlink, and the handle a deleted account left.
"""

import uuid

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.models import User
from src.contacts import service as contacts_service
from src.contacts.models import Contact
from src.rate_limit import limiter
from src.utils.email_hash import hash_account_id, hash_email
from tests.bookings.email_code_helpers import book_known
from tests.bookings.test_public_bookings import API, Studio, _slots, _studio
from tests.factories import make_user
from tests.organisations.support import headers_for

CLAIMABLE = f"{API}/me/claimable"
CLAIM = f"{API}/me/claim"
ROW_KEYS = {
    "id",
    "status",
    "starts_at",
    "ends_at",
    "service_name",
    "business_name",
    "business_slug",
}


def _email(prefix: str = "ada") -> str:
    return f"{prefix}-{uuid.uuid4().hex[:8]}@example.com"


async def _guest_book(
    db: AsyncSession,
    client: httpx.AsyncClient,
    studio: Studio,
    email: str,
    *,
    slot: int = 0,
    **extra: object,
) -> str:
    """A booking by a guest (no sign-in) under ``email``; returns the booking id. A
    repeat from a known address answers with the emailed-code step, which
    ``book_known`` completes."""
    slots = await _slots(client, studio)
    resp = await book_known(
        db, client, studio, slots[slot], customer_email=email, **extra
    )
    assert resp.status_code == 201, resp.text
    return str(resp.json()["booking"]["id"])


async def _contact(db: AsyncSession, org_id: str, email: str) -> Contact:
    contact = await db.scalar(
        select(Contact)
        .where(
            Contact.organisation_id == org_id, Contact.email_hash == hash_email(email)
        )
        .execution_options(populate_existing=True)
    )
    assert contact is not None
    return contact


async def _claim(
    client: httpx.AsyncClient, headers: dict[str, str], *booking_ids: str
) -> httpx.Response:
    return await client.post(
        CLAIM, headers=headers, json={"booking_ids": list(booking_ids)}
    )


async def _ids(client: httpx.AsyncClient, headers: dict[str, str]) -> set[str]:
    resp = await client.get(CLAIMABLE, headers=headers)
    assert resp.status_code == 200, resp.text
    return {row["id"] for row in resp.json()["data"]}


def _outcomes(resp: httpx.Response) -> dict[str, str]:
    assert resp.status_code == 200, resp.text
    return {row["booking_id"]: row["outcome"] for row in resp.json()["results"]}


async def test_a_verified_account_lists_and_claims_its_guest_booking(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    account = await make_user(db_async, email=_email())
    account_id, address = account.id, account.email
    headers = headers_for(account)
    # Typed in another case: the match is the normalised address, like the link.
    booking_id = await _guest_book(db_async, async_client, studio, address.upper())

    listed = await async_client.get(CLAIMABLE, headers=headers)
    assert listed.status_code == 200, listed.text
    body = listed.json()
    assert body["count"] == 1
    assert body["page"] == 1
    assert set(body["data"][0]) == ROW_KEYS
    assert body["data"][0]["id"] == booking_id
    assert body["data"][0]["business_slug"] == studio.slug
    # Nothing in the answer is an address, a name or a phone number.
    assert address.lower() not in listed.text.lower()
    assert "Ada Lovelace" not in listed.text
    # The row keys above are the real guard (no phone field). Also check the
    # booked phone's own digits (_body: "+1 473 555 0100") in either spacing:
    # a bare "555" turns up by chance inside random ids and timestamps, which
    # made this test flaky.
    assert "555 0100" not in listed.text
    assert "5550100" not in listed.text

    mine = await async_client.get(f"{API}/me/bookings", headers=headers)
    assert mine.json()["count"] == 0

    claimed = await _claim(async_client, headers, booking_id)
    assert _outcomes(claimed) == {booking_id: "claimed"}
    assert claimed.json()["claimed"] == 1
    assert address.lower() not in claimed.text.lower()

    contact = await _contact(db_async, studio.org_id, address)
    assert contact.user_id == account_id
    mine = await async_client.get(f"{API}/me/bookings", headers=headers)
    assert [row["id"] for row in mine.json()["data"]] == [booking_id]
    assert await _ids(async_client, headers) == set()


async def test_claiming_twice_changes_nothing_the_second_time(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    account = await make_user(db_async, email=_email())
    headers, address = headers_for(account), account.email
    booking_id = await _guest_book(db_async, async_client, studio, address)

    assert _outcomes(await _claim(async_client, headers, booking_id)) == {
        booking_id: "claimed"
    }
    again = await _claim(async_client, headers, booking_id)
    assert _outcomes(again) == {booking_id: "already_claimed"}
    assert again.json()["claimed"] == 0

    contact = await _contact(db_async, studio.org_id, address)
    markers = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.record_id == contact.id, AuditEntry.action == "link_account"
            )
        )
    ).all()
    assert len(markers) == 1


async def test_a_repeated_booking_id_answers_once_in_first_occurrence_order(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    account = await make_user(db_async, email=_email())
    headers, address = headers_for(account), account.email
    first = await _guest_book(db_async, async_client, studio, address)
    unknown = str(uuid.uuid4())

    resp = await _claim(async_client, headers, first, unknown, first)

    assert resp.status_code == 200, resp.text
    assert [(r["booking_id"], r["outcome"]) for r in resp.json()["results"]] == [
        (first, "claimed"),
        (unknown, "not_claimable"),
    ]
    assert resp.json()["claimed"] == 1


async def test_an_unverified_email_lists_and_claims_nothing(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    account = await make_user(db_async, email=_email("unv"), verified=False)
    headers, address = headers_for(account), account.email
    booking_id = await _guest_book(db_async, async_client, studio, address)

    listed = await async_client.get(CLAIMABLE, headers=headers)
    assert listed.status_code == 403
    assert "email_verification_required" in listed.json()["detail"]
    refused = await _claim(async_client, headers, booking_id)
    assert refused.status_code == 403
    assert "email_verification_required" in refused.json()["detail"]
    assert (await _contact(db_async, studio.org_id, address)).user_id is None


async def test_name_or_phone_alone_never_matches(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    account = await make_user(db_async, email=_email("mine"))
    headers = headers_for(account)
    other = _email("other")
    booking_id = await _guest_book(
        db_async,
        async_client,
        studio,
        other,
        customer_name="Test User",
        customer_phone="+1 473 555 0199",
    )

    assert await _ids(async_client, headers) == set()
    outcome = await _claim(async_client, headers, booking_id)
    assert _outcomes(outcome) == {booking_id: "not_claimable"}
    assert (await _contact(db_async, studio.org_id, other)).user_id is None


async def test_a_plus_tag_or_dotted_variant_of_the_address_never_matches(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    stem = uuid.uuid4().hex[:8]
    account = await make_user(db_async, email=f"{stem}@gmail.com")
    headers = headers_for(account)
    tagged = f"{stem}+salon@gmail.com"
    booking_id = await _guest_book(db_async, async_client, studio, tagged)

    assert await _ids(async_client, headers) == set()
    assert _outcomes(await _claim(async_client, headers, booking_id)) == {
        booking_id: "not_claimable"
    }
    assert (await _contact(db_async, studio.org_id, tagged)).user_id is None


async def test_one_person_cannot_claim_another_persons_bookings(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    ada = await make_user(db_async, email=_email("ada"))
    bob = await make_user(db_async, email=_email("bob"))
    ada_headers, bob_headers = headers_for(ada), headers_for(bob)
    adas = await _guest_book(db_async, async_client, studio, ada.email)
    unknown = str(uuid.uuid4())

    assert await _ids(async_client, bob_headers) == set()
    bobs_try = await _claim(async_client, bob_headers, adas, unknown)
    # A real booking of someone else answers exactly like one that does not exist.
    assert _outcomes(bobs_try) == {adas: "not_claimable", unknown: "not_claimable"}
    assert ada.email.lower() not in bobs_try.text.lower()
    assert (await _contact(db_async, studio.org_id, ada.email)).user_id is None
    assert await _ids(async_client, ada_headers) == {adas}


async def test_a_contact_linked_to_another_account_is_refused_and_never_merged(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    address = _email("shared")
    first = await make_user(db_async, email=address)
    booking_id = await _guest_book(db_async, async_client, studio, address)
    contact = await _contact(db_async, studio.org_id, address)
    first_id = first.id
    contact.user_id = first_id
    # `first` moves on, so the address is free for a second account to verify.
    first.email = _email("moved")
    await db_async.commit()
    second = await make_user(db_async, email=address)
    headers = headers_for(second)

    assert await _ids(async_client, headers) == set()
    refused = await _claim(async_client, headers, booking_id)
    assert _outcomes(refused) == {booking_id: "not_claimable"}
    assert (await _contact(db_async, studio.org_id, address)).user_id == first_id


async def test_an_erased_contact_is_never_offered_or_claimed(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    account = await make_user(db_async, email=_email())
    headers, address = headers_for(account), account.email
    booking_id = await _guest_book(db_async, async_client, studio, address)
    contact = await _contact(db_async, studio.org_id, address)
    await contacts_service.erase_contact(db_async, contact)
    await db_async.commit()

    assert await _ids(async_client, headers) == set()
    assert _outcomes(await _claim(async_client, headers, booking_id)) == {
        booking_id: "not_claimable"
    }
    erased = await _contact(db_async, studio.org_id, address)
    assert erased.user_id is None
    assert erased.erased_at is not None


async def test_a_tombstone_of_an_erased_account_is_refused(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    account = await make_user(db_async, email=_email())
    headers, address = headers_for(account), account.email
    booking_id = await _guest_book(db_async, async_client, studio, address)
    contact = await _contact(db_async, studio.org_id, address)
    # Not erased itself, but marked as an erased account's: still never offered.
    contact.erased_account_hash = hash_account_id(uuid.uuid4())
    await db_async.commit()

    assert await _ids(async_client, headers) == set()
    assert _outcomes(await _claim(async_client, headers, booking_id)) == {
        booking_id: "not_claimable"
    }
    assert (await _contact(db_async, studio.org_id, address)).user_id is None


async def _unlinked_by_email_change(
    db: AsyncSession, client: httpx.AsyncClient
) -> tuple[Studio, User, str, str]:
    """A guest booking whose contact was linked to a first account that then moved to
    another address (auth unlinks every contact on an email change)."""
    studio = await _studio(db, client)
    address = _email("moved")
    first = await make_user(db, email=address)
    booking_id = await _guest_book(db, client, studio, address)
    contact = await _contact(db, studio.org_id, address)
    contact.user_id = first.id
    await db.commit()
    await contacts_service.unlink_account(db, first.id)
    first.email = _email("elsewhere")
    await db.commit()
    marked = await _contact(db, studio.org_id, address)
    assert marked.user_id is None
    assert marked.last_account_hash == hash_account_id(first.id)
    return studio, first, address, booking_id


async def test_a_contact_unlinked_by_an_email_change_is_refused_to_a_new_holder(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio, _, address, booking_id = await _unlinked_by_email_change(
        db_async, async_client
    )
    second = await make_user(db_async, email=address)
    headers = headers_for(second)

    assert await _ids(async_client, headers) == set()
    assert _outcomes(await _claim(async_client, headers, booking_id)) == {
        booking_id: "not_claimable"
    }
    assert (await _contact(db_async, studio.org_id, address)).user_id is None


async def test_the_account_that_let_the_address_go_is_refused_too(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    # Only a signed-in booking, which proves the address again, relinks it.
    studio, first, address, booking_id = await _unlinked_by_email_change(
        db_async, async_client
    )
    first.email = address
    await db_async.commit()
    headers = headers_for(first)

    assert await _ids(async_client, headers) == set()
    assert _outcomes(await _claim(async_client, headers, booking_id)) == {
        booking_id: "not_claimable"
    }
    assert (await _contact(db_async, studio.org_id, address)).user_id is None


async def test_the_handle_a_deleted_account_left_is_refused(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    address = _email("gone")
    former = await make_user(db_async, email=address)
    former_id = former.id
    booking_id = await _guest_book(db_async, async_client, studio, address)
    contact = await _contact(db_async, studio.org_id, address)
    contact.user_id = former_id
    await db_async.commit()
    await contacts_service.unlink_account(db_async, former_id, account_deleted=True)
    former.email = _email("deleted")
    await db_async.commit()
    newcomer = await make_user(db_async, email=address)
    headers = headers_for(newcomer)

    assert await _ids(async_client, headers) == set()
    assert _outcomes(await _claim(async_client, headers, booking_id)) == {
        booking_id: "not_claimable"
    }
    refused = await _contact(db_async, studio.org_id, address)
    assert refused.user_id is None
    assert refused.former_user_id == former_id


async def test_each_business_is_claimed_on_its_own(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    first_studio = await _studio(db_async, async_client)
    second_studio = await _studio(db_async, async_client)
    account = await make_user(db_async, email=_email())
    headers, address = headers_for(account), account.email
    first = await _guest_book(db_async, async_client, first_studio, address)
    second = await _guest_book(db_async, async_client, second_studio, address)
    assert await _ids(async_client, headers) == {first, second}

    assert _outcomes(await _claim(async_client, headers, first)) == {first: "claimed"}
    assert await _ids(async_client, headers) == {second}
    assert (
        await _contact(db_async, first_studio.org_id, address)
    ).user_id == account.id
    assert (await _contact(db_async, second_studio.org_id, address)).user_id is None


async def test_claiming_one_booking_brings_the_businesss_others_under_that_address(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    account = await make_user(db_async, email=_email())
    headers, address = headers_for(account), account.email
    early = await _guest_book(db_async, async_client, studio, address, slot=0)
    late = await _guest_book(db_async, async_client, studio, address, slot=-1)

    assert _outcomes(await _claim(async_client, headers, early)) == {early: "claimed"}
    mine = await async_client.get(f"{API}/me/bookings", headers=headers)
    assert {row["id"] for row in mine.json()["data"]} == {early, late}
    assert await _ids(async_client, headers) == set()
    # The other booking now reads as already held.
    assert _outcomes(await _claim(async_client, headers, late)) == {
        late: "already_claimed"
    }


async def test_the_claim_is_audited_without_the_account_in_the_business_history(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    account = await make_user(db_async, email=_email())
    account_id, headers, address = account.id, headers_for(account), account.email
    booking_id = await _guest_book(db_async, async_client, studio, address)
    assert (await _claim(async_client, headers, booking_id)).status_code == 200

    contact = await _contact(db_async, studio.org_id, address)
    # Read the business's history the way its staff do, through the public route.
    history = await async_client.get(
        f"/api/v1/audit/platform_organisation/{studio.org_id}",
        headers=studio.headers,
    )
    assert history.status_code == 200, history.text
    markers = [
        entry
        for entry in history.json()["data"]
        if entry["record_id"] == contact.id and entry["action"] == "link_account"
    ]
    assert len(markers) == 1
    marker = markers[0]
    # No actor on the business's side, and no identity in the values.
    assert marker["actor_user_id"] is None
    assert str(account_id) not in str(marker["changes"])
    assert address not in str(marker["changes"])

    own = await db_async.scalars(
        select(AuditEntry).where(
            AuditEntry.entity_type == "account",
            AuditEntry.entity_id == str(account_id),
            AuditEntry.action == "claim_guest_bookings",
        )
    )
    rows = own.all()
    assert len(rows) == 1
    assert rows[0].actor_user_id == account_id
    assert address not in str(rows[0].changes)


async def test_a_repeat_claim_writes_no_second_account_audit_row(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    account = await make_user(db_async, email=_email())
    account_id, headers = account.id, headers_for(account)
    booking_id = await _guest_book(db_async, async_client, studio, account.email)
    await _claim(async_client, headers, booking_id)
    await _claim(async_client, headers, booking_id)
    rows = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.entity_id == str(account_id),
                AuditEntry.action == "claim_guest_bookings",
            )
        )
    ).all()
    assert len(rows) == 1


async def test_claimable_pages_newest_first(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    studio = await _studio(db_async, async_client)
    account = await make_user(db_async, email=_email())
    headers, address = headers_for(account), account.email
    early = await _guest_book(db_async, async_client, studio, address, slot=0)
    late = await _guest_book(db_async, async_client, studio, address, slot=-1)

    page1 = await async_client.get(CLAIMABLE, headers=headers, params={"size": 1})
    page2 = await async_client.get(
        CLAIMABLE, headers=headers, params={"size": 1, "page": 2}
    )
    assert page1.json()["count"] == 2
    assert [row["id"] for row in page1.json()["data"]] == [late]
    assert [row["id"] for row in page2.json()["data"]] == [early]


async def test_the_claim_needs_the_callers_own_account_token(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    from datetime import timedelta

    from src.auth.utils import create_access_token

    account = await make_user(db_async, email=_email())
    other_app = {
        "Authorization": "Bearer "
        + create_access_token(account.id, timedelta(minutes=5), app="bookings")
    }
    for method, url in (("GET", CLAIMABLE), ("POST", CLAIM)):
        anonymous = await async_client.request(
            method, url, json={"booking_ids": [str(uuid.uuid4())]}
        )
        assert anonymous.status_code == 401
        limited = await async_client.request(
            method, url, headers=other_app, json={"booking_ids": [str(uuid.uuid4())]}
        )
        assert limited.status_code == 401


async def test_the_account_apps_session_can_claim(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from tests.auth.test_account_profile import _account_app_headers

    studio = await _studio(db_async, async_client)
    address = _email()
    headers = await _account_app_headers(async_client, db_async, monkeypatch, address)
    booking_id = await _guest_book(db_async, async_client, studio, address)

    assert await _ids(async_client, headers) == {booking_id}
    assert _outcomes(await _claim(async_client, headers, booking_id)) == {
        booking_id: "claimed"
    }


async def test_the_booking_list_is_bounded_and_not_empty(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    account = await make_user(db_async, email=_email())
    headers = headers_for(account)
    empty = await async_client.post(CLAIM, headers=headers, json={"booking_ids": []})
    assert empty.status_code == 422
    many = await async_client.post(
        CLAIM,
        headers=headers,
        json={"booking_ids": [str(uuid.uuid4()) for _ in range(101)]},
    )
    assert many.status_code == 422


async def test_claiming_is_limited_per_account(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    first = await make_user(db_async, email=_email())
    second = await make_user(db_async, email=_email())
    payload = {"booking_ids": [str(uuid.uuid4())]}
    limiter.reset()
    limiter.enabled = True
    try:
        codes = [
            (
                await async_client.post(CLAIM, headers=headers_for(first), json=payload)
            ).status_code
            for _ in range(11)
        ]
        other = await async_client.post(
            CLAIM, headers=headers_for(second), json=payload
        )
    finally:
        limiter.enabled = False
        limiter.reset()
    assert codes == [200] * 10 + [429]
    # Another account's count is its own.
    assert other.status_code == 200
