"""Organiser public links (#1623): website, public email and phone, WhatsApp and
Instagram, Facebook and TikTok on the organiser profile.

Each link is optional, validated and stored in one normalised form, returned on
the public organiser, and its change logged by field name only (never the value).
Ticket mail shows "Contact the organiser" with the public email or phone."""

import json
from datetime import UTC, datetime

import pytest
from pydantic import ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from src.contacts import social
from src.email_layout import render_fallback
from src.events import emails
from src.events.schemas import OrganiserProfileUpdate
from src.organisations.models import MembershipRole
from tests.events.support import BASE, SessionFactory, client_with_real_roles
from tests.events.test_organiser_profile import (
    PROFILE,
    _organiser,
    _profile_activity,
    _setup,
)

LINKS = {
    "website_url": "HTTPS://Crew.Example.gd/about",
    "public_email": "  hello@crew.example  ",
    "public_phone": "+1 (473) 440-1234",
    "whatsapp": "+1 473 440 5678",
    "instagram": "https://www.instagram.com/crew.gd/?hl=en",
    "facebook": "https://www.facebook.com/crew.events",
    "tiktok": "https://www.tiktok.com/@crew_gd",
}
STORED = {
    "website_url": "https://crew.example.gd/about",
    "public_email": "hello@crew.example",
    "public_phone": "+14734401234",
    "whatsapp": "14734405678",
    "instagram": "crew.gd",
    "facebook": "crew.events",
    "tiktok": "crew_gd",
}
CLEARED = dict.fromkeys(STORED)


# --- pure normalisation ---------------------------------------------------------------


@pytest.mark.parametrize(
    ("field", "raw", "expected"),
    [
        ("website_url", "https://crew.gd", "https://crew.gd/"),
        (
            "website_url",
            "https://xn--crw-cpa.gd/a?b=c#d",
            "https://xn--crw-cpa.gd/a?b=c#d",
        ),
        ("public_phone", "001 473 440 1234", "+14734401234"),
        ("whatsapp", "0014734401234", "14734401234"),
        ("instagram", "@crew.gd", "crew.gd"),
        ("instagram", "instagram.com/crew.gd", "crew.gd"),
        ("facebook", "crew.events", "crew.events"),
        ("facebook", "m.facebook.com/crew.events/", "crew.events"),
        (
            "facebook",
            "https://www.facebook.com/profile.php?id=100012345678",
            "100012345678",
        ),
        ("tiktok", "@crew_gd", "crew_gd"),
        ("tiktok", "tiktok.com/@crew_gd?lang=en", "crew_gd"),
        ("website_url", "   ", None),
        ("public_email", "", None),
        ("tiktok", None, None),
    ],
)
def test_links_are_stored_in_one_normalised_form(
    field: str, raw: str | None, expected: str | None
) -> None:
    assert getattr(OrganiserProfileUpdate(**{field: raw}), field) == expected


@pytest.mark.parametrize(
    ("field", "raw"),
    [
        # The website: https only, a real host, no tricks.
        ("website_url", "javascript:alert(1)"),
        ("website_url", "JavaScript:alert(document.cookie)"),
        ("website_url", "data:text/html,<script>alert(1)</script>"),
        ("website_url", "http://crew.gd"),
        ("website_url", "ftp://crew.gd"),
        ("website_url", "crew.gd"),
        ("website_url", "https://"),
        ("website_url", "https://crew.gd@evil.example"),
        ("website_url", "https://crew gd"),
        ("website_url", "https://crew.gd/‮exe"),
        ("website_url", "https://" + "a" * 500 + ".gd"),
        # Email and phone.
        ("public_email", "not an email"),
        ("public_email", "javascript:alert(1)"),
        ("public_phone", "473 440 1234"),
        ("public_phone", "+0 473 440 1234"),
        ("public_phone", "+1 473"),
        ("public_phone", "+1 473 440 1234 5678 9"),
        ("public_phone", "call me"),
        ("whatsapp", "wa.me/14734401234"),
        ("whatsapp", "+1 473"),
        # Socials: a handle, or an https address on the network's own host.
        ("instagram", "http://instagram.com/crew.gd"),
        ("instagram", "javascript:alert(1)"),
        ("instagram", "https://evil.example/instagram.com/crew"),
        ("instagram", "https://www.instagram.com/p/abc123/"),
        ("instagram", "crew gd"),
        ("facebook", "javascript://www.facebook.com/%0aalert(1)"),
        ("facebook", "http://www.facebook.com/crew.events"),
        ("facebook", "https://www.facebook.com/share/1E5eWWgjK8/"),
        ("facebook", "https://www.facebook.com/groups"),
        ("facebook", "https://www.facebook.com/profile.php"),
        ("facebook", "https://www.facebook.com/profile.php?id=abc"),
        ("facebook", "https://evil.example/crew.events"),
        ("facebook", "crew"),
        ("tiktok", "https://www.tiktok.com/crew_gd"),
        ("tiktok", "https://www.tiktok.com/@crew_gd/video/123"),
        ("tiktok", "http://www.tiktok.com/@crew_gd"),
        ("tiktok", "data:,@crew"),
        ("tiktok", "c"),
        ("tiktok", "a" * 25),
    ],
)
def test_bad_links_are_refused(field: str, raw: str) -> None:
    with pytest.raises(ValidationError):
        OrganiserProfileUpdate(**{field: raw})


def test_bookings_instagram_still_accepts_an_http_address() -> None:
    # Shared helper: bookings keeps its looser rule; Events asks for https.
    assert social.normalise_instagram("http://instagram.com/@crew") == "crew"


