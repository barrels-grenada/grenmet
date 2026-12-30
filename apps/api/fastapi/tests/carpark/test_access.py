"""A Barrels administrator gives Parking access on the organisation's page."""

import uuid
from collections.abc import Awaitable, Callable
from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.models import Role, User, UserRoleLink
from src.auth.permissions import seed_permissions_and_roles_async
from src.organisations.models import (
    Membership,
    MembershipGrant,
    MembershipRole,
    MembershipStatus,
    OrganisationStatus,
    PlatformOrganisation,
)
from src.utils.datetime import utc_now
from tests.factories import make_user

from .support import CAR_PARKS, MAIN, Lot, grant, make_lot

BASE = "/api/v1/carpark/admin/organisations"
REASON = "Works in the car parks from January"
MakeAdmin = Callable[[], Awaitable[tuple[User, dict[str, str]]]]


@pytest.fixture
async def admin(db_async: AsyncSession, mfa_admin: MakeAdmin) -> dict[str, str]:
    await seed_permissions_and_roles_async(db_async)
    return (await mfa_admin())[1]


@pytest.fixture
async def lot(db_async: AsyncSession) -> Lot:
    return await make_lot(db_async, f"access-{uuid.uuid4().hex[:8]}")


async def _membership(db: AsyncSession, lot: Lot, user: User) -> str:
    found = await db.scalar(
        select(Membership.id).where(
            Membership.organisation_id == lot.org_id, Membership.user_id == user.id
        )
    )
    assert found is not None
    return found


async def _set(
    client: httpx.AsyncClient,
    headers: dict[str, str],
    db: AsyncSession,
    lot: Lot,
    user: User,
    access: str,
    reason: str = REASON,
) -> httpx.Response:
    return await client.put(
        f"{BASE}/{lot.org_id}/members/{await _membership(db, lot, user)}/access",
        headers=headers,
        json={"access": access, "reason": reason},
    )


async def _add(
    client: httpx.AsyncClient, headers: dict[str, str], lot: Lot, **body: Any
) -> httpx.Response:
    return await client.post(
        f"{BASE}/{lot.org_id}/members",
        headers=headers,
        json={"access": "attendant", "reason": REASON} | body,
    )


async def _roles(db: AsyncSession, lot: Lot, user: User) -> set[str]:
    rows = await db.scalars(
        select(MembershipGrant.role_key).where(
            MembershipGrant.membership_id == await _membership(db, lot, user),
            MembershipGrant.revoked_at.is_(None),
        )
    )
    return set(rows)


async def _may_sign_in(db: AsyncSession, user: User) -> bool:
    link = await db.scalar(
        select(UserRoleLink.user_id)
        .join(Role, Role.id == UserRoleLink.role_id)
        .where(UserRoleLink.user_id == user.id, Role.name == "carpark-member")
    )
    return link is not None


async def test_an_attendant_gets_the_role_the_sign_in_and_the_history(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
    lot: Lot,
) -> None:
    person = lot.users["member"]
    assert (
        await async_client.get(CAR_PARKS, headers=lot.headers("member"))
    ).status_code == 403

    response = await _set(async_client, admin, db_async, lot, person, "attendant")

    assert response.status_code == 200, response.text
    assert response.json()["access"] == "attendant"
    assert response.json()["can_sign_in"] is True
    assert await _roles(db_async, lot, person) == {"carpark-attendant"}
    # The role works in Parking, and gives no more than an attendant may do.
    seen = await async_client.get(CAR_PARKS, headers=lot.headers("member"))
    assert seen.status_code == 200
    created = await async_client.post(
        CAR_PARKS, headers=lot.headers("member"), json=MAIN | {"is_public": False}
    )
    assert created.status_code == 403
    entry = await db_async.scalar(
        select(AuditEntry).where(
            AuditEntry.action == "parking_access", AuditEntry.entity_id == lot.org_id
        )
    )
    assert entry is not None
    assert entry.actor_user_id is not None
    assert REASON in str(entry.changes)


