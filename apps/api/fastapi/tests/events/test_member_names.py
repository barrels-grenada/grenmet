"""The name and page address other people see for a member (``member_names.py``)."""

import asyncio
import hmac
import re
import uuid
from datetime import timedelta
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.routing import APIRoute
from limits.storage import MemoryStorage, memory
from limits.strategies import MovingWindowRateLimiter
from sqlalchemy import select, update

from src.auth.models import User
from src.config import settings
from src.events import member_names, router
from src.events.models import MemberProfile, ReservedMemberHandle
from src.events.schemas import ConnectionCreate
from src.events.service import people
from src.rate_limit import account_address, limiter
from tests.events.support import (
    ALEX,
    BASE,
    DANA,
    SessionFactory,
    client_as,
    make_user,
    persist,
    profiles,
    seed,
)
from tests.naive_time import naive_utc

GROUP = f"{BASE}/groups/anse-runners"
ID = uuid.UUID("0123456789ab4def8123456789abcdef")
NEUTRAL = member_names.neutral_handle(ID)


def _person(first: str, last: str, email: str) -> User:
    user = make_user("Asha")
    user.first_name, user.last_name, user.email = first, last, email
    user.username = f"asha_{user.id.hex[:6]}"
    return user


async def _older_member(factory: SessionFactory, user: User, **saved: str) -> None:
    """A profile as sign-ups with no name got it before the rule."""
    await persist(factory, user)
    async with factory() as db:
        db.add(MemberProfile(user_id=user.id, interests=[], intents=[], **saved))
        await db.commit()


async def _saved(factory: SessionFactory, user: User) -> tuple[str, str]:
    async with factory() as db:
        profile = await db.get(MemberProfile, user.id)
        assert profile is not None
        return profile.handle, profile.display_name


def _nameless() -> User:
    return _person("asha.example", "", "asha.example@example.test")


# --- The rule -----------------------------------------------------------------------


@pytest.mark.parametrize(
    ("handle", "saved", "first", "last", "shown"),
    [
        # A name copied from the account that the shared rule shows.
        ("asha", "Asha Example", "Asha", "Example", ("asha", "Asha Example")),
        ("asha-3f9a", "Asha Example", "Asha", "Example", ("asha-3f9a", "Asha Example")),
        # A name the rule leaves out, with or without a last name.
        ("asha-e", "asha.e", "asha.e", "", (NEUTRAL, None)),
        ("asha-e-3f9a", "asha.e", "asha.e", "", (NEUTRAL, None)),
        ("asha-e", "asha.e Example", "asha.e", "Example", (NEUTRAL, None)),
        ("asha-e", "ASHA.E", "", "", (NEUTRAL, None)),
        # The account changed after the profile was made: its name, its last name only,
        # its email address, or both.
        ("asha-e", "asha.e", "Asha", "Example", (NEUTRAL, None)),
        ("asha-e", "asha.e Example", "Asha", "Example", (NEUTRAL, None)),
        ("asha-e", "asha.e Example", "asha.e", "Sample", (NEUTRAL, None)),
        ("old-name", "old.name", "old.name", "", (NEUTRAL, None)),
        ("old-name", "old.name", "Asha", "Example", (NEUTRAL, None)),
        ("old-name", "old.name Example", "Asha", "Example", (NEUTRAL, None)),
        # A first name left out that begins the last name is still left out.
        ("al", "Al Example", "al", "alvarez", (NEUTRAL, "Al Example")),
        # Chosen by the member, so shown as chosen, never as the account's full name.
        ("asha", "Asha", "Asha", "Example", ("asha", "Asha")),
        ("asha", "Member", "Asha", "Example", ("asha", None)),
        ("runner", "Spice Runner", "asha.e", "", ("runner", "Spice Runner")),
    ],
)
def test_what_is_shown(
    handle: str, saved: str, first: str, last: str, shown: tuple[str, str | None]
):
    member = member_names.shown_member(
        ID, handle, saved, first=first, last=last, email="asha.e@example.test"
    )
    assert (member.handle, member.name) == shown
    assert member.chip.display_name == (shown[1] or "Member")


