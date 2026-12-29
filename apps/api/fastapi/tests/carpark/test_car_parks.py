"""Car parks, how full they are, and what the public sees of it."""

import asyncio
import uuid
from collections.abc import Iterator
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from src.carpark import router, service
from src.carpark.models import CarparkFullness, FullnessRecord
from src.carpark.schemas import CarparkFullnessInput, CarparkUpdate
from src.database import async_session_factory
from src.organisations import service as organisations_service
from src.organisations.models import OrganisationStatus, PlatformOrganisation
from src.organisations.role_bundles import ROLE_BUNDLES
from src.rate_limit import limiter
from src.utils.datetime import utc_now
from tests.organisations.support import make_org
from tests.utils.lock_waits import wait_until_blocked

from .support import CAR_PARKS, MAIN, Lot, add, make_lot, record

pytestmark = pytest.mark.asyncio


async def _age(db: AsyncSession, car_park_id: str, age: timedelta) -> None:
    await db.execute(
        update(FullnessRecord)
        .where(FullnessRecord.car_park_id == uuid.UUID(car_park_id))
        .values(recorded_at=FullnessRecord.recorded_at - age)
    )
    await db.commit()


async def _change(
    client: httpx.AsyncClient,
    lot: Lot,
    car_park_id: str,
    revision: int,
    **changes: object,
) -> dict[str, object]:
    answer = await client.put(
        f"{CAR_PARKS}/{car_park_id}",
        headers=lot.headers(),
        json={
            **MAIN,
            "in_use": True,
            "is_public": True,
            "revision": revision,
            **changes,
        },
    )
    assert answer.status_code == 200, answer.text
    body: dict[str, object] = answer.json()
    return body