async def test_another_level_replaces_the_one_before(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
    lot: Lot,
) -> None:
    person = lot.users["attendant"]

    up = await _set(async_client, admin, db_async, lot, person, "manager")
    assert up.status_code == 200, up.text
    assert await _roles(db_async, lot, person) == {"carpark-manager"}
    again = await _set(async_client, admin, db_async, lot, person, "manager")
    assert again.status_code == 200
    down = await _set(async_client, admin, db_async, lot, person, "attendant")

    assert down.json()["access"] == "attendant"
    assert await _roles(db_async, lot, person) == {"carpark-attendant"}


async def test_none_ends_every_parking_role_and_the_sign_in(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
    lot: Lot,
) -> None:
    person = lot.users["manager"]
    await grant(db_async, lot.org_id, person, "carpark-team")
    await _set(async_client, admin, db_async, lot, person, "manager")
    assert await _may_sign_in(db_async, person)

    response = await _set(async_client, admin, db_async, lot, person, "none")

    assert response.status_code == 200, response.text
    assert response.json()["can_sign_in"] is False
    assert await _roles(db_async, lot, person) == set()
    assert not await _may_sign_in(db_async, person)
    refused = await async_client.get(CAR_PARKS, headers=lot.headers("manager"))
    assert refused.status_code == 403


async def test_the_sign_in_stays_while_another_organisation_gives_access(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
    lot: Lot,
) -> None:
    person = lot.users["member"]
    other = await make_lot(db_async, f"other-{uuid.uuid4().hex[:8]}")
    assert (
        await _add(async_client, admin, other, user_id=str(person.id))
    ).status_code == 201
    await _set(async_client, admin, db_async, lot, person, "attendant")

    await _set(async_client, admin, db_async, lot, person, "none")

    assert await _may_sign_in(db_async, person)
    assert await _roles(db_async, other, person) == {"carpark-attendant"}


@pytest.mark.parametrize(("level", "stays"), [("attendant", False), ("manager", True)])
async def test_less_access_ends_what_the_person_gave_to_others(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
    lot: Lot,
    level: str,
    stays: bool,
) -> None:
    giver, taker = lot.users["manager"], lot.users["member"]
    await grant(db_async, lot.org_id, taker, "carpark-manager")
    given = await db_async.scalar(
        select(MembershipGrant).where(
            MembershipGrant.membership_id == await _membership(db_async, lot, taker)
        )
    )
    assert given is not None
    given.granted_by = giver.id
    await db_async.commit()

    response = await _set(async_client, admin, db_async, lot, giver, level)

    assert response.status_code == 200, response.text
    assert bool(await _roles(db_async, lot, taker)) is stays


@pytest.mark.parametrize("also", ["carpark-manager", None])
@pytest.mark.parametrize("level", ["none", "attendant", "manager"])
async def test_who_may_give_access_is_shown_and_ends_with_any_new_level(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
    lot: Lot,
    level: str,
    also: str | None,
) -> None:
    giver, taker = lot.users["manager" if also else "member"], lot.users["attendant"]
    await grant(db_async, lot.org_id, giver, "carpark-team")
    given = await db_async.scalar(
        select(MembershipGrant).where(
            MembershipGrant.membership_id == await _membership(db_async, lot, taker)
        )
    )
    assert given is not None
    given.granted_by = giver.id
    await db_async.commit()
    listed = await async_client.get(f"{BASE}/{lot.org_id}/members", headers=admin)
    shown = {m["email"]: m for m in listed.json()["data"]}[giver.email]
    assert shown["can_give_access"] is True
    assert shown["access"] == ("manager" if also else "none")

    response = await _set(async_client, admin, db_async, lot, giver, level)

    assert response.status_code == 200, response.text
    assert response.json()["can_give_access"] is False
    assert await _roles(db_async, lot, giver) == (
        set() if level == "none" else {f"carpark-{level}"}
    )
    assert await _roles(db_async, lot, taker) == set()