@pytest.mark.parametrize(
    ("handle", "saved", "email", "shown"),
    [
        # The first name also starts the email address.
        ("asha", "Asha", "asha", ("asha", "Asha")),
        ("asha", "Asha Example", "asha", ("asha", "Asha Example")),
        ("asha-3f9a", "Asha Example", "asha", ("asha-3f9a", "Asha Example")),
        # Saved with no name: a name added to the account since changes nothing, with
        # the email address the profile was made from or with another one.
        ("asha", "asha", "asha", (NEUTRAL, None)),
        ("asha", "asha", "new.address", (NEUTRAL, None)),
        ("asha-1987", "asha.1987", "asha.1987", (NEUTRAL, None)),
        ("asha-1987", "asha.1987", "new.address", (NEUTRAL, None)),
        ("asha-1987", "Asha.1987", "asha.1987", (NEUTRAL, None)),
        # A year from the email address is not the ending that keeps an address unique.
        ("asha-1987", "Asha Example", "asha.1987", (NEUTRAL, "Asha Example")),
        ("asha-1987", "Asha Example", "new.address", ("asha-1987", "Asha Example")),
        # The first and last name together also start the email address.
        ("asha-example", "Asha", "asha.example", ("asha-example", "Asha")),
        ("asha-example-3f9a", "Asha", "asha.example", ("asha-example-3f9a", "Asha")),
        ("asha-example", "asha.example", "asha.example", (NEUTRAL, None)),
        ("asha-example-1987", "Asha", "asha.example.1987", (NEUTRAL, "Asha")),
        # A member can type a longer address than the ones made here.
        (
            "asha-example-of-gouyave",
            "Asha",
            "asha.example.of.gouyave",
            (NEUTRAL, "Asha"),
        ),
        ("asha-example-of-gouya", "Asha", "asha.example.of.gouyave", (NEUTRAL, "Asha")),
        (
            "asha-example-of-gouyave",
            "Asha",
            "new.address",
            ("asha-example-of-gouyave", "Asha"),
        ),
    ],
)
def test_an_own_name_that_also_starts_the_email_address(
    handle: str, saved: str, email: str, shown: tuple[str, str | None]
):
    member = member_names.shown_member(
        ID,
        handle,
        saved,
        first="Asha",
        last="Example",
        email=f"{email}@example.test",
    )
    assert (member.handle, member.name) == shown


@pytest.mark.parametrize("email", ["old.name", "old--name", "old.-name", "Old__Name"])
@pytest.mark.parametrize(
    "handle", ["old-name", "old--name", "old-name-", "old---name--", "old--name--3f9a"]
)
def test_more_hyphens_make_no_other_address(handle: str, email: str):
    for saved in ("Asha", "Spice Runner"):
        member = member_names.shown_member(
            ID,
            handle,
            saved,
            first="Asha",
            last="Example",
            email=f"{email}@example.test",
        )
        assert (member.handle, member.name) == (NEUTRAL, saved)


@pytest.mark.parametrize(
    ("handle", "start", "shown"),
    [
        ("old--name-of-the-long-road", "old.name.of.the.long.road", NEUTRAL),
        ("old-name--of-the-long", "old.name.of.the.long.road", NEUTRAL),
        # Long only because of its hyphens, so it says no more than "old-n".
        ("old" + "-" * 19 + "n", "old.name.of.the.long.road", None),
        # The member's own name, typed with more hyphens.
        ("asha--example", "asha--example", None),
    ],
)
def test_an_address_is_as_long_as_it_is_without_extra_hyphens(
    handle: str, start: str, shown: str | None
):
    member = member_names.shown_member(
        ID,
        handle,
        "Asha",
        first="Asha",
        last="Example",
        email=f"{start}@example.test",
    )
    assert (member.handle, member.name) == (shown or handle, "Asha")


# What an email address starts with, the handles that say it, and handles that do not.
# A new way to write an address belongs here, not in a test of its own.
LONG = "asha.example.of.the.long.road.to.gouyave"
AWKWARD: list[tuple[str, list[str], list[str]]] = [
    # Nothing but signs says nothing.
    ("---", [], ["member", "x-member"]),
    ("...", [], ["member"]),
    ("_+_", [], ["member"]),
    # One letter or digit, which a made address fills up.
    ("x", ["x-", "x---", "x-member", "x-3f9a", "x-member-3f9a"], ["xy", "x-ray"]),
    ("x--", ["x-", "x--", "x-member", "x---3f9a"], ["xx", "member"]),
    (".x.", ["x-", "x-member"], ["x-o"]),
    ("7", ["7-", "7-member"], ["77"]),
    ("X+events", ["x-", "x-member", "x-events", "xevents"], ["events"]),
    # Two letters, and hyphens or dots between, before or after them.
    ("al", ["al", "al-", "a-l", "al-3f9a"], ["ali", "la"]),
    ("a.l", ["al", "a-l", "a--l", "a-l-"], ["ali"]),
    ("-a..l-", ["al", "a-l"], ["a-li"]),
    ("josé", ["jose", "jos", "jose-3f9a"], ["joseph"]),
    # Capitals, digits and signs.
    ("ASHA.E", ["asha-e", "ashae", "asha--e-", "asha-e-3f9a"], ["asha"]),
    ("1987", ["1987", "19-87", "1987-", "1987-3f9a"], ["198", "19870"]),
    ("asha.1987", ["asha-1987", "asha1987"], ["asha", "asha-1988"]),
    ("asha_o'neil", ["asha-o-neil", "ashaoneil", "asha-oneil"], ["asha-o"]),
    # A tag: the part before the plus sign is an address too.
    ("asha+", ["asha", "asha-", "asha-3f9a"], ["ash"]),
    ("asha+events", ["asha", "a-sha", "asha-events", "ashaevents"], ["events"]),
    ("asha.e+a+b", ["asha-e", "ashae", "asha-e-a-b"], ["asha", "a-b"]),
    ("asha.1987+events", ["asha-1987", "asha-1987-events"], ["asha"]),
    ("+events", ["events", "events-3f9a"], ["event"]),
    # Longer than an address made here, and than one a member can type.
    (
        LONG,
        [
            "asha-example-of-the",
            "asha-example-of-the-",
            "asha-example-of-the-3f9a",
            "ashaexampleofthe",
            "ashaexampleofthelongroadtogouy",
            "asha-example-of-the-long-road",
        ],
        ["asha", "asha-example", "asha-example-of-th", "long-road"],
    ),
    (f"{LONG}+events", ["asha-example-of-the", "ashaexampleofthelong"], ["asha"]),
    ("a.b.c.d.e.f.g.h.i.j.k.l", ["abcdefghij", "a-b-c-d-e-f-g-h-i-j-k"], ["abc"]),
    ("a" * 64, ["a" * 20, "a" * 30, "a-" * 5 + "a" * 15], ["a" * 19]),
]


