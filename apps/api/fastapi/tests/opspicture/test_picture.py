"""Ops picture: events feed the summary table, one org-zone call reads it (#2887)."""

import uuid
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src import integration_events, outbox
from src.auth.models import User
from src.aviationmet.events import WarningEvent
from src.aviationmet.register import EVENT_NAMES, PUBLISHER
from src.integration_events import IntegrationEvent
from src.opspicture import handlers
from src.opspicture.models import PictureItem
from src.opspicture.register import DOMAIN
from src.organisations.models import MembershipRole
from src.utils.datetime import utc_now
from tests.aviationmet.test_warning_routes import _grant
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

URL = "/api/v1/opspicture/org/picture"

pytestmark = pytest.mark.asyncio


def _event(
    name: str,
    organisation_id: str | None,
    warning_id: str,
    *,
    hours: int = 4,
    supersedes_id: str | None = None,
) -> IntegrationEvent:
    return IntegrationEvent(
        id=uuid.uuid4(),
        name=name,
        version=1,
        publisher=PUBLISHER,
        organisation_id=organisation_id,
        occurred_at=utc_now(),
        data=WarningEvent(
            warning_id=warning_id,
            kind="aerodrome",
            aerodrome="TGPY",
            phenomenon="heavy_rain",
            valid_from=utc_now() - timedelta(hours=1),
            valid_to=utc_now() + timedelta(hours=hours),
            supersedes_id=supersedes_id,
        ),
    )


async def _items(db: AsyncSession, organisation_id: str) -> list[PictureItem]:
    found = await db.scalars(
        select(PictureItem)
        .where(PictureItem.organisation_id == organisation_id)
        .execution_options(populate_existing=True)
    )
    return list(found)


async def _org(db: AsyncSession, *apps: str) -> tuple[str, User, User, User]:
    owner, reader, plain = [await make_user(db) for _ in range(3)]
    org = await make_org(
        db,
        f"Ops {uuid.uuid4().hex[:6]}",
        members=(
            (owner, MembershipRole.OWNER),
            (reader, MembershipRole.MEMBER),
            (plain, MembershipRole.MEMBER),
        ),
        apps=apps,
    )
    await _grant(db, org.id, reader, "opspicture-reader")
    return org.id, owner, reader, plain


# --- Handlers -------------------------------------------------------------------


async def test_the_manifest_follows_every_declared_warning_event() -> None:
    warnings = [
        c for c in DOMAIN.consumes if c.handler.endswith(":on_aviationmet_warning")
    ]
    assert {c.event for c in warnings} == set(EVENT_NAMES.values())
    assert {c.handler for c in DOMAIN.consumes} == {
        "src.opspicture.handlers:on_aviationmet_warning",
        "src.opspicture.handlers:on_incident",
        "src.opspicture.handlers:on_checklist",
        "src.opspicture.handlers:on_opslog_entry",
    }


@pytest.mark.parametrize("kind", ["aerodrome", "wind_shear"])
async def test_issue_adds_and_cancel_or_expiry_ends_one_item(
    db_async: AsyncSession, kind: str
) -> None:
    org = (await _org(db_async, "opspicture", "aviationmet"))[0]
    for step, active in (("cancel", False), ("expire", False)):
        warning = f"w-{kind}-{step}"
        issue = _event(EVENT_NAMES[(kind, "issue")], org, warning)
        # The same event twice changes nothing the second time.
        for _ in range(2):
            await handlers.on_aviationmet_warning(db_async, issue)
            await db_async.commit()
        rows = [r for r in await _items(db_async, org) if r.source_id == warning]
        assert [r.active for r in rows] == [True]
        end = _event(EVENT_NAMES[(kind, step)], org, warning)
        for _ in range(2):
            await handlers.on_aviationmet_warning(db_async, end)
            await db_async.commit()
        rows = [r for r in await _items(db_async, org) if r.source_id == warning]
        assert [r.active for r in rows] == [active]


async def test_an_issue_repeated_changes_nothing(db_async: AsyncSession) -> None:
    org = (await _org(db_async, "opspicture", "aviationmet"))[0]
    event = _event(EVENT_NAMES[("aerodrome", "issue")], org, "w1")
    for _ in range(2):
        await handlers.on_aviationmet_warning(db_async, event)
        await db_async.commit()
    rows = await _items(db_async, org)
    assert len(rows) == 1
    assert rows[0].active is True
    assert rows[0].title == "Aerodrome warning TGPY: heavy rain"


