"""Aviation met routes: lifecycle, second-person check, outbox and log, isolation."""

import uuid
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from src import outbox
from src.auth.models import User
from src.aviationmet import service
from src.aviationmet.models import AviationSettings, AviationWarning, Transmission
from src.integration_events import event_id
from src.organisations.models import (
    Membership,
    MembershipGrant,
    MembershipRole,
    new_grant_id,
)
from src.utils.datetime import utc_now
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

API = "/api/v1/aviationmet/org"

pytestmark = pytest.mark.asyncio


async def _grant(db: AsyncSession, org_id: str, user: User, role_key: str) -> None:
    membership = await db.scalar(
        select(Membership).where(
            Membership.organisation_id == org_id, Membership.user_id == user.id
        )
    )
    assert membership is not None
    db.add(
        MembershipGrant(
            id=new_grant_id(),
            membership_id=membership.id,
            organisation_id=org_id,
            role_key=role_key,
            granted_at=utc_now(),
        )
    )
    await db.commit()


class World:
    def __init__(
        self,
        org_id: str,
        owner: User,
        forecaster: User,
        checker: User,
        plain: User,
        other_forecaster: User,
    ) -> None:
        self.org_id = org_id
        self.owner = owner
        self.forecaster = forecaster
        self.checker = checker
        self.plain = plain
        self.other_forecaster = other_forecaster

    def h(self, user: User) -> dict[str, str]:
        return headers_for(user, self.org_id)


async def _world(db: AsyncSession) -> World:
    users = [await make_user(db) for _ in range(5)]
    org = await make_org(
        db,
        f"Met office {uuid.uuid4().hex[:6]}",
        members=(
            (users[0], MembershipRole.OWNER),
            *((u, MembershipRole.MEMBER) for u in users[1:]),
        ),
        apps=("aviationmet",),
    )
    await _grant(db, org.id, users[1], "aviationmet-forecaster")
    await _grant(db, org.id, users[2], "aviationmet-checker")
    await _grant(db, org.id, users[4], "aviationmet-forecaster")
    return World(org.id, *users)


async def _require_review(db: AsyncSession, world: World) -> None:
    """Turn the organisation's second-person rule on (it is off by default, #4115)."""
    db.add(AviationSettings(organisation_id=world.org_id, require_second_person=True))
    await db.commit()


def _body(**changes: object) -> dict[str, object]:
    start = utc_now() - timedelta(minutes=5)
    return {
        "kind": "aerodrome",
        "aerodrome": "tgpy",
        "phenomenon": "thunderstorm",
        "observed": True,
        "trend": "intensifying",
        "wind_speed_kt": 25,
        "gust_kt": 40,
        "wind_direction_deg": 90,
        "valid_from": start.isoformat() + "Z",
        "valid_to": (start + timedelta(hours=4)).isoformat() + "Z",
        **changes,
    }


async def _draft(
    client: httpx.AsyncClient, world: World, **changes: object
) -> dict[str, object]:
    made = await client.post(
        f"{API}/warnings", headers=world.h(world.forecaster), json=_body(**changes)
    )
    assert made.status_code == 201, made.text
    found: dict[str, object] = made.json()
    return found


async def _counts(db: AsyncSession, warning_id: str) -> tuple[int, int]:
    rows = await db.scalar(
        select(func.count())
        .select_from(Transmission)
        .where(Transmission.warning_id == warning_id)
    )
    found = await db.scalars(
        select(outbox.Outbox).where(outbox.Outbox.topic.like("event:spy:aviationmet.%"))
    )
    events = [r for r in found if r.payload["data"]["warning_id"] == warning_id]
    return int(rows or 0), len(events)


