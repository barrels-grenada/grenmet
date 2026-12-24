"""One phone number: the HR profile reads and writes the Account number (auth user.contact_phone)."""

import json
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.utils import create_access_token
from src.config import settings
from tests.factories import make_user

URL = f"{settings.API_V1_STR}/hr/profile/me"


def _headers(user) -> dict[str, str]:
    token = create_access_token(user.id, timedelta(minutes=5))
    return {"Authorization": f"Bearer {token}"}


async def _legacy_profile_phone(db: AsyncSession, user_id) -> str | None:
    await db.flush()
    return await db.scalar(
        text("SELECT phone FROM hr.user_profile WHERE user_id = :id"), {"id": user_id}
    )


async def test_the_hr_read_returns_the_account_phone(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    user.contact_phone = "+14735550199"
    await db_async.commit()

    response = await async_client.get(URL, headers=_headers(user))

    assert response.status_code == 200, response.text
    assert response.json()["identity"]["phone"] == "+14735550199"


async def _save_old_text(
    async_client: httpx.AsyncClient, db: AsyncSession, user, value: str
) -> None:
    await async_client.get(URL, headers=_headers(user))  # creates the HR profile row
    await db.execute(
        text("UPDATE hr.user_profile SET phone = :phone WHERE user_id = :id"),
        {"phone": value, "id": user.id},
    )
    await db.commit()


@pytest.mark.parametrize(
    ("account", "old_text", "shown"),
    [
        ("+14735550199", "call the office", "+14735550199"),
        (None, "call the office", "call the office"),
        ("", "call the office", "call the office"),
    ],
    ids=["both", "old-text-only", "empty-account-number"],
)
async def test_the_hr_read_prefers_the_account_number_to_the_old_text(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    account: str | None,
    old_text: str,
    shown: str,
) -> None:
    user = await make_user(db_async)
    user.contact_phone = account
    await db_async.commit()
    await _save_old_text(async_client, db_async, user, old_text)

    response = await async_client.get(URL, headers=_headers(user))

    assert response.json()["identity"]["phone"] == shown


async def test_a_number_changed_in_the_account_is_the_one_hr_shows(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    await _save_old_text(async_client, db_async, user, "old desk 12")

    saved = await async_client.patch(
        f"{settings.API_V1_STR}/auth/users/me/profile",
        headers=_headers(user),
        json={"phone": "+14735550123"},
    )
    response = await async_client.get(URL, headers=_headers(user))

    assert saved.status_code == 200, saved.text
    assert response.json()["identity"]["phone"] == "+14735550123"
    assert await _legacy_profile_phone(db_async, user.id) == "old desk 12"


async def test_the_hr_read_shows_the_account_number_when_nothing_else_is_saved(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    user.contact_phone = "+14735550199"
    await db_async.commit()

    response = await async_client.get(URL, headers=_headers(user))

    assert response.json()["identity"]["phone"] == "+14735550199"


async def test_an_international_hr_phone_becomes_the_account_number_and_is_shown(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    user.contact_phone = "+14735550199"
    await db_async.commit()

    response = await async_client.patch(
        URL, headers=_headers(user), json={"profile": {"phone": "+44 20 7946 0958"}}
    )

    assert response.status_code == 200, response.text
    assert response.json()["identity"]["phone"] == "+442079460958"
    await db_async.refresh(user)
    assert user.contact_phone == "+442079460958"
    assert await _legacy_profile_phone(db_async, user.id) is None


async def test_free_text_is_kept_and_the_account_number_is_still_shown(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    user.contact_phone = "+14735550199"
    await db_async.commit()

    response = await async_client.patch(
        URL, headers=_headers(user), json={"profile": {"phone": "ext 12"}}
    )

    assert response.status_code == 200, response.text
    assert response.json()["identity"]["phone"] == "+14735550199"
    await db_async.refresh(user)
    assert user.contact_phone == "+14735550199"
    assert await _legacy_profile_phone(db_async, user.id) == "ext 12"


async def test_a_later_local_number_replaces_the_account_number_and_free_text(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    user.contact_phone = "+14735550199"
    await db_async.commit()
    await async_client.patch(
        URL, headers=_headers(user), json={"profile": {"phone": "ext 12"}}
    )

    response = await async_client.patch(
        URL, headers=_headers(user), json={"profile": {"phone": "440 1234"}}
    )

    assert response.status_code == 200, response.text
    assert response.json()["identity"]["phone"] == "+14734401234"
    await db_async.refresh(user)
    assert user.contact_phone == "+14734401234"
    assert await _legacy_profile_phone(db_async, user.id) is None


async def test_the_hr_write_updates_the_account_phone_and_not_the_legacy_column(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)

    response = await async_client.patch(
        URL,
        headers=_headers(user),
        json={"profile": {"phone": "+1 473 555 0199"}},
    )

    assert response.status_code == 200, response.text
    assert response.json()["identity"]["phone"] == "+14735550199"
    await db_async.refresh(user)
    assert user.contact_phone == "+14735550199"
    assert await _legacy_profile_phone(db_async, user.id) is None


async def test_a_blank_hr_phone_removes_the_account_phone(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    user.contact_phone = "+14735550199"
    await db_async.commit()

    response = await async_client.patch(
        URL, headers=_headers(user), json={"profile": {"phone": ""}}
    )

    assert response.status_code == 200, response.text
    assert response.json()["identity"]["phone"] is None
    await db_async.refresh(user)
    assert user.contact_phone is None


async def test_a_short_hr_phone_is_kept_as_typed_and_the_account_number_is_untouched(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    user.contact_phone = "+14735550199"
    await db_async.commit()

    response = await async_client.patch(
        URL, headers=_headers(user), json={"profile": {"phone": "440 12"}}
    )

    assert response.status_code == 200, response.text
    await db_async.refresh(user)
    assert user.contact_phone == "+14735550199"
    assert await _legacy_profile_phone(db_async, user.id) == "440 12"


async def test_an_hr_write_changes_only_the_callers_own_phone(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    mover = await make_user(db_async)
    bystander = await make_user(db_async)
    bystander.contact_phone = "+14735550000"
    await db_async.commit()

    response = await async_client.patch(
        URL, headers=_headers(mover), json={"profile": {"phone": "+14735551111"}}
    )

    assert response.status_code == 200, response.text
    await db_async.refresh(bystander)
    assert bystander.contact_phone == "+14735550000"


@pytest.mark.parametrize(
    "typed",
    [
        "440 1234",
        "4401234",
        "473 440 1234",
        "(473) 440-1234",
        "473.440.1234",
        "1 473 440 1234",
        "14734401234",
        "+1 473 440 1234",
    ],
)
async def test_grenada_local_forms_are_saved_as_e164(
    async_client: httpx.AsyncClient, db_async: AsyncSession, typed: str
) -> None:
    user = await make_user(db_async)

    response = await async_client.patch(
        URL, headers=_headers(user), json={"profile": {"phone": typed}}
    )

    assert response.status_code == 200, response.text
    assert response.json()["identity"]["phone"] == "+14734401234"
    await db_async.refresh(user)
    assert user.contact_phone == "+14734401234"
    assert await _legacy_profile_phone(db_async, user.id) is None


@pytest.mark.parametrize(
    "typed", ["call me", "12345", "2125551234", "+0 473 440 1234", "ext 12"]
)
async def test_an_unrecognised_hr_phone_is_accepted_and_kept_as_typed(
    async_client: httpx.AsyncClient, db_async: AsyncSession, typed: str
) -> None:
    user = await make_user(db_async)
    user.contact_phone = "+14735550199"
    await db_async.commit()

    response = await async_client.patch(
        URL, headers=_headers(user), json={"profile": {"phone": typed}}
    )

    assert response.status_code == 200, response.text
    await db_async.refresh(user)
    assert user.contact_phone == "+14735550199"
    assert await _legacy_profile_phone(db_async, user.id) == typed


async def test_an_hr_phone_over_thirty_characters_is_still_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)

    response = await async_client.patch(
        URL, headers=_headers(user), json={"profile": {"phone": "9" * 31}}
    )

    assert response.status_code == 422, response.text


async def test_hr_middle_name_is_cleaned_like_the_account_name(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)

    response = await async_client.patch(
        URL,
        headers=_headers(user),
        json={"profile": {"middle_name": "  Ann   Marie  "}},
    )

    assert response.status_code == 200, response.text
    assert response.json()["profile"]["middle_name"] == "Ann Marie"
    blank = await async_client.patch(
        URL, headers=_headers(user), json={"profile": {"middle_name": "   "}}
    )
    assert blank.status_code == 200, blank.text
    assert blank.json()["profile"]["middle_name"] is None


async def test_hr_middle_name_with_a_nul_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)

    response = await async_client.patch(
        URL, headers=_headers(user), json={"profile": {"middle_name": "A\x00B"}}
    )

    assert response.status_code == 422, response.text


async def test_a_phone_change_on_the_hr_path_is_in_the_employee_history(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)

    response = await async_client.patch(
        URL, headers=_headers(user), json={"profile": {"phone": "440 1234"}}
    )
    assert response.status_code == 200, response.text
    await db_async.commit()

    rows = (
        (
            await db_async.execute(
                text(
                    "SELECT changes::text FROM audit_entry "
                    "WHERE record_type = 'account_contact' AND entity_id = :id"
                ),
                {"id": str(user.id)},
            )
        )
        .scalars()
        .all()
    )
    changes = [json.loads(row) for row in rows]
    phone = [
        item for entry in changes for item in entry if item["field"] == "contact_phone"
    ]
    assert phone, "the Account number change is recorded in the employee history"
    assert phone[-1]["new"] == "+14734401234"
    assert phone[-1]["sensitive"] is True