async def test_an_amendment_adds_its_item_and_ends_the_one_it_replaces(
    db_async: AsyncSession,
) -> None:
    org = (await _org(db_async, "opspicture", "aviationmet"))[0]
    issue = _event(EVENT_NAMES[("aerodrome", "issue")], org, "w1")
    amend = _event(EVENT_NAMES[("aerodrome", "amend")], org, "w2", supersedes_id="w1")
    for event in (issue, amend, amend):
        await handlers.on_aviationmet_warning(db_async, event)
        await db_async.commit()
    rows = {r.source_id: r.active for r in await _items(db_async, org)}
    assert rows == {"w1": False, "w2": True}


async def test_an_amendment_before_the_issue_it_replaces_keeps_that_ended(
    db_async: AsyncSession,
) -> None:
    org = (await _org(db_async, "opspicture", "aviationmet"))[0]
    amend = _event(EVENT_NAMES[("aerodrome", "amend")], org, "w2", supersedes_id="w1")
    await handlers.on_aviationmet_warning(db_async, amend)
    await handlers.on_aviationmet_warning(
        db_async, _event(EVENT_NAMES[("aerodrome", "issue")], org, "w1")
    )
    await db_async.commit()
    rows = {r.source_id: r.active for r in await _items(db_async, org)}
    assert rows == {"w1": False, "w2": True}


async def test_an_end_that_arrives_before_its_issue_keeps_the_item_ended(
    db_async: AsyncSession,
) -> None:
    org = (await _org(db_async, "opspicture", "aviationmet"))[0]
    await handlers.on_aviationmet_warning(
        db_async, _event(EVENT_NAMES[("aerodrome", "cancel")], org, "w1")
    )
    await handlers.on_aviationmet_warning(
        db_async, _event(EVENT_NAMES[("aerodrome", "issue")], org, "w1")
    )
    await db_async.commit()
    assert [r.active for r in await _items(db_async, org)] == [False]


@pytest.mark.parametrize(
    "name",
    [
        "aviationmet.aerodrome_warning_superseded",
        "aviationmet.something_new_happened",
        "wxwatch.warning_issued",
    ],
)
async def test_an_unknown_event_is_ignored_safely(
    db_async: AsyncSession, name: str
) -> None:
    org = (await _org(db_async, "opspicture", "aviationmet"))[0]
    await handlers.on_aviationmet_warning(db_async, _event(name, org, "w1"))
    await db_async.commit()
    assert await _items(db_async, org) == []


async def test_an_event_without_an_organisation_is_ignored(
    db_async: AsyncSession,
) -> None:
    event = _event(EVENT_NAMES[("aerodrome", "issue")], None, "w-none")
    await handlers.on_aviationmet_warning(db_async, event)
    await db_async.commit()
    count = await db_async.scalar(
        select(func.count())
        .select_from(PictureItem)
        .where(PictureItem.source_id == "w-none")
    )
    assert count == 0


async def test_a_published_event_reaches_the_table_through_the_outbox(
    db_async: AsyncSession,
) -> None:
    org = (await _org(db_async, "opspicture", "aviationmet"))[0]
    integration_events.install()
    name = EVENT_NAMES[("aerodrome", "issue")]
    event = _event(name, org, "w-bus")
    await integration_events.publish(
        db_async,
        publisher=PUBLISHER,
        event=name,
        data=event.data,
        key="w-bus:issue",
        organisation_id=org,
    )
    await db_async.commit()
    assert await outbox.drain(db_async, only_topics={f"event:opspicture:{name}"}) == 1
    assert [r.source_id for r in await _items(db_async, org)] == ["w-bus"]


# --- Route ----------------------------------------------------------------------


async def _add(db: AsyncSession, org: str, warning: str, *, hours: int = 4) -> None:
    await handlers.on_aviationmet_warning(
        db, _event(EVENT_NAMES[("aerodrome", "issue")], org, warning, hours=hours)
    )
    await db.commit()