@pytest.mark.parametrize(("start", "said", "not_said"), AWKWARD)
def test_an_awkward_address_is_never_said_by_a_handle(
    start: str, said: list[str], not_said: list[str]
):
    for saved in ("Spice Runner", "Member", start):
        shown = {
            handle: member_names.shown_member(
                ID,
                handle,
                saved,
                first="Spice",
                last="Runner",
                email=f"{start}@example.test",
            ).handle
            for handle in (*said, *not_said)
        }
        assert shown == {
            **dict.fromkeys(said, NEUTRAL),
            **{handle: handle for handle in not_said},
        }


@pytest.mark.parametrize(
    ("first", "last", "start", "handle"),
    [
        ("Asha", "Example", "asha+events", "asha"),
        ("Asha", "Example", "asha.example+events", "asha-example"),
        ("Asha", "Example", "asha.example", "ashaexample"),
        ("X", "Example", "x", "x-member"),
        ("X", "Example", "x+events", "x-"),
    ],
)
def test_an_own_name_stays_readable_beside_an_awkward_address(
    first: str, last: str, start: str, handle: str
):
    member = member_names.shown_member(
        ID, handle, first, first=first, last=last, email=f"{start}@example.test"
    )
    assert (member.handle, member.name) == (handle, first)


@pytest.mark.parametrize("name", ["Asha.E", "Asha.E+Events"])
def test_a_name_that_starts_an_address_with_a_tag_is_left_out(name: str):
    member = member_names.shown_member(
        ID,
        "runner",
        name,
        first="Spice",
        last="Runner",
        email="asha.e+events@example.test",
    )
    assert (member.handle, member.name) == ("runner", None)


def test_long_names_are_compared_as_they_were_shortened():
    long = "asha.with.a.very.long.sign.in.name"
    member = member_names.shown_member(
        ID,
        member_names.handle_base(long),
        long,
        first="Asha",
        last="Example",
        email=f"{long}@example.test",
    )
    assert (member.handle, member.name) == (NEUTRAL, None)


def test_a_neutral_address_leads_back_to_its_member_and_hides_the_id():
    assert ConnectionCreate(handle=NEUTRAL).handle == NEUTRAL
    assert member_names.neutral_handle(ID) == NEUTRAL
    assert member_names.neutral_handle_owner(NEUTRAL) == ID
    near = uuid.UUID(int=ID.int + 1)
    assert member_names.neutral_handle(near)[:8] != NEUTRAL[:8]
    for text in ("asha", "member-3f9a", "m-asha", NEUTRAL[:-1]):
        assert member_names.neutral_handle_owner(text) is None


def test_all_neutral_shapes_are_reserved_but_only_base32_is_decoded():
    for char in "0189-":
        handle = "m-" + char * 26
        assert member_names.is_reserved_handle(handle)
        assert member_names.neutral_handle_owner(handle) is None
    assert member_names.is_reserved_handle(NEUTRAL)
    assert not member_names.is_reserved_handle(NEUTRAL[:-1])
    assert not member_names.is_reserved_handle(NEUTRAL + "a")
    assert not member_names.is_reserved_handle("x-" + "0" * 26)


@pytest.mark.parametrize(
    ("first", "last", "seed", "name"),
    [
        ("Asha", "Example", "Asha", "Asha Example"),
        ("asha.e", "Example", "Example", "Example"),
        ("", "Example", "Example", "Example"),
        ("asha.e", "", None, "Member"),
        ("al", "alvarez", None, "Member"),
        ("Asha", "E" * 100, "Asha", "Asha " + "E" * 75),
    ],
)
def test_what_a_new_profile_saves(first: str, last: str, seed: str | None, name: str):
    user = _person(first, last, "asha.e@example.test")
    assert member_names.new_names(user) == (seed, name)


@pytest.mark.parametrize(
    ("last", "email", "seed", "name"),
    [
        ("Example", "example", None, "Member"),
        ("Example Sample", "example.sample", None, "Example Sample"),
        ("Example", "sample", "Example", "Example"),
        ("Asha", "sample", None, "Asha"),
    ],
)
def test_a_new_profile_with_only_a_last_name_to_show(
    last: str, email: str, seed: str | None, name: str
):
    user = _person("asha", last, f"{email}@example.test")
    assert member_names.new_names(user) == (seed, name)
    # What is saved is what is shown.
    handle = member_names.handle_base(seed) if seed else "member-3f9a21bc"
    shown = member_names.shown_member(
        ID, handle, name, first="asha", last=last, email=user.email
    )
    assert shown.chip.model_dump() == {"handle": handle, "display_name": name}