async def test_full_lifecycle_writes_log_and_event_once_each(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    draft = await _draft(async_client, world)
    assert draft["status"] == "draft"
    assert draft["aerodrome"] == "TGPY"
    assert draft["sequence"] is None
    url = f"{API}/warnings/{draft['id']}"

    checked = await async_client.post(
        f"{url}/check", headers=world.h(world.checker), json={"revision": 1}
    )
    assert checked.status_code == 200, checked.text
    assert checked.json()["status"] == "checked"
    assert await _counts(db_async, str(draft["id"])) == (0, 0)

    issued = await async_client.post(f"{url}/issue", headers=world.h(world.forecaster))
    assert issued.status_code == 200, issued.text
    body = issued.json()
    assert body["status"] == "issued"
    assert body["sequence"] == 1
    assert body["text"].startswith("TGPY AD WRNG 1 VALID ")
    assert body["text"].endswith("TS OBS WIND 090/25KT GUST 40KT INTSF")
    assert [t["action"] for t in body["transmissions"]] == ["issue"]
    assert await _counts(db_async, str(draft["id"])) == (1, 1)
    event = await db_async.scalar(
        select(outbox.Outbox).where(
            outbox.Outbox.topic.like("event:spy:%"),
            outbox.Outbox.dedupe_key
            == str(
                event_id("aviationmet.aerodrome_warning_issued", f"{draft['id']}:issue")
            ),
        )
    )
    assert event is not None
    assert event.topic == "event:spy:aviationmet.aerodrome_warning_issued"
    assert event.organisation_id == world.org_id

    cancelled = await async_client.post(
        f"{url}/cancel", headers=world.h(world.forecaster), json={"reason": "Cleared"}
    )
    assert cancelled.status_code == 200, cancelled.text
    done = cancelled.json()
    assert done["status"] == "cancelled"
    assert done["cancel_text"] is not None
    assert done["cancel_text"].startswith("TGPY AD WRNG 2 VALID ")
    validity = done["text"].split()[5]
    assert done["cancel_text"].endswith(f"CNL AD WRNG 1 {validity}")
    assert [t["action"] for t in done["transmissions"]] == ["issue", "cancel"]
    assert await _counts(db_async, str(draft["id"])) == (2, 2)


async def test_drafter_cannot_check_own_warning(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    await _require_review(db_async, world)
    draft = await _draft(async_client, world)
    # The owner holds every key; the drafter holds the check key by being owner.
    own = await async_client.post(
        f"{API}/warnings", headers=world.h(world.owner), json=_body()
    )
    assert own.status_code == 201
    refused = await async_client.post(
        f"{API}/warnings/{own.json()['id']}/check",
        headers=world.h(world.owner),
        json={"revision": 1},
    )
    assert refused.status_code == 403, refused.text
    stored = await db_async.get(AviationWarning, own.json()["id"])
    assert stored is not None
    await db_async.refresh(stored)
    assert stored.status == "draft"
    assert draft["status"] == "draft"


async def test_checker_cannot_issue_and_unchecked_cannot_issue(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    await _require_review(db_async, world)
    draft = await _draft(async_client, world)
    url = f"{API}/warnings/{draft['id']}"
    unchecked = await async_client.post(f"{url}/issue", headers=world.h(world.owner))
    assert unchecked.status_code == 409, unchecked.text

    checked = await async_client.post(
        f"{url}/check", headers=world.h(world.owner), json={"revision": 1}
    )
    assert checked.status_code == 200, checked.text
    same = await async_client.post(f"{url}/issue", headers=world.h(world.owner))
    assert same.status_code == 403, same.text
    assert await _counts(db_async, str(draft["id"])) == (0, 0)

    ok = await async_client.post(f"{url}/issue", headers=world.h(world.forecaster))
    assert ok.status_code == 200, ok.text


async def test_illegal_moves_are_conflicts(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    draft = await _draft(async_client, world)
    url = f"{API}/warnings/{draft['id']}"
    cancel_draft = await async_client.post(
        f"{url}/cancel", headers=world.h(world.forecaster)
    )
    assert cancel_draft.status_code == 409
    await async_client.post(
        f"{url}/check", headers=world.h(world.checker), json={"revision": 1}
    )
    again = await async_client.post(
        f"{url}/check", headers=world.h(world.owner), json={"revision": 1}
    )
    assert again.status_code == 409
    edit = await async_client.put(url, headers=world.h(world.forecaster), json=_body())
    assert edit.status_code == 409
    await async_client.post(f"{url}/issue", headers=world.h(world.forecaster))
    reissue = await async_client.post(
        f"{url}/issue", headers=world.h(world.other_forecaster)
    )
    assert reissue.status_code == 409
    await async_client.post(f"{url}/cancel", headers=world.h(world.forecaster))
    recancel = await async_client.post(
        f"{url}/cancel", headers=world.h(world.forecaster)
    )
    assert recancel.status_code == 409
    assert await _counts(db_async, str(draft["id"])) == (2, 2)


async def test_draft_can_be_edited_and_validated(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    draft = await _draft(async_client, world)
    url = f"{API}/warnings/{draft['id']}"
    edited = await async_client.put(
        url, headers=world.h(world.forecaster), json=_body(wind_speed_kt=30)
    )
    assert edited.status_code == 200, edited.text
    assert edited.json()["wind_speed_kt"] == 30
    bad = [
        _body(aerodrome="TG1Y"),
        _body(kind="wind_shear"),
        _body(gust_kt=10, wind_speed_kt=25),
        _body(valid_to=_body()["valid_from"]),
        _body(valid_to=(utc_now() + timedelta(days=3)).isoformat() + "Z"),
    ]
    for payload in bad:
        refused = await async_client.post(
            f"{API}/warnings", headers=world.h(world.forecaster), json=payload
        )
        assert refused.status_code == 422, payload


async def test_wind_shear_warning_uses_its_own_topic_and_numbering(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    start = utc_now() - timedelta(minutes=5)
    shear = await _draft(
        async_client,
        world,
        kind="wind_shear",
        phenomenon="wind_shear",
        runway="10",
        wind_speed_kt=None,
        gust_kt=None,
        wind_direction_deg=None,
        valid_from=start.isoformat() + "Z",
        valid_to=(start + timedelta(hours=1)).isoformat() + "Z",
    )
    ad = await _draft(async_client, world)
    for found in (shear, ad):
        url = f"{API}/warnings/{found['id']}"
        await async_client.post(
            f"{url}/check", headers=world.h(world.checker), json={"revision": 1}
        )
        issued = await async_client.post(
            f"{url}/issue", headers=world.h(world.forecaster)
        )
        assert issued.status_code == 200, issued.text
        assert issued.json()["sequence"] == 1
    event = await db_async.scalar(
        select(outbox.Outbox).where(
            outbox.Outbox.topic.like("event:spy:%"),
            outbox.Outbox.dedupe_key
            == str(
                event_id(
                    "aviationmet.wind_shear_warning_issued", f"{shear['id']}:issue"
                )
            ),
        )
    )
    assert event is not None
    assert event.topic == "event:spy:aviationmet.wind_shear_warning_issued"
    assert "WS WRNG 1" in str(event.payload["data"]["text"])


async def test_list_active_and_expiry(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    live = await _draft(async_client, world)
    other = await _draft(async_client, world)
    for found in (live,):
        url = f"{API}/warnings/{found['id']}"
        await async_client.post(
            f"{url}/check", headers=world.h(world.checker), json={"revision": 1}
        )
        await async_client.post(f"{url}/issue", headers=world.h(world.forecaster))
    active = await async_client.get(
        f"{API}/warnings", headers=world.h(world.owner), params={"active": True}
    )
    assert active.status_code == 200, active.text
    assert [w["id"] for w in active.json()["data"]] == [live["id"]]
    drafts = await async_client.get(
        f"{API}/warnings", headers=world.h(world.owner), params={"status": "draft"}
    )
    assert [w["id"] for w in drafts.json()["data"]] == [other["id"]]

    stored = await db_async.get(AviationWarning, live["id"])
    assert stored is not None
    expired = await service.expire_overdue(db_async, now=utc_now() + timedelta(hours=6))
    await db_async.commit()
    assert expired >= 1
    await db_async.refresh(stored)
    assert stored.status == "expired"
    after = await async_client.get(
        f"{API}/warnings", headers=world.h(world.owner), params={"active": True}
    )
    assert after.json()["data"] == []


async def test_permissions_and_organisation_isolation(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    draft = await _draft(async_client, world)
    url = f"{API}/warnings/{draft['id']}"
    # A plain member holds no aviationmet key.
    assert (
        await async_client.get(f"{API}/warnings", headers=world.h(world.plain))
    ).status_code == 403
    # A checker cannot draft; a forecaster cannot check or read-only users issue.
    assert (
        await async_client.post(
            f"{API}/warnings", headers=world.h(world.checker), json=_body()
        )
    ).status_code == 403
    assert (
        await async_client.post(
            f"{url}/check", headers=world.h(world.forecaster), json={"revision": 1}
        )
    ).status_code == 403
    assert (
        await async_client.post(f"{url}/issue", headers=world.h(world.checker))
    ).status_code == 403

    stranger = await make_user(db_async)
    other_org = await make_org(
        db_async,
        f"Other met {uuid.uuid4().hex[:6]}",
        members=((stranger, MembershipRole.OWNER),),
        apps=("aviationmet",),
    )
    foreign = headers_for(stranger, other_org.id)
    assert (await async_client.get(url, headers=foreign)).status_code == 404
    assert (
        await async_client.post(f"{url}/check", headers=foreign, json={"revision": 1})
    ).status_code == 404
    assert (await async_client.get(f"{API}/warnings", headers=foreign)).json()[
        "data"
    ] == []


async def test_organisation_without_the_entitlement_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    user = await make_user(db_async)
    org = await make_org(
        db_async,
        f"No met {uuid.uuid4().hex[:6]}",
        members=((user, MembershipRole.OWNER),),
    )
    refused = await async_client.get(
        f"{API}/warnings", headers=headers_for(user, org.id)
    )
    assert refused.status_code == 403


@pytest.mark.parametrize(
    "changes",
    [
        {"remarks": "line one\nNNNN"},
        {"remarks": "carriage\rreturn"},
        {"remarks": "nul\x00byte"},
        {"remarks": "ends the message NNNN"},
        {"remarks": "starts one zczc"},
        {"remarks": "tab\there"},
        {"remarks": "semi; colon"},
        {"runway": "10\nCNL AD WRNG 9"},
        {"runway": "NNNN"},
        {"runway": "\x00"},
    ],
)
async def test_free_text_outside_the_aftn_character_set_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession, changes: dict[str, str]
) -> None:
    world = await _world(db_async)
    refused = await async_client.post(
        f"{API}/warnings", headers=world.h(world.forecaster), json=_body(**changes)
    )
    assert refused.status_code == 422, refused.text


async def test_permitted_free_text_and_runway_are_kept(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    made = await async_client.post(
        f"{API}/warnings",
        headers=world.h(world.forecaster),
        json=_body(remarks="Mov NE (slow), 20/30 KM.", runway="10/28L"),
    )
    assert made.status_code == 201, made.text
    assert made.json()["runway"] == "10/28L"


async def test_lowercase_runway_suffix_is_stored_and_rendered_uppercase(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    made = await _draft(
        async_client,
        world,
        kind="wind_shear",
        phenomenon="wind_shear",
        runway="10l",
    )
    assert made["runway"] == "10L"
    url = f"{API}/warnings/{made['id']}"
    checked = await async_client.post(
        f"{url}/check", headers=world.h(world.checker), json={"revision": 1}
    )
    assert checked.status_code == 200, checked.text
    issued = await async_client.post(f"{url}/issue", headers=world.h(world.forecaster))
    assert issued.status_code == 200, issued.text
    assert issued.json()["runway"] == "10L"
    assert "RWY 10L" in issued.json()["text"]


async def test_transmission_log_is_append_only_in_the_database(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    draft = await _draft(async_client, world)
    url = f"{API}/warnings/{draft['id']}"
    await async_client.post(
        f"{url}/check", headers=world.h(world.checker), json={"revision": 1}
    )
    await async_client.post(f"{url}/issue", headers=world.h(world.forecaster))
    for statement in (
        "UPDATE aviationmet.transmission SET result = 'failed' WHERE warning_id = :id",
        "DELETE FROM aviationmet.transmission WHERE warning_id = :id",
        "DELETE FROM aviationmet.warning WHERE id = :id",
    ):
        with pytest.raises(DBAPIError):
            await db_async.execute(text(statement), {"id": draft["id"]})
        await db_async.rollback()
    assert await _counts(db_async, str(draft["id"])) == (1, 1)
