"""The name and page address other people see for a member (``member_names.py``)."""

import uuid
from typing import Any

import pytest
from sqlalchemy import select, update

from src.auth.models import User
from src.events import member_names
from src.events.models import MemberProfile
from src.events.schemas import ConnectionCreate
from tests.events.support import (
    ALEX,
    BASE,
    SessionFactory,
    client_as,
    make_user,
    persist,
    profiles,
    seed,
)

GROUP = f"{BASE}/groups/anse-runners"
ID = uuid.UUID("0123456789ab4def8123456789abcdef")
NEUTRAL = "member-0123456789ab"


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
        # A name copied from the account is shown when the account has one to show.
        ("asha", "Asha Example", "Asha", "Example", ("asha", "Asha Example")),
        ("asha-3f9a", "Asha Example", "Asha", "Example", ("asha-3f9a", "Asha Example")),
        # The start of the email address, with or without a last name added later.
        ("asha-e", "asha.e", "asha.e", "", (NEUTRAL, None)),
        ("asha-e-3f9a", "asha.e", "asha.e", "", (NEUTRAL, None)),
        ("asha-e", "asha.e", "asha.e", "Example", (NEUTRAL, "Example")),
        ("asha-e", "ASHA.E", "", "", (NEUTRAL, None)),
        # The account got a name after the profile was made.
        ("asha-e", "asha.e", "Asha", "Example", (NEUTRAL, "Asha Example")),
        (NEUTRAL, "Member", "Asha", "Example", (NEUTRAL, "Asha Example")),
        # The email address changed; the account still holds the start of the old one.
        ("old-name", "old.name", "old.name", "", (NEUTRAL, None)),
        # Chosen by the member, so shown as saved.
        (
            "spice-runner",
            "spice runner",
            "asha.e",
            "",
            ("spice-runner", "spice runner"),
        ),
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


def test_a_neutral_address_is_a_valid_page_address():
    handle = member_names.neutral_handle(ID)
    assert handle == NEUTRAL
    assert member_names.is_neutral_handle(handle)
    assert not member_names.is_neutral_handle("member-3f9a")
    assert ConnectionCreate(handle=handle).handle == handle


# --- New profiles --------------------------------------------------------------------


@pytest.mark.asyncio
async def test_a_new_member_with_no_name_gets_a_neutral_address(events_db):
    asha = _nameless()
    await persist(events_db, asha)
    async with client_as(asha) as client:
        mine = (await client.get(f"{BASE}/me/profile")).json()
    neutral = member_names.neutral_handle(asha.id)
    assert (mine["handle"], mine["display_name"]) == (neutral, "Member")
    assert await _saved(events_db, asha) == (neutral, "Member")


@pytest.mark.asyncio
async def test_a_new_member_with_a_name_keeps_a_readable_address(events_db):
    asha = _person("Asha", "Example", "a.example@example.test")
    await persist(events_db, asha)
    async with client_as(asha) as client:
        mine = (await client.get(f"{BASE}/me/profile")).json()
    assert (mine["handle"], mine["display_name"]) == ("asha", "Asha Example")


@pytest.mark.asyncio
async def test_a_first_name_cannot_take_someone_elses_neutral_address(events_db):
    asha = _nameless()
    await profiles(events_db, asha)
    taken = member_names.neutral_handle(asha.id)
    other = _person(taken.replace("-", " ").title(), "Example", "other@example.test")
    await profiles(events_db, other)
    assert (await _saved(events_db, other))[0] == "member"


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
async def test_a_name_added_to_the_account_is_shown(events_db):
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
    assert person["display_name"] == "Asha Example"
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
    assert taken.status_code == 409
    async with events_db() as db:
        saved = await db.scalar(
            select(MemberProfile.handle).where(MemberProfile.user_id == ALEX.id)
        )
    assert saved == "alex"