async def test_a_new_car_park_is_not_public_and_not_known(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    lot = await make_lot(db_async, "park-new")
    made = await add(async_client, lot)
    assert made["is_public"] is False
    assert (made["in_use"], made["revision"], made["level"]) == (True, 1, None)

    answer = await async_client.get(CAR_PARKS, headers=lot.headers())
    assert answer.json() == {
        "car_parks": [made],
        "can_record": True,
        "can_create": True,
        "can_update": True,
    }
    assert (await async_client.get(lot.public)).json() == {"car_parks": []}


async def test_the_public_sees_the_last_record_and_nothing_internal(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    lot = await make_lot(db_async, "park-public")
    main = await add(async_client, lot, is_public=True)
    await add(async_client, lot, name="Staff car park")
    await add(async_client, lot, name="Old car park", is_public=True, in_use=False)
    for level in ("full", "nearly_full"):
        assert (await record(async_client, lot, main["id"], level)).status_code == 201

    answer = await async_client.get(lot.public)

    assert answer.status_code == 200, answer.text
    [shown] = answer.json()["car_parks"]
    assert shown.pop("recorded_at").endswith("Z")
    assert shown == {
        "name": "Main car park",
        "place": "North-east of the terminal",
        "space_count": 200,
        "level": "nearly_full",
    }


async def test_an_old_record_is_kept_for_staff_and_not_told_to_visitors(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    lot = await make_lot(db_async, "park-old")
    main = await add(async_client, lot, is_public=True)
    await record(async_client, lot, main["id"], "full")

    await _age(db_async, main["id"], service.CURRENT_FOR - timedelta(minutes=1))
    [shown] = (await async_client.get(lot.public)).json()["car_parks"]
    assert shown["level"] == "full"

    await _age(db_async, main["id"], timedelta(minutes=1))
    [shown] = (await async_client.get(lot.public)).json()["car_parks"]
    assert (shown["level"], shown["recorded_at"]) == (None, None)
    staff = await async_client.get(CAR_PARKS, headers=lot.headers())
    [seen] = staff.json()["car_parks"]
    assert (seen["level"], seen["is_current"]) == ("full", False)
    assert seen["age_seconds"] >= service.CURRENT_FOR.total_seconds()


@pytest.mark.parametrize(
    ("change", "level"),
    [
        ({"name": "Staff car park"}, None),
        ({"place": "Behind the fire station"}, None),
        ({"space_count": 150}, "full"),
        ({"is_public": False}, "full"),
    ],
)
async def test_a_level_ends_when_it_becomes_another_car_park(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    change: dict[str, object],
    level: str | None,
) -> None:
    lot = await make_lot(db_async, "park-renamed")
    main = await add(async_client, lot, is_public=True)
    await record(async_client, lot, main["id"], "full")

    changed = await _change(async_client, lot, main["id"], 1, **change)

    assert changed["level"] == level
    staff = await async_client.get(CAR_PARKS, headers=lot.headers())
    assert staff.json()["car_parks"][0]["level"] == level
    for shown in (await async_client.get(lot.public)).json()["car_parks"]:
        assert shown["level"] == level


async def test_a_level_does_not_come_back_with_a_car_park_put_in_use_again(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    lot = await make_lot(db_async, "park-reopened")
    main = await add(async_client, lot, is_public=True)
    await record(async_client, lot, main["id"], "full")
    await _change(async_client, lot, main["id"], 1, in_use=False)
    # A second change without a record between them keeps the limit.
    await _change(async_client, lot, main["id"], 2, in_use=True)

    [shown] = (await async_client.get(lot.public)).json()["car_parks"]
    assert (shown["level"], shown["recorded_at"]) == (None, None)

    await record(async_client, lot, main["id"], "spaces", revision=3)
    [shown] = (await async_client.get(lot.public)).json()["car_parks"]
    assert shown["level"] == "spaces"
    kept = await db_async.scalar(
        select(func.count())
        .select_from(FullnessRecord)
        .where(FullnessRecord.organisation_id == lot.org_id)
    )
    assert kept == 2


async def test_a_tap_for_the_old_name_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    lot = await make_lot(db_async, "park-late-tap")
    north = await add(async_client, lot, name="North", is_public=True)
    await _change(async_client, lot, north["id"], north["revision"], name="South")

    late = await record(async_client, lot, north["id"], "full", revision=1)

    assert late.status_code == 409
    assert "changed just now" in late.json()["detail"]
    [shown] = (await async_client.get(lot.public)).json()["car_parks"]
    assert (shown["name"], shown["level"]) == ("South", None)
    kept = await db_async.scalar(
        select(func.count())
        .select_from(FullnessRecord)
        .where(FullnessRecord.organisation_id == lot.org_id)
    )
    assert kept == 0
    again = await record(async_client, lot, north["id"], "full", revision=2)
    assert again.status_code == 201


async def test_every_record_is_kept_with_who_made_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    lot = await make_lot(db_async, "park-history")
    main = await add(async_client, lot)
    for level in ("spaces", "full", "spaces"):
        await record(async_client, lot, main["id"], level, who="attendant")

    rows = (
        await db_async.execute(
            select(FullnessRecord.level, FullnessRecord.recorded_by_user_id)
            .where(FullnessRecord.organisation_id == lot.org_id)
            .order_by(FullnessRecord.id)
        )
    ).all()
    attendant = lot.users["attendant"].id
    assert [tuple(row) for row in rows] == [
        ("spaces", attendant),
        ("full", attendant),
        ("spaces", attendant),
    ]


async def test_roles_open_only_their_own_actions(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    lot = await make_lot(db_async, "park-roles")
    main = await add(async_client, lot)
    change = {**MAIN, "in_use": True, "is_public": True, "revision": 1}

    async def tries(who: str) -> tuple[int, int, int, int]:
        headers = lot.headers(who)
        listed = await async_client.get(CAR_PARKS, headers=headers)
        recorded = await record(async_client, lot, main["id"], "full", who)
        made = await async_client.post(
            CAR_PARKS, headers=headers, json=MAIN | {"name": f"By {who}"}
        )
        changed = await async_client.put(
            f"{CAR_PARKS}/{main['id']}", headers=headers, json=change
        )
        return (
            listed.status_code,
            recorded.status_code,
            made.status_code,
            changed.status_code,
        )

    assert await tries("member") == (403, 403, 403, 403)
    assert await tries("attendant") == (200, 201, 403, 403)
    assert await tries("manager") == (200, 201, 201, 200)
    flags = (await async_client.get(CAR_PARKS, headers=lot.headers("attendant"))).json()
    assert (flags["can_record"], flags["can_create"], flags["can_update"]) == (
        True,
        False,
        False,
    )
    assert not ROLE_BUNDLES["carpark-team"] & (
        ROLE_BUNDLES["carpark-attendant"] | ROLE_BUNDLES["carpark-manager"]
    )


async def test_a_change_made_on_an_old_copy_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    lot = await make_lot(db_async, "park-revision")
    main = await add(async_client, lot)
    url = f"{CAR_PARKS}/{main['id']}"
    body = {**MAIN, "in_use": True, "is_public": True, "revision": 1}

    first = await async_client.put(url, headers=lot.headers(), json=body)
    second = await async_client.put(
        url, headers=lot.headers(), json=body | {"is_public": False}
    )

    assert (first.status_code, first.json()["revision"]) == (200, 2)
    assert second.status_code == 409
    assert "open it again" in second.json()["detail"]
    # A change that does not say whether the public sees it is refused.
    silent = {k: v for k, v in body.items() if k != "is_public"} | {"revision": 2}
    answer = await async_client.put(url, headers=lot.headers(), json=silent)
    assert answer.status_code == 422


async def test_names_are_unique_and_values_are_checked(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    lot = await make_lot(db_async, "park-names")
    other = await make_lot(db_async, "park-names-2")
    await add(async_client, lot)
    await add(async_client, other)  # another organisation may use the same name

    async def status(**changes: object) -> int:
        answer = await async_client.post(
            CAR_PARKS, headers=lot.headers(), json=MAIN | changes
        )
        return answer.status_code

    assert await status(name=" main CAR park ") == 409
    for wrong in (
        {"name": "  "},
        {"name": "a\x00b"},
        {"name": "x" * 81},
        {"place": ""},
        {"space_count": 0},
    ):
        assert await status(**wrong) == 422, wrong
    assert await status(name="Second", space_count=None) == 201


async def test_a_car_park_out_of_use_takes_no_record(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    lot = await make_lot(db_async, "park-closed")
    main = await add(async_client, lot, in_use=False)
    answer = await record(async_client, lot, main["id"], "spaces")
    assert answer.status_code == 409
    assert (await record(async_client, lot, main["id"], "half")).status_code == 422
    missing = await record(async_client, lot, str(uuid.uuid4()), "spaces")
    assert missing.status_code == 404


async def test_the_list_has_a_limit(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(service, "MAX_CAR_PARKS", 1)
    lot = await make_lot(db_async, "park-limit")
    await add(async_client, lot)
    answer = await async_client.post(
        CAR_PARKS, headers=lot.headers(), json=MAIN | {"name": "Second"}
    )
    assert answer.status_code == 409


async def test_people_adding_at_once_cannot_pass_the_limit(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(service, "MAX_CAR_PARKS", 2)
    lot = await make_lot(db_async, "park-limit-race")
    answers = await asyncio.gather(
        *(
            async_client.post(
                CAR_PARKS, headers=lot.headers(), json=MAIN | {"name": f"Lot {n}"}
            )
            for n in range(8)
        )
    )
    assert sorted(answer.status_code for answer in answers) == [201] * 2 + [409] * 6


async def test_old_records_forget_who_made_them(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    lot = await make_lot(db_async, "park-forget")
    main = await add(async_client, lot)
    await record(async_client, lot, main["id"], "full")
    await _age(db_async, main["id"], service.RECORDER_KEPT_FOR)
    await record(async_client, lot, main["id"], "spaces")

    await service.forget_recorders(db_async, utc_now())
    await db_async.commit()

    rows = await db_async.execute(
        select(FullnessRecord.level, FullnessRecord.recorded_by_user_id)
        .where(FullnessRecord.organisation_id == lot.org_id)
        .order_by(FullnessRecord.id)
    )
    assert [tuple(row) for row in rows] == [("full", None), ("spaces", lot.owner.id)]


@pytest.fixture
def limits() -> Iterator[None]:
    limiter.reset()
    limiter.enabled = True
    yield
    limiter.enabled = False
    limiter.reset()


@pytest.mark.usefixtures("limits")
async def test_one_person_can_only_record_so_often(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    lot = await make_lot(db_async, "park-often")
    parks = [await add(async_client, lot, name=f"Lot {n}") for n in range(2)]
    most = int(router.RECORD_LIMIT.split("/")[0])
    # Counted over both car parks, and for each person apart.
    codes = [
        (
            await record(async_client, lot, parks[n % 2]["id"], "full", "attendant")
        ).status_code
        for n in range(most + 1)
    ]
    assert codes == [201] * most + [429]
    assert (await record(async_client, lot, parks[0]["id"], "full")).status_code == 201


@pytest.mark.usefixtures("db_async", "limits")
async def test_guessing_site_keys_is_counted(async_client: httpx.AsyncClient) -> None:
    most = int(router.PUBLIC_LIMIT.split("/")[0])
    codes = [
        (await async_client.get(f"/api/v1/carpark/public/k{n}/car-parks")).status_code
        for n in range(most + 1)
    ]
    assert codes == [404] * most + [429]


@pytest.mark.usefixtures("db_async")
async def test_an_impossible_site_key_is_refused(
    async_client: httpx.AsyncClient,
) -> None:
    answer = await async_client.get("/api/v1/carpark/public/a%00b/car-parks")
    assert answer.status_code == 422


async def test_two_records_at_once_are_both_kept(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    lot = await make_lot(db_async, "park-race")
    main = await add(async_client, lot)
    answers = await asyncio.gather(
        *(record(async_client, lot, main["id"], level) for level in ("full", "spaces"))
    )
    assert [answer.status_code for answer in answers] == [201, 201]
    kept = await db_async.scalar(
        select(func.count())
        .select_from(FullnessRecord)
        .where(FullnessRecord.organisation_id == lot.org_id)
    )
    assert kept == 2


async def test_a_second_record_waits_for_the_first(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    lot = await make_lot(db_async, "park-lock")
    main = await add(async_client, lot)
    async with async_session_factory() as first:
        await service.record_fullness(
            first,
            lot.org_id,
            uuid.UUID(main["id"]),
            CarparkFullnessInput(level=CarparkFullness.FULL, revision=1),
            lot.owner.id,
        )
        second = asyncio.create_task(
            record(async_client, lot, main["id"], "spaces", "attendant")
        )
        await wait_until_blocked()
        await first.commit()
    assert (await second).json()["level"] == "spaces"

    listed = await async_client.get(CAR_PARKS, headers=lot.headers())
    assert listed.json()["car_parks"][0]["level"] == "spaces"


async def test_a_record_waits_for_a_change_and_then_follows_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    lot = await make_lot(db_async, "park-lock-change")
    main = await add(async_client, lot)
    closing = CarparkUpdate(**MAIN, in_use=False, is_public=False, revision=1)
    async with async_session_factory() as manager:
        await service.update(manager, lot.org_id, uuid.UUID(main["id"]), closing)
        tap = asyncio.create_task(record(async_client, lot, main["id"], "full"))
        await wait_until_blocked()
        await manager.commit()
    assert (await tap).status_code == 409


async def test_the_public_page_is_off_until_the_product_is_on(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    off = await make_lot(db_async, "park-off", apps=())
    on = await make_lot(db_async, "park-on")
    unknown = await async_client.get("/api/v1/carpark/public/nowhere/car-parks")
    closed = await async_client.get(off.public)
    assert (unknown.status_code, closed.status_code) == (404, 404)
    assert unknown.json() == closed.json()
    assert (await async_client.get(on.public)).status_code == 200

    # Switching the product off hides the list at once.
    await organisations_service.set_app_enabled(
        db_async, organisation_id=on.org_id, app_key="carpark", enabled=False
    )
    await db_async.commit()
    assert (await async_client.get(on.public)).status_code == 404


async def test_a_suspended_organisation_shows_nothing(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    lot = await make_lot(db_async, "park-suspended")
    await add(async_client, lot, is_public=True)
    await db_async.execute(
        update(PlatformOrganisation)
        .where(PlatformOrganisation.id == lot.org_id)
        .values(status=OrganisationStatus.SUSPENDED.value)
    )
    await db_async.commit()
    assert (await async_client.get(lot.public)).status_code == 404


async def test_a_record_cannot_belong_to_another_organisation(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    lot = await make_lot(db_async, "park-fk")
    stranger = await make_org(db_async, "Stranger", apps=("carpark",))
    main = await add(async_client, lot)
    db_async.add(
        FullnessRecord(
            organisation_id=stranger.id,
            car_park_id=uuid.UUID(main["id"]),
            level="full",
        )
    )
    with pytest.raises(IntegrityError):
        await db_async.flush()
    await db_async.rollback()
