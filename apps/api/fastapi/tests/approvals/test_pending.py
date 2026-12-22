"""Drafts awaiting my approval: mixed kinds, own drafts, gating, empty (#4445)."""

import uuid
from datetime import timedelta

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import RoleAssignmentScope, User
from src.cap.models import (
    CapAlert,
    CapCertainty,
    CapInfo,
    CapLifecycleState,
    CapUrgency,
)
from src.hazard_library.cap_codes import CapSeverity
from src.organisations import service as org_service
from src.utils.datetime import utc_now
from tests.aviationmet.test_taf import _body as taf_body
from tests.aviationmet.test_warning_routes import (
    World,
    _world,
)
from tests.aviationmet.test_warning_routes import (
    _body as warning_body,
)
from tests.factories import assign_role, drop_name, make_role_with_permission
from tests.organisations.support import headers_for

pytestmark = pytest.mark.asyncio

URL = "/api/v1/approvals/org/pending"
AVIATION = "/api/v1/aviationmet/org"


async def _draft_taf(client: httpx.AsyncClient, world: World, user: User) -> str:
    made = await client.post(f"{AVIATION}/tafs", headers=world.h(user), json=taf_body())
    assert made.status_code == 201, made.text
    return str(made.json()["id"])


async def _draft_warning(client: httpx.AsyncClient, world: World, user: User) -> str:
    made = await client.post(
        f"{AVIATION}/warnings", headers=world.h(user), json=warning_body()
    )
    assert made.status_code == 201, made.text
    return str(made.json()["id"])


async def _submitted_alert(
    db: AsyncSession, author: User, headline: str = "Heavy rain warning"
) -> CapAlert:
    alert = CapAlert(
        identifier=f"test-{uuid.uuid4().hex}",
        sender="gms@example.test",
        lifecycle_state=CapLifecycleState.SUBMITTED,
        created_by_user_id=author.id,
        submitted_at=utc_now(),
    )
    db.add(alert)
    await db.flush()
    db.add(
        CapInfo(
            alert_id=alert.id,
            event="Heavy Rain",
            urgency=CapUrgency.EXPECTED,
            severity=CapSeverity.SEVERE,
            certainty=CapCertainty.LIKELY,
            headline=headline,
            description="Rain.",
        )
    )
    await db.commit()
    return alert


async def _give_cap_approval(
    db: AsyncSession, user: User, _org_id: str, *, read: bool = True
) -> None:
    keys = ["cap.alert.approve", *(["cap.alert.read"] if read else [])]
    role, _ = await make_role_with_permission(db, *keys)
    await assign_role(db, user=user, role=role, scope=RoleAssignmentScope.ALL)


async def _pending(
    client: httpx.AsyncClient, world: World, user: User
) -> list[dict[str, object]]:
    found = await client.get(URL, headers=world.h(user))
    assert found.status_code == 200, found.text
    data: list[dict[str, object]] = found.json()["data"]
    return data