@pytest.mark.parametrize(
    ("last", "handle"),
    [
        ("Example Sample", "asha-example-sample"),
        ("Example-Sample", "asha-example-sample"),
        ("Example Sample Long", "asha-example-sample-"),
        ("Example Sample Long", "asha-example-sample-long"),
    ],
)
def test_an_own_name_of_several_words_or_of_any_length(last: str, handle: str):
    start = f"asha.{last}".replace(" ", ".").lower()
    member = member_names.shown_member(
        ID, handle, "Asha", first="Asha", last=last, email=f"{start}@example.test"
    )
    assert (member.handle, member.name) == (handle, "Asha")


# --- New profiles --------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_new_member_with_no_name_gets_a_neutral_address(events_db):
    asha = _nameless()
    await persist(events_db, asha)
    async with client_as(asha) as client:
        mine = (await client.get(f"{BASE}/me/profile")).json()
    assert re.fullmatch(r"member-[0-9a-f]{8}", mine["handle"])
    assert mine["handle"].removeprefix("member-") not in str(asha.id)
    assert mine["display_name"] == "Member"
    assert await _saved(events_db, asha) == (mine["handle"], "Member")


@pytest.mark.asyncio
async def test_a_new_member_with_a_name_keeps_a_readable_address(events_db):
    asha = _person("Asha", "Example", "a.example@example.test")
    await persist(events_db, asha)
    async with client_as(asha) as client:
        mine = (await client.get(f"{BASE}/me/profile")).json()
    assert (mine["handle"], mine["display_name"]) == ("asha", "Asha Example")


# --- Older profiles ------------------------------------------------------------------


@pytest.mark.asyncio
async def test_an_older_profile_is_neutral_everywhere_and_its_address_still_works(
    events_db,
):
    await seed(events_db)
    asha = _nameless()
    old = {"handle": "asha-example", "display_name": "asha.example"}
    await _older_member(events_db, asha, **old)
    await profiles(events_db, ALEX)
    neutral = member_names.neutral_handle(asha.id)
    shown = {"handle": neutral, "display_name": "Member"}
    pages: list[Any] = []

    async with client_as(asha) as client:
        await client.put(f"{BASE}/listings/tech-meetup/rsvp")
        await client.put(f"{GROUP}/membership")
        pages.append((await client.get(f"{BASE}/me/profile")).json())
    async with client_as(None) as client:
        for handle in ("asha-example", neutral):
            person = await client.get(f"{BASE}/people/{handle}")
            assert person.status_code == 200, person.text
            pages.append(person.json())
        listing = (await client.get(f"{BASE}/listings/tech-meetup")).json()
        assert listing["going_preview"] == [shown]
        group = (await client.get(GROUP)).json()
        assert [row["handle"] for row in group["members"]] == [neutral]
        pages += [listing, group]
    async with client_as(ALEX) as client:
        await client.put(f"{GROUP}/membership")
        suggested = (await client.get(f"{BASE}/me/network")).json()
        assert [row["handle"] for row in suggested["suggestions"]] == [neutral]
        # Either address reaches the same person.
        for handle in ("asha-example", neutral):
            sent = await client.post(f"{BASE}/connections", json={"handle": handle})
            assert sent.status_code == 200, sent.text
        network = (await client.get(f"{BASE}/me/network")).json()
        assert [row["person"] for row in network["connections"]] == [shown]
        opened = await client.post(f"{BASE}/threads", json={"handle": neutral})
        thread = f"{BASE}/threads/{opened.json()['id']}"
        pages += [suggested, network, (await client.get(thread)).json()]
    async with client_as(asha) as client:
        message = await client.post(f"{thread}/messages", json={"body": "Hello"})
        assert message.json()["author"] == shown
    async with client_as(ALEX) as client:
        threads = (await client.get(f"{BASE}/threads")).json()
        assert "Member" in [row["title"] for row in threads]
        pages += [threads, (await client.get(thread)).json()]

    assert "asha" not in str(pages).lower()
    assert await _saved(events_db, asha) == ("asha-example", "asha.example")
    async with events_db() as db:
        assert await member_names.names(db, {asha.id}) == {asha.id: None}


@pytest.mark.asyncio
@pytest.mark.parametrize("handle", ["asha--example", "asha-example-"])
async def test_an_older_address_with_more_hyphens_is_neutral_too(events_db, handle):
    asha = _nameless()
    await _older_member(events_db, asha, handle=handle, display_name="Spice Runner")
    async with client_as(None) as client:
        person = await client.get(f"{BASE}/people/{handle}")
    assert person.status_code == 200, person.text
    assert person.json()["handle"] == member_names.neutral_handle(asha.id)
    assert await _saved(events_db, asha) == (handle, "Spice Runner")