async def test_the_same_level_stays_when_somebody_they_gave_access_gave_it(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
    lot: Lot,
) -> None:
    giver, taker = lot.users["manager"], lot.users["attendant"]
    await grant(db_async, lot.org_id, giver, "carpark-team")
    await grant(db_async, lot.org_id, taker, "carpark-team")
    rows = await db_async.scalars(
        select(MembershipGrant).where(MembershipGrant.organisation_id == lot.org_id)
    )
    of_giver = await _membership(db_async, lot, giver)
    for row in rows.all():
        if row.membership_id != of_giver:
            row.granted_by = giver.id
        elif row.role_key == "carpark-manager":
            row.granted_by = taker.id
    await db_async.commit()

    response = await _set(async_client, admin, db_async, lot, giver, "manager")

    assert response.status_code == 200, response.text
    assert await _roles(db_async, lot, giver) == {"carpark-manager"}
    assert await _roles(db_async, lot, taker) == set()


@pytest.mark.parametrize("elsewhere", [False, True])
async def test_who_loses_access_with_the_giver_loses_the_sign_in_too(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
    lot: Lot,
    elsewhere: bool,
) -> None:
    giver, taker = lot.users["manager"], lot.users["attendant"]
    await _set(async_client, admin, db_async, lot, taker, "attendant")
    if elsewhere:
        other = await make_lot(db_async, f"other-{uuid.uuid4().hex[:8]}")
        await _add(async_client, admin, other, user_id=str(taker.id))
    await _set(async_client, admin, db_async, lot, taker, "manager")
    given = await db_async.scalar(
        select(MembershipGrant).where(
            MembershipGrant.membership_id == await _membership(db_async, lot, taker),
            MembershipGrant.revoked_at.is_(None),
        )
    )
    assert given is not None
    given.granted_by = giver.id
    await db_async.commit()
    assert await _may_sign_in(db_async, taker)

    response = await _set(async_client, admin, db_async, lot, giver, "none")

    assert response.status_code == 200, response.text
    assert await _roles(db_async, lot, taker) == set()
    assert await _may_sign_in(db_async, taker) is elsewhere


async def test_access_can_be_taken_from_an_inactive_account_but_not_given(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
    lot: Lot,
) -> None:
    person = lot.users["member"]
    await _set(async_client, admin, db_async, lot, person, "manager")
    person.is_active = False
    db_async.add(person)
    await db_async.commit()

    given = await _set(async_client, admin, db_async, lot, person, "attendant")
    taken = await _set(async_client, admin, db_async, lot, person, "none")

    assert given.status_code == 409
    assert taken.status_code == 200, taken.text
    assert await _roles(db_async, lot, person) == set()
    assert not await _may_sign_in(db_async, person)


@pytest.mark.parametrize("why", ["lapsed", "granter left"])
async def test_a_role_that_gives_nothing_shows_as_none_and_can_be_given_again(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
    lot: Lot,
    why: str,
) -> None:
    person = lot.users["attendant"]
    row = await db_async.scalar(
        select(MembershipGrant).where(
            MembershipGrant.membership_id == await _membership(db_async, lot, person)
        )
    )
    assert row is not None
    if why == "lapsed":
        row.expires_at = utc_now() - timedelta(days=1)
    else:
        row.granted_by = (await make_user(db_async)).id
    await db_async.commit()

    listed = await async_client.get(f"{BASE}/{lot.org_id}/members", headers=admin)
    levels = {m["email"]: m["access"] for m in listed.json()["data"]}
    assert levels[person.email] == "none"

    response = await _set(async_client, admin, db_async, lot, person, "attendant")

    assert response.status_code == 200, response.text
    seen = await async_client.get(CAR_PARKS, headers=lot.headers("attendant"))
    assert seen.status_code == 200


