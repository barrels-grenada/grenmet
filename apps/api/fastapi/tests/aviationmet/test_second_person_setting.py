"""The second-person rule is an organisation setting, default off (#4115)."""

from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.aviationmet.models import AviationWarning, Taf
from src.organisations.role_bundles import ROLE_BUNDLES
from tests.aviationmet.test_taf import TAFS
from tests.aviationmet.test_taf import _body as _taf_body
from tests.aviationmet.test_warning_routes import API, World, _body, _world

SETTINGS = f"{API}/settings"
KEY = "aviationmet.settings.manage"

pytestmark = pytest.mark.asyncio


async def _set(
    client: httpx.AsyncClient, world: World, value: bool, user: Any = None
) -> httpx.Response:
    return await client.put(
        SETTINGS,
        headers=world.h(user or world.owner),
        json={"require_second_person": value},
    )


async def test_default_is_off(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    shown = await async_client.get(SETTINGS, headers=world.h(world.forecaster))
    assert shown.status_code == 200, shown.text
    assert shown.json()["require_second_person"] is False


async def _self_check_then_issue(
    client: httpx.AsyncClient, world: World, base: str, body: dict[str, object]
) -> tuple[str, httpx.Response]:
    """The owner drafts and checks their own item (setting off), then tries to issue."""
    headers = world.h(world.owner)
    made = await client.post(base, headers=headers, json=body)
    assert made.status_code == 201, made.text
    url = f"{base}/{made.json()['id']}"
    checked = await client.post(f"{url}/check", headers=headers, json={"revision": 1})
    assert checked.status_code == 200, checked.text
    return url, await client.post(f"{url}/issue", headers=headers)


async def test_warning_self_issue_is_refused_cleanly_while_the_constraint_stands(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    url, issued = await _self_check_then_issue(
        async_client, world, f"{API}/warnings", _body()
    )
    # The two_person constraint stays until the contract migration: 409, not 500.
    assert issued.status_code == 409, issued.text
    assert "follow-up" in issued.json()["detail"]
    row = await db_async.scalar(
        select(AviationWarning).where(AviationWarning.id == url.rsplit("/", 1)[1])
    )
    assert row is not None
    assert row.drafted_by == row.checked_by == world.owner.id
    assert row.issued_by is None
    # A different issuer succeeds on the same warning.
    other = await async_client.post(f"{url}/issue", headers=world.h(world.forecaster))
    assert other.status_code == 200, other.text
    assert other.json()["issued_by"] == str(world.forecaster.id)


async def test_taf_self_issue_is_refused_cleanly_while_the_constraint_stands(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    url, issued = await _self_check_then_issue(async_client, world, TAFS, _taf_body())
    assert issued.status_code == 409, issued.text
    assert "follow-up" in issued.json()["detail"]
    row = await db_async.scalar(select(Taf).where(Taf.id == url.rsplit("/", 1)[1]))
    assert row is not None
    assert row.drafted_by == row.checked_by == world.owner.id
    assert row.issued_by is None
    other = await async_client.post(f"{url}/issue", headers=world.h(world.forecaster))
    assert other.status_code == 200, other.text
    assert other.json()["issued_by"] == str(world.forecaster.id)


async def test_when_on_the_two_person_rule_holds(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    assert (await _set(async_client, world, True)).status_code == 200
    headers = world.h(world.owner)
    made = await async_client.post(TAFS, headers=headers, json=_taf_body())
    url = f"{TAFS}/{made.json()['id']}"
    refused = await async_client.post(
        f"{url}/check", headers=headers, json={"revision": 1}
    )
    assert refused.status_code == 403, refused.text
    warning = await async_client.post(f"{API}/warnings", headers=headers, json=_body())
    wrefused = await async_client.post(
        f"{API}/warnings/{warning.json()['id']}/check",
        headers=headers,
        json={"revision": 1},
    )
    assert wrefused.status_code == 403, wrefused.text
    # Turning it off again lifts the refusal.
    assert (await _set(async_client, world, False)).status_code == 200
    again = await async_client.post(
        f"{url}/check", headers=headers, json={"revision": 1}
    )
    assert again.status_code == 200, again.text


async def test_the_setting_is_per_organisation(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    other = await _world(db_async)
    assert (await _set(async_client, world, True)).status_code == 200
    shown = await async_client.get(SETTINGS, headers=other.h(other.forecaster))
    assert shown.json()["require_second_person"] is False


async def test_changing_it_needs_its_own_key(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    for user in (world.forecaster, world.checker):
        refused = await _set(async_client, world, True, user)
        assert refused.status_code == 403, refused.text
    for role, bundle in ROLE_BUNDLES.items():
        assert KEY not in bundle, role
    assert (await _set(async_client, world, True)).status_code == 200
    shown = await async_client.get(SETTINGS, headers=world.h(world.checker))
    assert shown.json()["require_second_person"] is True
    assert shown.json()["updated_by"] == str(world.owner.id)


async def test_a_change_is_in_the_organisation_history(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    other = await _world(db_async)
    assert (await _set(async_client, world, True)).status_code == 200
    assert (await _set(async_client, world, False)).status_code == 200
    entries = list(
        (
            await db_async.scalars(
                select(AuditEntry)
                .where(
                    AuditEntry.entity_type == "platform_organisation",
                    AuditEntry.entity_id == world.org_id,
                    AuditEntry.record_type == "aviationmet_settings",
                )
                .order_by(AuditEntry.created_at)
                .execution_options(populate_existing=True)
            )
        ).all()
    )
    assert len(entries) >= 2
    assert all(entry.actor_user_id == world.owner.id for entry in entries)
    untouched = await db_async.scalar(
        select(AuditEntry.id).where(
            AuditEntry.entity_id == other.org_id,
            AuditEntry.record_type == "aviationmet_settings",
        )
    )
    assert untouched is None