@pytest.mark.asyncio
async def test_a_name_added_to_the_account_is_not_published(events_db):
    asha = _nameless()
    await _older_member(
        events_db, asha, handle="asha-example", display_name="asha.example"
    )
    async with events_db() as db:
        await db.execute(
            update(User)
            .where(User.id == asha.id)
            .values(first_name="Asha", last_name="Example")
        )
        await db.commit()
    async with client_as(None) as client:
        person = (await client.get(f"{BASE}/people/asha-example")).json()
    assert person["display_name"] == "Member"
    assert person["handle"] == member_names.neutral_handle(asha.id)


@pytest.mark.asyncio
async def test_group_members_are_ordered_by_the_name_shown(events_db):
    await seed(events_db)
    older = _nameless()
    await _older_member(
        events_db, older, handle="asha-example", display_name="asha.example"
    )
    ben = _person("Ben", "Example", "b.example@example.test")
    await persist(events_db, ben)
    for user in (older, ben):
        async with client_as(user) as client:
            await client.put(f"{GROUP}/membership")
    async with client_as(None) as client:
        members = (await client.get(GROUP)).json()["members"]
    assert [row["display_name"] for row in members] == ["Ben Example", "Member"]


# --- Editing -------------------------------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize(("start", "said", "not_said"), AWKWARD)
async def test_an_awkward_address_is_not_shown_and_cannot_be_chosen(
    events_db, start: str, said: list[str], not_said: list[str]
):
    member = _person("Spice", "Runner", f"{start}@example.test")
    await _older_member(events_db, member, handle="runner", display_name="Spice")
    neutral = member_names.neutral_handle(member.id)
    async with client_as(member) as client:
        for handle, answer in (
            *((h, 422) for h in said),
            *((h, 200) for h in not_said),
        ):
            changed = await client.patch(f"{BASE}/me/profile", json={"handle": handle})
            assert changed.status_code == answer, (handle, changed.text)
            # Saved before the rule: the page still opens, under the neutral address.
            # The limit on the number of changes has its own test.
            async with events_db() as db:
                await db.execute(
                    update(MemberProfile)
                    .where(MemberProfile.user_id == member.id)
                    .values(handle=handle, handle_changes=[])
                )
                await db.commit()
            page = await client.get(f"{BASE}/people/{handle}")
            assert page.status_code == 200, (handle, page.text)
            assert page.json()["handle"] == (neutral if answer == 422 else handle)


async def test_only_three_address_changes_in_any_thirty_days(events_db, monkeypatch):
    monkeypatch.setattr(limiter, "enabled", False)
    first = naive_utc(2027, 1, 1, 15, 29, 20)
    now = first
    monkeypatch.setattr(people, "utc_now", lambda: now)
    url = f"{BASE}/me/profile"
    owner = make_user("Host")
    await persist(events_db, owner)
    async with client_as(owner) as client:
        initial = await client.get(url)
        assert initial.status_code == 200
        for day, handle in enumerate(("coast", "trail", "ridge")):
            now = first + timedelta(days=day)
            changed = await client.patch(url, json={"handle": handle})
            assert changed.status_code == 200, changed.text
            saved = await client.patch(url, json={**changed.json(), "bio": handle})
            assert saved.status_code == 200, saved.text
            assert saved.json()["bio"] == handle

        now = first + timedelta(days=30) - timedelta(seconds=1)
        refused = await client.patch(url, json={"handle": "bay", "bio": "Blocked"})
        assert refused.status_code == 429, refused.text
        # Rounded up, so the time that is named is never too early.
        assert "31 January 2027 at 11:30 AM Grenada" in refused.json()["detail"]
        assert refused.headers["Retry-After"] == "1"
        assert (await client.get(url)).json() == saved.json()

        now = first + timedelta(days=30)
        assert (await client.patch(url, json={"handle": "bay"})).status_code == 200
        again = await client.patch(url, json={"handle": "harbour"})
        assert again.status_code == 429
        assert "1 February 2027" in again.json()["detail"]

    async with client_as(make_user("Visitor")) as client:
        await client.get(url)
        assert (await client.patch(url, json={"handle": "harbour"})).status_code == 200


@pytest.mark.asyncio
async def test_first_claim_and_failed_changes_leave_three_changes(events_db):
    owner = make_user("Host")
    await persist(events_db, owner)
    url = f"{BASE}/me/profile"
    async with client_as(owner) as client:
        first = await client.patch(url, json={"handle": "coast"})
        assert first.status_code == 200, first.text
        assert first.json()["handle"] == "coast"
        invalid = await client.patch(url, json={"handle": "member-reserved"})
        assert invalid.status_code == 422
        for handle in ("trail", "ridge", "bay"):
            changed = await client.patch(url, json={"handle": handle})
            assert changed.status_code == 200, changed.text
        assert (await client.patch(url, json={"handle": "harbour"})).status_code == 429

    # The first PATCH should not have claimed a generated address along the way.
    async with client_as(make_user("Visitor")) as client:
        assert (await client.patch(url, json={"handle": "host"})).status_code == 200