async def test_an_owner_only_needs_the_sign_in(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
    lot: Lot,
) -> None:
    given = await _set(async_client, admin, db_async, lot, lot.owner, "manager")
    refused = await _set(async_client, admin, db_async, lot, lot.owner, "none")

    assert given.status_code == 200, given.text
    assert (given.json()["access"], given.json()["full_access"]) == ("none", True)
    assert await _roles(db_async, lot, lot.owner) == set()
    assert await _may_sign_in(db_async, lot.owner)
    assert refused.status_code == 409


async def test_a_new_person_joins_as_a_plain_member(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
    lot: Lot,
) -> None:
    person = await make_user(db_async)

    added = await _add(async_client, admin, lot, email=person.email, access="manager")

    assert added.status_code == 201, added.text
    assert (added.json()["role"], added.json()["access"]) == (
        MembershipRole.MEMBER.value,
        "manager",
    )
    assert await _may_sign_in(db_async, person)
    twice = await _add(async_client, admin, lot, email=person.email)
    assert twice.status_code == 409
    unknown = await _add(async_client, admin, lot, email="nobody@example.com")
    assert unknown.status_code == 404
    for body in (
        {"email": person.email, "access": "none"},
        {"email": person.email, "user_id": str(person.id)},
        {},
        {"email": person.email, "reason": "short"},
    ):
        assert (await _add(async_client, admin, lot, **body)).status_code == 422


@pytest.mark.parametrize("why", ["no product", "suspended", "unverified"])
async def test_access_that_cannot_be_given_adds_nobody(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
    why: str,
) -> None:
    lot = await make_lot(
        db_async,
        f"closed-{uuid.uuid4().hex[:8]}",
        apps=() if why == "no product" else ("carpark",),
    )
    person = await make_user(db_async)
    if why == "suspended":
        organisation = await db_async.get(PlatformOrganisation, lot.org_id)
        assert organisation is not None
        organisation.status = OrganisationStatus.SUSPENDED.value
    if why == "unverified":
        person.email_verified_at = None
    await db_async.commit()

    response = await _add(async_client, admin, lot, email=person.email)

    assert response.status_code == (403 if why == "unverified" else 409)
    joined = await db_async.scalar(
        select(Membership.id).where(
            Membership.user_id == person.id,
            Membership.status == MembershipStatus.ACTIVE.value,
        )
    )
    assert joined is None
    assert not await _may_sign_in(db_async, person)


async def test_access_can_be_taken_away_after_parking_was_turned_off(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
) -> None:
    lot = await make_lot(db_async, f"off-{uuid.uuid4().hex[:8]}", apps=())
    person = lot.users["attendant"]

    response = await _set(async_client, admin, db_async, lot, person, "none")

    assert response.status_code == 200, response.text
    assert await _roles(db_async, lot, person) == set()


async def test_a_member_of_another_organisation_is_not_found(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    admin: dict[str, str],
    lot: Lot,
) -> None:
    other = await make_lot(db_async, f"else-{uuid.uuid4().hex[:8]}")
    theirs = await _membership(db_async, other, other.users["member"])
    body = {"access": "attendant", "reason": REASON}

    crossed = await async_client.put(
        f"{BASE}/{lot.org_id}/members/{theirs}/access", headers=admin, json=body
    )
    missing = await async_client.get(f"{BASE}/org_missing/members", headers=admin)

    assert (crossed.status_code, missing.status_code) == (404, 404)
    assert await _roles(db_async, other, other.users["member"]) == set()


async def test_only_a_superuser_with_two_steps_may_use_it(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
    admin: dict[str, str],
    lot: Lot,
) -> None:
    _ = admin
    for headers in (lot.headers(), superuser_token_headers_async):
        for response in (
            await async_client.get(f"{BASE}/{lot.org_id}/members", headers=headers),
            await _set(
                async_client,
                headers,
                db_async,
                lot,
                lot.users["member"],
                "manager",
            ),
            await _add(async_client, headers, lot, email="a@example.com"),
        ):
            assert response.status_code == 403
    assert await _roles(db_async, lot, lot.users["member"]) == set()
