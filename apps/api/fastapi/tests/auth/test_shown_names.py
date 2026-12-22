"""One rule for showing a person's name beside something they wrote."""

import uuid

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import placeholders, shown_names
from src.auth.service import name_is_placeholder
from tests.factories import make_user


@pytest.mark.parametrize(
    ("first", "last", "email", "shown"),
    [
        ("Asha", "Example", "asha@example.org", "Asha Example"),
        ("Asha", "", "a.example@example.org", "Asha"),
        ("  Asha ", " Example ", "asha@example.org", "Asha Example"),
        ("Élise", "Example", "elise@example.org", "Élise Example"),
        # What a sign-up with no name stores.
        ("aexample84", "", "aexample84@example.org", None),
        # The address changed afterwards, or a last name was added.
        ("aexample84", "", "new.address@example.org", None),
        ("aexample84", "Example", "aexample84@example.org", "Example"),
        # The start of the address, whatever its case, is not a given name.
        ("Aexample84", "", "aexample84@example.org", None),
        # An address typed as a name.
        ("Asha.Example@example.org", "", "other@example.org", None),
        ("Asha", "asha@example.org", "other@example.org", None),
        # A digits-only start has no capital letter either.
        ("473555", "", "473555@example.org", None),
        ("", "Example", "other@example.org", "Example"),
        ("", "", "other@example.org", None),
        (None, None, "other@example.org", None),
    ],
)
def test_shown_name(
    first: str | None, last: str | None, email: str, shown: str | None
) -> None:
    assert shown_names.shown_name(first, last, email) == shown


def test_a_deleted_account_is_former_staff() -> None:
    email = placeholders.placeholder_email("abc")
    assert shown_names.shown_name("Deleted", "user", email) == shown_names.FORMER_STAFF


@pytest.mark.parametrize(
    ("stored", "shown"),
    [
        ("Asha Example", "Asha Example"),
        ("Former staff member", "Former staff member"),
        ("aexample84", None),
        ("aexample84 Example", None),
        ("Asha@example.org", None),
        ("", None),
    ],
)
def test_stored_name(stored: str, shown: str | None) -> None:
    assert shown_names.stored_name(stored) == shown


async def test_names_of_leaves_out_unknown_ids(db_async: AsyncSession) -> None:
    named, unnamed = await make_user(db_async), await make_user(db_async)
    unnamed.first_name, unnamed.last_name = unnamed.email.split("@")[0], ""
    await db_async.commit()
    assert name_is_placeholder(unnamed)
    assert await shown_names.names_of(
        db_async, {named.id, unnamed.id, uuid.uuid4()}
    ) == {named.id: "Test User", unnamed.id: None}
    assert await shown_names.names_of(db_async, set()) == {}
    assert shown_names.name_of(named) == "Test User"