@pytest.mark.asyncio
async def test_two_requests_cannot_both_take_the_last_change(events_db):
    owner = make_user("Host")
    await persist(events_db, owner)
    url = f"{BASE}/me/profile"
    async with client_as(owner) as client:
        # Racing first claims give one free address and one change.
        first = await asyncio.gather(
            client.patch(url, json={"handle": "trail"}),
            client.patch(url, json={"handle": "ridge"}),
        )
        assert [result.status_code for result in first] == [200, 200]
        assert (await client.patch(url, json={"handle": "hill"})).status_code == 200
        results = await asyncio.gather(
            client.patch(url, json={"handle": "coast"}),
            client.patch(url, json={"handle": "bay"}),
        )
        assert sorted(result.status_code for result in results) == [200, 429]
        winner = next(result for result in results if result.status_code == 200)
        assert (await client.get(url)).json() == winner.json()


@pytest.mark.asyncio
async def test_saving_a_form_keeps_the_stored_name_and_address(events_db):
    asha = _nameless()
    await _older_member(
        events_db, asha, handle="asha-example", display_name="asha.example"
    )
    async with client_as(asha) as client:
        mine = (await client.get(f"{BASE}/me/profile")).json()
        back = await client.patch(f"{BASE}/me/profile", json={**mine, "bio": "Runs."})
        assert back.status_code == 200, back.text
        assert back.json() == {**mine, "bio": "Runs."}
        assert await _saved(events_db, asha) == ("asha-example", "asha.example")

        chosen = {"handle": "spice-runner", "display_name": "Asha E."}
        changed = await client.patch(f"{BASE}/me/profile", json=chosen)
        assert {key: changed.json()[key] for key in chosen} == chosen


@pytest.mark.asyncio
async def test_a_chosen_name_is_shown_or_refused_never_swapped(events_db):
    asha = _person("Asha", "Example", "a.example@example.test")
    await profiles(events_db, asha)
    url = f"{BASE}/me/profile"
    async with client_as(asha) as client:
        for name in ("Asha", "Member", "Spice Runner"):
            changed = await client.patch(url, json={"display_name": f" {name} "})
            assert changed.status_code == 200, changed.text
            assert changed.json()["display_name"] == name
            seen = (await client.get(f"{BASE}/people/asha")).json()
            assert seen["display_name"] == name
        for refused in (
            {"display_name": "spice runner"},
            {"display_name": "A.Example"},
            {"display_name": "asha@example.test"},
            {"handle": "a-example"},
            {"handle": "a--example"},
            {"handle": "a-example-"},
            {"handle": "member-3f9a21bc"},
            {"handle": member_names.neutral_handle(asha.id)},
        ):
            answer = await client.patch(url, json={**refused, "bio": "Not saved."})
            assert answer.status_code == 422, answer.text
        mine = (await client.get(url)).json()
    assert (mine["handle"], mine["display_name"]) == ("asha", "Spice Runner")
    assert mine["bio"] != "Not saved."


@pytest.mark.asyncio
async def test_a_member_can_choose_their_own_first_and_last_name(events_db):
    asha = _person("Asha", "Example", "asha.example@example.test")
    await profiles(events_db, asha)
    async with client_as(asha) as client:
        changed = await client.patch(
            f"{BASE}/me/profile", json={"handle": "asha-example"}
        )
        assert changed.status_code == 200, changed.text
        assert changed.json()["handle"] == "asha-example"
        seen = (await client.get(f"{BASE}/people/asha-example")).json()
        assert (seen["handle"], seen["display_name"]) == (
            "asha-example",
            "Asha Example",
        )
    assert await _saved(events_db, asha) == ("asha-example", "Asha Example")


@pytest.mark.asyncio
async def test_a_space_after_the_name_is_not_a_change(events_db):
    asha = _nameless()
    await _older_member(
        events_db, asha, handle="asha-example", display_name="asha.example"
    )
    async with client_as(asha) as client:
        kept = await client.patch(
            f"{BASE}/me/profile", json={"display_name": "Member ", "bio": "Runs."}
        )
    assert kept.status_code == 200, kept.text
    assert kept.json()["bio"] == "Runs."
    assert await _saved(events_db, asha) == ("asha-example", "asha.example")


@pytest.mark.asyncio
async def test_a_new_name_needs_a_new_address_when_the_saved_one_is_not_shown(
    events_db,
):
    asha = _person("Asha", "Example", "new.address@example.test")
    await _older_member(events_db, asha, handle="old-name", display_name="old.name")
    neutral = member_names.neutral_handle(asha.id)
    url = f"{BASE}/me/profile"
    async with client_as(asha) as client:
        # Alone, or with the address the form was given, it changes nothing.
        for body in (
            {"display_name": "Asha E."},
            {"display_name": "Asha E.", "handle": neutral},
        ):
            refused = await client.patch(url, json=body)
            assert refused.status_code == 422
            assert "handle" in refused.json()["detail"]
            assert "reserved" in refused.json()["detail"]
            assert await _saved(events_db, asha) == ("old-name", "old.name")
        for handle in ("old-name", neutral):
            person = await client.get(f"{BASE}/people/{handle}")
            assert person.status_code == 200, person.text
            assert person.json()["handle"] == neutral

        chosen = {"display_name": "Asha E.", "handle": "asha"}
        changed = await client.patch(url, json=chosen)
        assert changed.status_code == 200, changed.text
        assert {key: changed.json()[key] for key in chosen} == chosen
        for handle in ("old-name", neutral):
            assert (await client.get(f"{BASE}/people/{handle}")).status_code == 404
        # From here the name can change by itself.
        renamed = await client.patch(url, json={"display_name": "Spice Runner"})
        assert renamed.json()["handle"] == "asha"