async def test_mixed_kinds_for_a_caller_who_may_approve_all(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    taf_id = await _draft_taf(async_client, world, world.forecaster)
    warning_id = await _draft_warning(async_client, world, world.forecaster)
    alert = await _submitted_alert(db_async, world.forecaster)
    await _give_cap_approval(db_async, world.owner, world.org_id)

    items = await _pending(async_client, world, world.owner)
    by_kind = {str(i["kind"]): i for i in items}
    assert set(by_kind) == {"taf", "aerodrome_warning", "cap_alert"}
    assert by_kind["taf"]["id"] == taf_id
    assert by_kind["aerodrome_warning"]["id"] == warning_id
    cap = by_kind["cap_alert"]
    assert cap["id"] == str(alert.id)
    assert cap["title"] == "Heavy rain warning"
    assert cap["link_path"] == f"/cap/admin/{alert.id}"
    for item in items:
        assert item["author_name"] == "Test User"
        assert item["submitted_at"]
        assert item["link_path"]
    stamps = [str(i["submitted_at"]) for i in items]
    assert stamps == sorted(stamps, reverse=True)


async def test_an_author_without_a_name_never_shows_part_of_their_email(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    await _submitted_alert(db_async, world.forecaster)
    await drop_name(db_async, world.forecaster)
    await _give_cap_approval(db_async, world.owner, world.org_id)
    [item] = await _pending(async_client, world, world.owner)
    assert item["author_name"] == "Unknown"


async def test_own_drafts_are_left_out(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    await _draft_taf(async_client, world, world.owner)
    await _draft_warning(async_client, world, world.owner)
    own_alert = await _submitted_alert(db_async, world.owner)
    await _give_cap_approval(db_async, world.owner, world.org_id)
    other = await _draft_warning(async_client, world, world.forecaster)

    items = await _pending(async_client, world, world.owner)
    assert [i["id"] for i in items] == [other]
    assert str(own_alert.id) not in {i["id"] for i in items}


async def test_a_kind_is_hidden_without_its_permission(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    await _draft_taf(async_client, world, world.forecaster)
    await _draft_warning(async_client, world, world.forecaster)
    await _submitted_alert(db_async, world.forecaster)

    # The checker holds the aviation check keys but not cap.alert.approve.
    checker = await _pending(async_client, world, world.checker)
    assert {str(i["kind"]) for i in checker} == {"taf", "aerodrome_warning"}

    # A member with the CAP key only sees the CAP alert.
    await _give_cap_approval(db_async, world.plain, world.org_id)
    plain = await _pending(async_client, world, world.plain)
    assert {str(i["kind"]) for i in plain} == {"cap_alert"}

    # A forecaster-only member (no check key, no CAP key) is refused.
    refused = await async_client.get(URL, headers=world.h(world.other_forecaster))
    assert refused.status_code == 403


async def test_checked_and_ended_drafts_are_not_listed(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    checked = await _draft_warning(async_client, world, world.forecaster)
    done = await async_client.post(
        f"{AVIATION}/warnings/{checked}/check",
        headers=world.h(world.checker),
        json={"revision": 1},
    )
    assert done.status_code == 200, done.text
    ended_start = utc_now() - timedelta(hours=3)
    ended = await async_client.post(
        f"{AVIATION}/warnings",
        headers=world.h(world.forecaster),
        json=warning_body(
            valid_from=(ended_start).isoformat() + "Z",
            valid_to=(utc_now() - timedelta(minutes=1)).isoformat() + "Z",
        ),
    )
    # A draft that has already ended is refused at drafting; either way it is not listed.
    assert ended.status_code in (201, 400, 422)
    assert await _pending(async_client, world, world.checker) == []


async def test_empty_and_member_only(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    assert await _pending(async_client, world, world.owner) == []
    found = await async_client.get(URL, headers=world.h(world.owner))
    assert found.json()["count"] == 0


async def test_requires_membership_and_a_bounded_limit(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    assert (await async_client.get(URL)).status_code == 401
    outsider = await _outsider(db_async)
    refused = await async_client.get(URL, headers=headers_for(outsider, world.org_id))
    assert refused.status_code in (403, 404)
    too_many = await async_client.get(f"{URL}?limit=1000", headers=world.h(world.owner))
    assert too_many.status_code == 422


async def _outsider(db: AsyncSession) -> User:
    from tests.factories import make_user

    return await make_user(db)


async def test_limit_cuts_the_merged_list(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    for _ in range(3):
        await _draft_warning(async_client, world, world.forecaster)
    found = await async_client.get(f"{URL}?limit=2", headers=world.h(world.checker))
    assert found.status_code == 200
    assert len(found.json()["data"]) == 2


async def test_a_plain_member_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    await _draft_warning(async_client, world, world.forecaster)
    refused = await async_client.get(URL, headers=world.h(world.plain))
    assert refused.status_code == 403
    # cap.alert.approve alone (no read) does not admit either.
    await _give_cap_approval(db_async, world.plain, world.org_id, read=False)
    again = await async_client.get(URL, headers=world.h(world.plain))
    assert again.status_code == 403


async def test_another_organisations_drafts_are_excluded(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    mine = await _world(db_async)
    theirs = await _world(db_async)
    await _draft_taf(async_client, theirs, theirs.forecaster)
    await _draft_warning(async_client, theirs, theirs.forecaster)
    assert await _pending(async_client, mine, mine.checker) == []
    own = await _draft_warning(async_client, mine, mine.forecaster)
    items = await _pending(async_client, mine, mine.checker)
    assert [i["id"] for i in items] == [own]


async def test_without_the_entitlement_no_aviation_items(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    await _draft_taf(async_client, world, world.forecaster)
    await _submitted_alert(db_async, world.forecaster)
    await _give_cap_approval(db_async, world.checker, world.org_id)
    before = await _pending(async_client, world, world.checker)
    assert {str(i["kind"]) for i in before} == {"taf", "cap_alert"}
    await org_service.set_app_enabled(
        db_async, organisation_id=world.org_id, app_key="aviationmet", enabled=False
    )
    await db_async.commit()
    after = await async_client.get(URL, headers=world.h(world.checker))
    # The aviation keys no longer resolve; only the CAP staff keys remain.
    assert after.status_code == 200, after.text
    assert {str(i["kind"]) for i in after.json()["data"]} == {"cap_alert"}


async def test_cap_approve_without_read_sees_no_cap_items(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    await _submitted_alert(db_async, world.forecaster)
    await _draft_taf(async_client, world, world.forecaster)
    await _give_cap_approval(db_async, world.checker, world.org_id, read=False)
    items = await _pending(async_client, world, world.checker)
    assert {str(i["kind"]) for i in items} == {"taf"}
