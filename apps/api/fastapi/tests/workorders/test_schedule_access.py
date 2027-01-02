"""Schedule permissions, audit entries and response compatibility."""

from typing import Any

import httpx
import pytest
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.organisations import role_bundles
from src.workorders import schemas
from tests.workorders.test_routes import API, ASSET, create, world
from tests.workorders.test_schedules import URL, setup_schedule

EDIT = "workorders.schedules.update"
END = "workorders.schedules.end"


def test_only_the_same_built_in_roles_can_end() -> None:
    for key in (EDIT, END):
        holders = {
            role for role, keys in role_bundles.ROLE_BUNDLES.items() if key in keys
        }
        assert holders == {"workorders-manager"}


@pytest.mark.parametrize("held", [EDIT, END])
async def test_schedule_action_requires_its_own_key(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
    held: str,
) -> None:
    w = await world(db_async, async_client)
    row = await setup_schedule(async_client, w)
    url = f"{URL}/{row['id']}"
    # Give the existing officer membership exactly one of the two actions.
    bundles = dict(role_bundles.ROLE_BUNDLES)
    bundles["workorders-officer"] |= {held}
    monkeypatch.setattr(role_bundles, "ROLE_BUNDLES", bundles)
    headers = w.headers(w.officer)
    for body, needed in [
        ({"active": False}, EDIT),
        ({"place": "Room B"}, EDIT),
        ({"ended": True}, END),
    ]:
        result = await async_client.patch(url, headers=headers, json=body)
        assert result.status_code == (200 if held == needed else 403), result.text
    saved = (await async_client.get(url, headers=headers)).json()
    assert saved["ended"] == (held == END)
    assert saved["active"] is False
    assert saved["place"] == ("Room B" if held == EDIT else "Hall")
    assert saved["version"] == (3 if held == EDIT else 2)


async def test_edit_and_end_name_the_actor_and_changes(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    row = await setup_schedule(async_client, w)
    url = f"{URL}/{row['id']}"
    for user, body in [
        (w.manager, {"every": 2, "place": "Room B", "version": 1}),
        (w.owner, {"ended": True, "version": 2}),
    ]:
        result = await async_client.patch(url, headers=w.headers(user), json=body)
        assert result.status_code == 200, result.text

    entries = list(
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.entity_type == "platform_organisation",
                AuditEntry.entity_id == w.org,
                AuditEntry.organisation_id == w.org,
                AuditEntry.record_type == "work_order_schedule",
                AuditEntry.record_id == row["id"],
                AuditEntry.action == "update",
            )
        )
    )
    assert len(entries) == 2
    changes = {
        entry.actor_user_id: {
            item["field"]: (item["old"], item["new"]) for item in entry.changes
        }
        for entry in entries
    }
    assert changes[w.manager.id]["every"] == (1, 2)
    assert changes[w.manager.id]["version"] == (1, 2)
    assert "place" not in changes[w.manager.id]
    assert changes[w.owner.id] == {
        "active": (True, False),
        "ended": (False, True),
        "version": (2, 3),
    }


async def test_public_records_accept_future_fields_and_require_current_state(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    asset = await create(async_client, w, "assets", **ASSET)
    schedule = await setup_schedule(async_client, w)

    def check(
        model: type[schemas.WorkOrderInput], row: dict[str, Any], *required: str
    ) -> None:
        view = model.model_validate({**row, "future_field": "extra"})
        assert "future_field" not in view.model_dump()
        for field in required:
            with pytest.raises(ValidationError):
                model.model_validate({k: v for k, v in row.items() if k != field})

    check(schemas.WorkOrderAssetPublic, asset, "version")
    check(schemas.WorkOrderSchedulePublic, schedule, "version", "ended")
    invalid = await async_client.patch(
        f"{API}/assets/{asset['id']}", headers=w.headers(), json={"future_field": True}
    )
    assert invalid.status_code == 422
