"""The person's own postal address on their account profile (#3427).

Own data only, saved as a whole, audited like the other profile edits, cleared when
the account is deleted, and refused on a deleted account.
"""

from collections.abc import Mapping
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from src.audit.models import AuditEntry
from src.auth import service, superuser_invitation
from src.auth.models import Title, User
from src.auth.schemas import AccountProfileUpdate
from src.auth.utils import create_access_token
from src.exceptions import AppException
from tests.factories import make_user

URL = "/api/v1/auth/users/me/profile"
ADDRESS = {
    "line_1": "  12  Grand Anse Road ",
    "line_2": "",
    "town": "St. George's",
    "parish": "SAINT_GEORGE",
}


def _headers(user: User) -> dict[str, str]:
    token = create_access_token(user.id, timedelta(minutes=5))
    return {"Authorization": f"Bearer {token}"}


async def test_an_address_is_saved_cleaned_and_read_back(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    headers = _headers(user)
    assert (await async_client.get(URL, headers=headers)).json()["address"] is None

    saved = await async_client.patch(URL, headers=headers, json={"address": ADDRESS})
    assert saved.status_code == 200, saved.text
    expected = {
        "line_1": "12 Grand Anse Road",
        "line_2": None,
        "town": "St. George's",
        "parish": "SAINT_GEORGE",
    }
    assert saved.json()["address"] == expected
    assert (await async_client.get(URL, headers=headers)).json()["address"] == expected


async def test_a_save_without_an_address_keeps_it_and_null_removes_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    headers = _headers(user)
    await async_client.patch(URL, headers=headers, json={"address": ADDRESS})

    other = await async_client.patch(URL, headers=headers, json={"first_name": "Ada"})
    assert other.json()["address"]["town"] == "St. George's"

    removed = await async_client.patch(URL, headers=headers, json={"address": None})
    assert removed.status_code == 200, removed.text
    assert removed.json()["address"] is None


async def test_an_address_is_only_ever_the_signed_in_persons_own(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    mine = await make_user(db_async)
    other = await make_user(db_async)
    await async_client.patch(URL, headers=_headers(mine), json={"address": ADDRESS})
    seen = await async_client.get(URL, headers=_headers(other))
    assert seen.json()["address"] is None
    refused = await async_client.patch(
        URL, headers=_headers(other), json={"address": ADDRESS, "user_id": str(mine.id)}
    )
    assert refused.status_code == 422


@pytest.mark.parametrize(
    "address",
    [
        {**ADDRESS, "parish": "SAINT_LUCIA"},
        {**ADDRESS, "parish": "saint_george"},
        {**ADDRESS, "line_1": "   "},
        {**ADDRESS, "town": ""},
        {**ADDRESS, "line_1": "x" * 256},
        {**ADDRESS, "line_2": "x" * 256},
        {**ADDRESS, "town": "x" * 101},
        {**ADDRESS, "town": "Gouyave\x00"},
        {**ADDRESS, "country": "Trinidad"},
        {"line_1": "1 Main St", "town": "Sauteurs"},
        "12 Main Street",
    ],
)
async def test_a_bad_address_is_refused_and_nothing_is_saved(
    async_client: httpx.AsyncClient, db_async: AsyncSession, address: object
) -> None:
    user = await make_user(db_async)
    headers = _headers(user)
    first = user.first_name
    refused = await async_client.patch(
        URL, headers=headers, json={"first_name": "Lost", "address": address}
    )
    assert refused.status_code == 422, refused.text
    read = (await async_client.get(URL, headers=headers)).json()
    assert read["address"] is None
    assert read["first_name"] == first


async def test_every_parish_and_island_is_accepted(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    for parish in (
        "SAINT_GEORGE",
        "SAINT_ANDREW",
        "SAINT_DAVID",
        "SAINT_JOHN",
        "SAINT_MARK",
        "SAINT_PATRICK",
        "CARRIACOU",
        "PETITE_MARTINIQUE",
    ):
        saved = await async_client.patch(
            URL,
            headers=_headers(user),
            json={"address": {**ADDRESS, "parish": parish}},
        )
        assert saved.status_code == 200, (parish, saved.text)
        assert saved.json()["address"]["parish"] == parish


async def test_an_address_edit_is_audited_without_any_address_text(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    user_id = user.id

    async def rows() -> list[AuditEntry]:
        return list(
            (
                await db_async.scalars(
                    select(AuditEntry)
                    .where(
                        AuditEntry.entity_type == "account",
                        AuditEntry.entity_id == str(user_id),
                        AuditEntry.record_type == "account_profile",
                    )
                    .order_by(AuditEntry.created_at)
                )
            ).all()
        )

    async def save(address: Mapping[str, object] | None) -> None:
        await service.update_account_profile(
            session=db_async,
            user=user,
            profile_in=AccountProfileUpdate.model_validate({"address": address}),
        )

    await save(ADDRESS)
    (row,) = await rows()
    assert row.actor_user_id == user_id
    (change,) = row.changes
    assert (change["field"], change["old"], change["new"]) == (
        "address",
        None,
        "added",
    )
    assert change["sensitive"] is True

    # The same address again changes nothing and writes nothing.
    await save(ADDRESS)
    assert len(await rows()) == 1

    await save({**ADDRESS, "town": "Gouyave"})
    await save(None)
    entries = await rows()
    assert [e.changes[0]["new"] for e in entries] == ["added", "changed", "removed"]
    text = str([e.changes for e in entries])
    for fragment in ("Grand Anse", "Gouyave", "SAINT_GEORGE", "George"):
        assert fragment not in text


async def test_deleting_the_account_clears_the_address_and_redacts_its_audit(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    user_id = user.id
    await service.update_account_profile(
        session=db_async,
        user=user,
        profile_in=AccountProfileUpdate.model_validate({"address": ADDRESS}),
    )

    await service.delete_user(session=db_async, user=user)

    db_async.expire_all()
    gone = await db_async.get(User, user_id)
    assert gone is not None
    assert (
        gone.address_line_1,
        gone.address_line_2,
        gone.address_town,
        gone.address_parish,
    ) == (None, None, None, None)
    entries = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.entity_type == "account",
                AuditEntry.entity_id == str(user_id),
                AuditEntry.record_type == "account_profile",
            )
        )
    ).all()
    assert entries
    for entry in entries:
        assert "Grand Anse" not in str(entry.changes)


async def test_an_address_save_on_a_deleted_account_is_refused(
    db_async: AsyncSession,
) -> None:
    user = await make_user(db_async)
    await service.delete_user(session=db_async, user=user)
    with pytest.raises(AppException) as raised:
        await service.update_account_profile(
            session=db_async,
            user=user,
            profile_in=AccountProfileUpdate.model_validate({"address": ADDRESS}),
        )
    assert raised.value.status_code == 409
    await db_async.refresh(user)
    assert user.address_line_1 is None


async def test_deletion_clears_personal_columns_written_after_it_loaded_the_row(
    db_async: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An edit that commits while the deletion is running is not seen by the
    deletion's own read of the row (no row lock, and a stale None to None change
    emits no UPDATE), so the deletion clears the columns in a Core statement."""
    user = await make_user(db_async)
    user_id = user.id
    real = superuser_invitation.guard_last_superuser

    async def late_write(session: AsyncSession, *, target: User) -> None:
        # Another session commits after the deletion loaded the row and before it
        # takes the row lock (which re-reads the username columns only).
        bind = session.bind
        assert isinstance(bind, AsyncEngine)
        async with bind.connect() as other:
            await other.execute(
                update(User)
                .where(User.id == user_id)
                .values(
                    address_line_1="12 Grand Anse Road",
                    address_line_2="Flat 2",
                    address_town="Gouyave",
                    address_parish="SAINT_JOHN",
                    middle_name="Ann",
                    title=Title.DR.value,
                )
            )
            await other.commit()
        await real(session, target=target)

    monkeypatch.setattr(superuser_invitation, "guard_last_superuser", late_write)

    await service.delete_user(session=db_async, user=user)

    db_async.expire_all()
    gone = await db_async.get(User, user_id)
    assert gone is not None
    assert (
        gone.address_line_1,
        gone.address_line_2,
        gone.address_town,
        gone.address_parish,
        gone.middle_name,
        gone.title,
        gone.date_of_birth,
    ) == (None,) * 7
