"""The preferred name and the onboarding skip state on the profile (#3427).

Own data only, cleaned and length-checked, kept across sessions, and cleared when
the account is deleted.
"""

from datetime import timedelta

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import service
from src.auth.models import User
from src.auth.utils import create_access_token
from src.utils.datetime import utc_now
from tests.factories import make_user

URL = "/api/v1/auth/users/me/profile"


def _headers(user: User) -> dict[str, str]:
    token = create_access_token(user.id, timedelta(minutes=5))
    return {"Authorization": f"Bearer {token}"}


async def test_a_preferred_name_is_saved_cleaned_and_removable(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    headers = _headers(user)
    first = (await async_client.get(URL, headers=headers)).json()
    assert first["preferred_name"] is None
    assert first["onboarding_skipped"] is False

    saved = await async_client.patch(
        URL, headers=headers, json={"preferred_name": "  Zoë   Ñandi "}
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["preferred_name"] == "Zoë Ñandi"

    kept = await async_client.patch(URL, headers=headers, json={"first_name": "Ada"})
    assert kept.json()["preferred_name"] == "Zoë Ñandi"

    blank = await async_client.patch(URL, headers=headers, json={"preferred_name": " "})
    assert blank.json()["preferred_name"] is None


async def test_a_preferred_name_has_a_length_limit_and_refuses_nul(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    headers = _headers(await make_user(db_async))
    exact = await async_client.patch(
        URL, headers=headers, json={"preferred_name": "é" * 100}
    )
    assert exact.status_code == 200, exact.text
    too_long = await async_client.patch(
        URL, headers=headers, json={"preferred_name": "é" * 101}
    )
    assert too_long.status_code == 422
    nul = await async_client.patch(
        URL, headers=headers, json={"preferred_name": "A\x00"}
    )
    assert nul.status_code == 422


async def test_skipping_set_up_holds_for_a_fresh_session_and_can_be_undone(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    skipped = await async_client.patch(
        URL, headers=_headers(user), json={"onboarding_skipped": True}
    )
    assert skipped.status_code == 200, skipped.text
    assert skipped.json()["onboarding_skipped"] is True

    # A different device is a new token for the same account.
    again = await async_client.get(URL, headers=_headers(user))
    assert again.json()["onboarding_skipped"] is True

    undone = await async_client.patch(
        URL, headers=_headers(user), json={"onboarding_skipped": False}
    )
    assert undone.json()["onboarding_skipped"] is False


async def test_both_fields_belong_to_the_signed_in_person_only(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    mine = await make_user(db_async)
    other = await make_user(db_async)
    await async_client.patch(
        URL,
        headers=_headers(mine),
        json={"preferred_name": "Mine", "onboarding_skipped": True},
    )
    seen = (await async_client.get(URL, headers=_headers(other))).json()
    assert seen["preferred_name"] is None
    assert seen["onboarding_skipped"] is False
    refused = await async_client.patch(
        URL, headers=_headers(other), json={"user_id": str(mine.id)}
    )
    assert refused.status_code == 422


async def test_deleting_the_account_clears_both(db_async: AsyncSession) -> None:
    user = await make_user(db_async)
    user_id = user.id
    user.preferred_name = "Zoë"
    user.onboarding_skipped_at = utc_now()
    db_async.add(user)
    await db_async.commit()

    await service.delete_user(session=db_async, user=user)

    db_async.expire_all()
    gone = await db_async.get(User, user_id)
    assert gone is not None
    assert (gone.preferred_name, gone.onboarding_skipped_at) == (None, None)
