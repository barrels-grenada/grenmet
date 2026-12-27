"""Only the drafter edits a draft (so a check stays independent); bundles are grantable."""

from types import MappingProxyType

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.aviationmet.models import AviationWarning
from src.organisations import role_bundles
from src.organisations.models import Membership
from src.organisations.role_bundles import ROLE_BUNDLES
from tests.aviationmet import test_taf
from tests.aviationmet.test_warning_routes import (
    API,
    World,
    _body,
    _draft,
    _grant,
    _world,
)
from tests.organisations.support import headers_for

pytestmark = pytest.mark.asyncio


async def test_someone_else_cannot_rewrite_a_draft_and_check_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    draft = await _draft(async_client, world)  # drafted by the forecaster
    url = f"{API}/warnings/{draft['id']}"
    rewritten = await async_client.put(
        url, headers=world.h(world.owner), json=_body(wind_speed_kt=35)
    )
    assert rewritten.status_code == 403, rewritten.text
    stored = await db_async.scalar(
        select(AviationWarning).where(AviationWarning.id == draft["id"])
    )
    assert stored is not None
    await db_async.refresh(stored)
    assert stored.wind_speed_kt == 25
    assert stored.status == "draft"
    # The drafter still edits, and an independent checker still checks.
    own = await async_client.put(
        url, headers=world.h(world.forecaster), json=_body(wind_speed_kt=30)
    )
    assert own.status_code == 200, own.text
    checked = await async_client.post(
        f"{url}/check", headers=world.h(world.checker), json={"revision": 2}
    )
    assert checked.status_code == 200, checked.text


async def test_an_owner_can_grant_the_aviation_met_bundles(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    target = await db_async.scalar(
        select(Membership).where(
            Membership.organisation_id == world.org_id,
            Membership.user_id == world.plain.id,
        )
    )
    assert target is not None
    for role_key in ("aviationmet-forecaster", "aviationmet-checker"):
        granted = await async_client.post(
            f"/api/v1/organisations/org/members/{target.id}/grants",
            json={"role_key": role_key},
            headers=headers_for(world.owner, world.org_id),
        )
        assert granted.status_code in {200, 201}, granted.text


async def test_a_check_is_bound_to_the_revision_the_checker_read(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    draft = await _draft(async_client, world)
    assert draft["revision"] == 1
    url = f"{API}/warnings/{draft['id']}"
    # The drafter edits after the checker read revision 1.
    edited = await async_client.put(
        url, headers=world.h(world.forecaster), json=_body(wind_speed_kt=30)
    )
    assert edited.json()["revision"] == 2
    stale = await async_client.post(
        f"{url}/check", headers=world.h(world.checker), json={"revision": 1}
    )
    assert stale.status_code == 409, stale.text
    stored = await db_async.scalar(
        select(AviationWarning).where(AviationWarning.id == draft["id"])
    )
    assert stored is not None
    await db_async.refresh(stored)
    assert stored.status == "draft"
    assert stored.checked_by is None
    fresh = await async_client.post(
        f"{url}/check", headers=world.h(world.checker), json={"revision": 2}
    )
    assert fresh.status_code == 200, fresh.text
    missing = await async_client.post(f"{url}/check", headers=world.h(world.owner))
    assert missing.status_code == 422


async def test_cancel_needs_its_own_key(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        role_bundles,
        "ROLE_BUNDLES",
        MappingProxyType(
            {
                **role_bundles.ROLE_BUNDLES,
                "test-issue-only": frozenset(
                    {"aviationmet.warnings.read", "aviationmet.warnings.issue"}
                ),
                "test-cancel-only": frozenset(
                    {"aviationmet.warnings.read", "aviationmet.warnings.cancel"}
                ),
            }
        ),
    )
    world = await _world(db_async)
    await _grant(db_async, world.org_id, world.plain, "test-issue-only")
    await _grant(db_async, world.org_id, world.checker, "test-cancel-only")

    draft = await _draft(async_client, world)
    url = f"{API}/warnings/{draft['id']}"
    await async_client.post(
        f"{url}/check", headers=world.h(world.checker), json={"revision": 1}
    )
    issued = await async_client.post(f"{url}/issue", headers=world.h(world.forecaster))
    assert issued.status_code == 200, issued.text

    refused = await async_client.post(f"{url}/cancel", headers=world.h(world.plain))
    assert refused.status_code == 403, refused.text
    cancelled = await async_client.post(f"{url}/cancel", headers=world.h(world.checker))
    assert cancelled.status_code == 200, cancelled.text
    assert cancelled.json()["status"] == "cancelled"


async def test_default_forecaster_issues_and_cancels(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    draft = await _draft(async_client, world)
    url = f"{API}/warnings/{draft['id']}"
    await async_client.post(
        f"{url}/check", headers=world.h(world.checker), json={"revision": 1}
    )
    for step in ("issue", "cancel"):
        done = await async_client.post(
            f"{url}/{step}", headers=world.h(world.forecaster)
        )
        assert done.status_code == 200, done.text


def test_every_bundle_that_can_issue_can_cancel() -> None:
    holders = [k for k, v in ROLE_BUNDLES.items() if "aviationmet.warnings.issue" in v]
    assert holders
    for key in holders:
        assert "aviationmet.warnings.cancel" in ROLE_BUNDLES[key], key


def test_every_bundle_that_can_issue_can_amend() -> None:
    holders = [k for k, v in ROLE_BUNDLES.items() if "aviationmet.warnings.issue" in v]
    assert holders
    for key in holders:
        assert "aviationmet.warnings.amend" in ROLE_BUNDLES[key], key


async def _named_world(db: AsyncSession) -> World:
    world = await _world(db)
    world.forecaster.first_name, world.forecaster.last_name = "Jo", "Alder"
    world.checker.first_name, world.checker.last_name = "Sam", "Birch"
    await db.commit()
    return world


async def test_a_warning_names_who_drafted_checked_issued_and_cancelled_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _named_world(db_async)
    draft = await _draft(async_client, world)
    assert draft["drafted_by_name"] == "Jo Alder"
    assert draft["checked_by_name"] is None
    url = f"{API}/warnings/{draft['id']}"
    await async_client.post(
        f"{url}/check", headers=world.h(world.checker), json={"revision": 1}
    )
    await async_client.post(f"{url}/issue", headers=world.h(world.forecaster))
    cancelled = await async_client.post(
        f"{url}/cancel", headers=world.h(world.forecaster), json={"reason": "Over"}
    )
    assert cancelled.status_code == 200, cancelled.text
    listed = await async_client.get(
        f"{API}/warnings", headers=world.h(world.forecaster)
    )
    for shown in (cancelled.json(), listed.json()["data"][0]):
        assert [
            shown[f"{column}_by_name"]
            for column in ("drafted", "checked", "issued", "cancelled")
        ] == ["Jo Alder", "Sam Birch", "Jo Alder", "Jo Alder"]


async def test_a_taf_names_who_drafted_checked_and_issued_it(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _named_world(db_async)
    taf_id = await test_taf._issued(async_client, world)
    read = await async_client.get(
        f"{test_taf.TAFS}/{taf_id}", headers=world.h(world.checker)
    )
    listed = await async_client.get(test_taf.TAFS, headers=world.h(world.checker))
    for shown in (read.json(), listed.json()["data"][0]):
        assert [
            shown[f"{column}_by_name"] for column in ("drafted", "checked", "issued")
        ] == ["Jo Alder", "Sam Birch", "Jo Alder"]