@pytest.mark.asyncio
async def test_reservations_use_a_keyed_code_specific_to_member_addresses(
    events_db, monkeypatch
):
    pepper = "t" * 32
    monkeypatch.setattr(settings, "EMAIL_HASH_PEPPER", pepper)
    async with events_db() as db:
        assert await member_names.reserve_handle(db, "trail")
        assert not await member_names.reserve_handle(db, "trail")
        digest = await db.scalar(select(ReservedMemberHandle.digest))
        assert digest == hmac.digest(
            pepper.encode(), b"events-member-handle:trail", "sha256"
        )


@pytest.mark.asyncio
async def test_released_addresses_cannot_be_chosen_or_generated(events_db):
    owner = make_user("Host")
    await _older_member(events_db, owner, handle="runner", display_name="Runner")
    url = f"{BASE}/me/profile"
    async with client_as(owner) as client:
        for handle in ("coast", "trail"):
            changed = await client.patch(url, json={"handle": handle})
            assert changed.status_code == 200, changed.text

    async with client_as(make_user("Runner")) as client:
        mine = (await client.get(url)).json()
        assert re.fullmatch(r"runner-[0-9a-f]{4}", mine["handle"])
        for old in ("runner", "coast"):
            refused = await client.patch(url, json={"handle": old})
            assert refused.status_code == 409, refused.text
            assert "taken or no longer available" in refused.json()["detail"]
            assert (await client.get(f"{BASE}/people/{old}")).status_code == 404
        assert (await client.get(url)).json() == mine


@pytest.mark.asyncio
async def test_random_addresses_skip_released_handles(events_db, monkeypatch):
    owner = make_user("Host")
    old = "member-12345678"
    await _older_member(events_db, owner, handle=old, display_name="Host")
    async with client_as(owner) as client:
        changed = await client.patch(f"{BASE}/me/profile", json={"handle": "trail"})
        assert changed.status_code == 200
    candidates = iter([old, "member-abcdef01"])
    monkeypatch.setattr(member_names, "random_handle", lambda: next(candidates))
    async with client_as(_nameless()) as client:
        mine = (await client.get(f"{BASE}/me/profile")).json()
        assert mine["handle"] == "member-abcdef01"


@pytest.mark.asyncio
async def test_a_new_address_alone_keeps_the_name_as_it_is_shown(events_db):
    asha = _nameless()
    await _older_member(
        events_db, asha, handle="asha-example", display_name="asha.example"
    )
    async with client_as(asha) as client:
        changed = await client.patch(
            f"{BASE}/me/profile", json={"handle": "spice-runner"}
        )
    assert changed.status_code == 200, changed.text
    assert (changed.json()["handle"], changed.json()["display_name"]) == (
        "spice-runner",
        "Member",
    )


@pytest.mark.asyncio
async def test_a_neutral_address_opens_only_the_profile_that_shows_it(events_db):
    await profiles(events_db, ALEX)
    async with client_as(None) as client:
        unused = member_names.neutral_handle(ALEX.id)
        assert (await client.get(f"{BASE}/people/{unused}")).status_code == 404
        nobody = member_names.neutral_handle(uuid.uuid4())
        assert (await client.get(f"{BASE}/people/{nobody}")).status_code == 404


@pytest.mark.asyncio
async def test_a_neutral_address_belongs_to_one_member(events_db):
    asha = _nameless()
    await _older_member(
        events_db, asha, handle="asha-example", display_name="asha.example"
    )
    await profiles(events_db, ALEX)
    async with client_as(ALEX) as client:
        taken = await client.patch(
            f"{BASE}/me/profile",
            json={"handle": member_names.neutral_handle(asha.id)},
        )
    assert taken.status_code == 422
    async with events_db() as db:
        saved = await db.scalar(
            select(MemberProfile.handle).where(MemberProfile.user_id == ALEX.id)
        )
    assert saved == "alex"


@pytest.fixture
def limits(monkeypatch):
    monkeypatch.setattr(limiter, "enabled", True)
    limiter.reset()
    yield
    limiter.reset()


@pytest.fixture
def clock(monkeypatch):
    """A clock for the limiter alone, whose counts are kept in memory for the test."""
    clock = SimpleNamespace(now=1_800_000_000.0)
    monkeypatch.setattr(memory, "time", SimpleNamespace(time=lambda: clock.now))
    counts = MovingWindowRateLimiter(MemoryStorage())
    monkeypatch.setattr(limiter, "_limiter", counts)
    monkeypatch.setattr(limiter, "_fallback_limiter", counts)
    return clock