async def test_a_reader_gets_the_active_warnings_in_one_call(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    org, _, reader, _ = await _org(db_async, "opspicture", "aviationmet")
    await _add(db_async, org, "live")
    await _add(db_async, org, "lapsed", hours=-1)
    await handlers.on_aviationmet_warning(
        db_async, _event(EVENT_NAMES[("aerodrome", "cancel")], org, "gone")
    )
    await db_async.commit()
    response = await async_client.get(URL, headers=headers_for(reader, org))
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["organisation_id"] == org
    section = {s["key"]: s for s in body["sections"]}["aviationmet"]
    assert section["enabled"] is True
    assert [i["id"] for i in section["items"]] == ["live"]
    assert section["items"][0]["title"] == "Aerodrome warning TGPY: heavy rain"


async def test_owners_read_and_a_member_without_the_key_does_not(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    org, owner, _, plain = await _org(db_async, "opspicture", "aviationmet")
    owned = await async_client.get(URL, headers=headers_for(owner, org))
    assert owned.status_code == 200, owned.text
    refused = await async_client.get(URL, headers=headers_for(plain, org))
    assert refused.status_code == 403, refused.text


async def test_an_organisation_without_the_product_is_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    org, owner, _, _ = await _org(db_async, "aviationmet")
    response = await async_client.get(URL, headers=headers_for(owner, org))
    assert response.status_code == 403, response.text


async def test_a_switched_off_module_leaves_its_section_empty(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    org, owner, _, _ = await _org(db_async, "opspicture")
    await _add(db_async, org, "stale")
    response = await async_client.get(URL, headers=headers_for(owner, org))
    assert response.status_code == 200, response.text
    assert response.json()["sections"] == [
        {"key": "aviationmet", "enabled": False, "items": []},
        {"key": "incidents", "enabled": False, "items": []},
        {"key": "opslog", "enabled": False, "items": []},
    ]


async def test_another_organisations_items_never_appear(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    mine, owner, _, _ = await _org(db_async, "opspicture", "aviationmet")
    other = (await _org(db_async, "opspicture", "aviationmet"))[0]
    await _add(db_async, other, "theirs")
    await _add(db_async, mine, "mine")
    response = await async_client.get(URL, headers=headers_for(owner, mine))
    sections = {s["key"]: s for s in response.json()["sections"]}
    ids = [i["id"] for i in sections["aviationmet"]["items"]]
    assert ids == ["mine"]


@pytest.mark.no_db_reset
async def test_it_is_refused_without_a_session(
    async_client: httpx.AsyncClient,
) -> None:
    assert (await async_client.get(URL)).status_code == 401


async def test_a_member_of_one_organisation_is_refused_with_anothers_header(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    _, owner, _, _ = await _org(db_async, "opspicture", "aviationmet")
    other = (await _org(db_async, "opspicture", "aviationmet"))[0]
    await _add(db_async, other, "theirs")
    response = await async_client.get(URL, headers=headers_for(owner, other))
    assert response.status_code in {403, 404}, response.text
    assert "theirs" not in response.text


def test_opspicture_read_stays_a_member_key_not_an_api_key_scope() -> None:
    from src.organisations import api_key_scopes, entitlements, grants

    assert "opspicture" in entitlements.NO_API_KEY_PRODUCTS
    assert "opspicture.read" not in api_key_scopes.declared_scopes()
    assert grants.is_product_key("opspicture.read")


async def test_one_section_off_leaves_only_that_section_empty(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    """Rows stored for a switched-off product stay hidden; the others still read."""
    org, owner, _, _ = await _org(db_async, "opspicture", "aviationmet")
    await _add(db_async, org, "live")
    db_async.add(
        PictureItem(
            organisation_id=org,
            section="incidents",
            source_id="inc-1",
            title="Runway incursion",
            severity="warning",
            occurred_at=utc_now(),
            valid_until=None,
            active=True,
        )
    )
    await db_async.commit()
    response = await async_client.get(URL, headers=headers_for(owner, org))
    assert response.status_code == 200, response.text
    sections = {s["key"]: s for s in response.json()["sections"]}
    assert [i["id"] for i in sections["aviationmet"]["items"]] == ["live"]
    assert sections["aviationmet"]["enabled"] is True
    assert sections["incidents"] == {"key": "incidents", "enabled": False, "items": []}
    assert sections["opslog"] == {"key": "opslog", "enabled": False, "items": []}