# --- the route --------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_owner_sets_links_and_the_public_organiser_returns_them(
    events_db: SessionFactory, db_async: AsyncSession
):
    owner, _ = await _setup(events_db, db_async)
    async with client_with_real_roles(owner) as client:
        resp = await client.patch(PROFILE, json=LINKS)
        assert resp.status_code == 200, resp.text
        public = await client.get(f"{BASE}/organisers/crew")
    assert public.status_code == 200, public.text
    for body in (resp.json(), public.json()):
        assert {key: body[key] for key in STORED} == STORED

    stored = await _organiser(events_db)
    assert {key: getattr(stored, key) for key in STORED} == STORED


@pytest.mark.asyncio
async def test_activity_records_changed_link_names_never_values(
    events_db: SessionFactory, db_async: AsyncSession
):
    owner, _ = await _setup(events_db, db_async)
    async with client_with_real_roles(owner) as client:
        first = await client.patch(PROFILE, json=LINKS)
        # The same links typed another way normalise to what is stored: no change.
        same = await client.patch(
            PROFILE,
            json={"instagram": "@crew.gd", "public_phone": "+14734401234"},
        )
        cleared = await client.patch(PROFILE, json={"tiktok": None, "facebook": ""})
    assert first.status_code == same.status_code == cleared.status_code == 200

    rows = await _profile_activity(events_db)
    assert [row.summary for row in rows] == [
        {"changed": sorted(STORED)},
        {"changed": ["facebook", "tiktok"]},
    ]
    logged = json.dumps([row.summary for row in rows])
    for value in STORED.values():
        assert value not in logged
    stored = await _organiser(events_db)
    assert (stored.facebook, stored.tiktok, stored.instagram) == (None, None, "crew.gd")


@pytest.mark.asyncio
async def test_clearing_every_link_returns_nulls(
    events_db: SessionFactory, db_async: AsyncSession
):
    owner, _ = await _setup(events_db, db_async)
    async with client_with_real_roles(owner) as client:
        await client.patch(PROFILE, json=LINKS)
        resp = await client.patch(PROFILE, json=dict.fromkeys(STORED, "  "))
    assert resp.status_code == 200, resp.text
    assert {key: resp.json()[key] for key in STORED} == CLEARED


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "payload",
    [
        {"website_url": "javascript:alert(1)"},
        {"website_url": "http://crew.gd"},
        {"public_phone": "473 440 1234"},
        {"public_email": "nobody"},
        {"instagram": "https://evil.example/crew"},
        # One bad link refuses the whole edit.
        {"name": "Crew Two", "tiktok": "https://www.tiktok.com/crew"},
    ],
)
async def test_a_bad_link_is_a_422_and_changes_nothing(
    events_db: SessionFactory, db_async: AsyncSession, payload: dict[str, object]
):
    owner, _ = await _setup(events_db, db_async)
    async with client_with_real_roles(owner) as client:
        resp = await client.patch(PROFILE, json=payload)
    assert resp.status_code == 422, resp.text
    stored = await _organiser(events_db)
    assert stored.name == "Crew"
    assert {key: getattr(stored, key) for key in STORED} == CLEARED
    assert await _profile_activity(events_db) == []


@pytest.mark.asyncio
async def test_a_plain_member_cannot_set_links(
    events_db: SessionFactory, db_async: AsyncSession
):
    plain, _ = await _setup(events_db, db_async, role=MembershipRole.MEMBER)
    async with client_with_real_roles(plain) as client:
        resp = await client.patch(PROFILE, json={"website_url": "https://crew.gd"})
    assert resp.status_code == 403, resp.text
    assert (await _organiser(events_db)).website_url is None


# --- ticket mail ------------------------------------------------------------------------

STARTS = datetime(2026, 12, 5, 22, 0, tzinfo=UTC)


def _receipt(brand: emails.Brand):
    return emails.order_confirmation(
        buyer_name="Ann Buyer",
        title="Harbour Night",
        starts_at=STARTS,
        ticket_count=2,
        total_minor=5000,
        currency="XCD",
        organiser="Crew",
        brand=brand,
    )


def test_ticket_mail_names_the_organisers_public_email_and_phone() -> None:
    look = emails.brand(
        "Crew", None, None, email="hello@crew.example", phone="+14734401234"
    )
    receipt = _receipt(look)
    reminder = emails.event_reminder(
        name="Ann Buyer",
        title="Harbour Night",
        starts_at=STARTS,
        venue="Port Louis",
        tickets_url="https://events.barrels.gd/me/tickets",
        brand=look,
    )
    line = "Contact the organiser: hello@crew.example or +14734401234."
    for card in (receipt, reminder):
        assert card.quiet == line
        rendered = render_fallback(card)
        assert line in rendered.text
        assert "Contact the organiser" in rendered.html
    assert "through Barrels Events" not in receipt.footer


def test_ticket_mail_uses_whichever_contact_is_set() -> None:
    phone_only = _receipt(emails.brand("Crew", None, None, phone="+14734401234"))
    assert phone_only.quiet == "Contact the organiser: +14734401234."
    email_only = _receipt(emails.brand("Crew", None, None, email="hello@crew.example"))
    assert email_only.quiet == "Contact the organiser: hello@crew.example."


def test_ticket_mail_without_a_public_contact_keeps_the_old_wording() -> None:
    receipt = _receipt(emails.brand("Crew", None, None))
    assert receipt.quiet is None
    assert "contact Crew through Barrels Events" in receipt.footer