@pytest.mark.asyncio
@pytest.mark.usefixtures("limits")
@pytest.mark.parametrize(
    ("method", "path", "body", "a_minute", "an_hour"),
    [
        ("GET", "people/dana", None, 60, 600),
        ("PATCH", "me/profile", {"headline": "Runner"}, 10, 60),
    ],
)
async def test_the_hour_is_counted_over_many_minutes(
    events_db, clock, method: str, path: str, body: Any, a_minute: int, an_hour: int
):
    await profiles(events_db, ALEX, DANA)
    async with client_as(ALEX) as client:

        async def status() -> int:
            answer = await client.request(method, f"{BASE}/{path}", json=body)
            return answer.status_code

        for minute in range(an_hour // a_minute):
            answers = {await status() for _ in range(a_minute)}
            assert answers == {200}, minute
            # Refused for this minute, and not counted for the hour.
            assert await status() == 429
            clock.now += 61
        # A new minute, but the hour is used up.
        assert await status() == 429
        clock.now += 60 * 60
        assert await status() == 200


@pytest.mark.asyncio
@pytest.mark.usefixtures("limits")
async def test_member_pages_have_one_limit_whatever_the_address(events_db):
    await profiles(events_db, ALEX, DANA)
    for visitor in (ALEX, None):
        async with client_as(visitor) as client:
            for n in range(60):
                page = await client.get(f"{BASE}/people/nobody-{n}")
                assert page.status_code == 404, (n, page.text)
            assert (await client.get(f"{BASE}/people/alex")).status_code == 429
    # Members behind one network address do not use up each other's count.
    async with client_as(DANA) as client:
        assert (await client.get(f"{BASE}/people/alex")).status_code == 200


@pytest.mark.asyncio
@pytest.mark.usefixtures("limits")
async def test_blocking_and_unblocking_share_one_limit(events_db):
    await profiles(events_db, ALEX, DANA)
    async with client_as(ALEX) as client:
        for n in range(30):
            block = await client.put(f"{BASE}/blocks/nobody-{n}")
            assert block.status_code == 404, (n, block.text)
        assert (await client.delete(f"{BASE}/blocks/dana")).status_code == 429
    async with client_as(DANA) as client:
        assert (await client.put(f"{BASE}/blocks/alex")).status_code == 204


@pytest.mark.asyncio
@pytest.mark.usefixtures("limits")
async def test_changing_a_profile_has_a_limit_for_each_member(events_db):
    await profiles(events_db, ALEX, DANA)
    async with client_as(ALEX) as client:
        for n in range(10):
            saved = await client.patch(
                f"{BASE}/me/profile", json={"headline": f"Runner {n}"}
            )
            assert saved.status_code == 200, (n, saved.text)
        refused = await client.patch(f"{BASE}/me/profile", json={"handle": "dana"})
        assert refused.status_code == 429
    async with client_as(DANA) as client:
        taken = await client.patch(f"{BASE}/me/profile", json={"handle": "alex"})
        assert taken.status_code == 409


def test_the_contract_names_the_limit_of_every_limited_route():
    limited = [
        route
        for route in router.router.routes
        if isinstance(route, APIRoute)
        and f"{route.endpoint.__module__}.{route.endpoint.__name__}"
        in limiter._route_limits
    ]
    assert router.get_person in [route.endpoint for route in limited]
    assert [route.name for route in limited if 429 not in route.responses] == []


@pytest.mark.parametrize(
    ("route", "scope", "amounts"),
    [
        (router.get_person, "events-member-page", (60, 600)),
        (router.update_my_profile, "events-profile", (10, 60)),
        (router.block_member, "events-block", (30, 300)),
        (router.unblock_member, "events-block", (30, 300)),
    ],
)
def test_each_limit_also_counts_by_the_hour(route, scope, amounts):
    found = limiter._route_limits[f"{route.__module__}.{route.__name__}"]
    a_minute, an_hour = amounts
    # The minute is counted first, so a refused request does not use up the hour.
    assert [str(limit.limit) for limit in found] == [
        f"{a_minute} per 1 minute",
        f"{an_hour} per 1 hour",
    ]
    assert {(limit.scope, limit.key_func) for limit in found} == {
        (scope, account_address)
    }


@pytest.mark.asyncio
@pytest.mark.usefixtures("limits")
async def test_guests_are_counted_by_their_own_address(events_db, monkeypatch):
    await profiles(events_db, DANA)
    secret = "s" * 32
    monkeypatch.setattr(settings, "TRUSTED_WEB_SECRET", secret)
    first, second = (
        {"X-Visitor-IP": address, "X-Visitor-Secret": secret}
        for address in ("192.0.2.1", "192.0.2.2")
    )
    page = f"{BASE}/people/dana"
    async with client_as(None) as client:
        for _ in range(60):
            assert (await client.get(page, headers=first)).status_code == 200
        assert (await client.get(page, headers=first)).status_code == 429
        assert (await client.get(page, headers=second)).status_code == 200
