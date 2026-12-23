import asyncio
import uuid
from dataclasses import dataclass
from typing import Any

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.audit.models import AuditEntry
from src.auth.models import User
from src.organisations import service as organisations
from src.organisations.models import Membership, MembershipRole
from tests.factories import make_user
from tests.organisations.support import headers_for, make_org

API = "/api/v1/workorders/org"
ORDER = {"title": "Repair light", "place": "Stand 7"}
ASSET = {"code": "L7", "name": "Lamp", "kind": "Light", "place": "Stand 7"}
TEMPLATE = {
    "title": "Check light",
    "checks": [{"label": "Power isolated", "required": True}],
}
pytestmark = pytest.mark.asyncio


@dataclass
class World:
    org: str
    owner: User
    manager: User
    officer: User
    reporter: User

    def headers(self, user: User | None = None) -> dict[str, str]:
        return headers_for(user or self.manager, self.org)


async def world(db: AsyncSession, client: httpx.AsyncClient) -> World:
    owner, manager, officer, reporter = [await make_user(db) for _ in range(4)]
    org = await make_org(
        db,
        f"Airport {uuid.uuid4().hex[:8]}",
        members=(
            (owner, MembershipRole.OWNER),
            (manager, MembershipRole.MEMBER),
            (officer, MembershipRole.MEMBER),
            (reporter, MembershipRole.ADMIN),
        ),
        apps=("workorders",),
    )
    w = World(org.id, owner, manager, officer, reporter)
    for user, role in (
        (manager, "manager"),
        (officer, "officer"),
        (reporter, "reporter"),
    ):
        member = await db.scalar(
            select(Membership.id).where(
                Membership.organisation_id == org.id, Membership.user_id == user.id
            )
        )
        grant = await client.post(
            f"/api/v1/organisations/org/members/{member}/grants",
            headers=w.headers(owner),
            json={"role_key": f"workorders-{role}"},
        )
        assert grant.status_code == 201, grant.text
    return w


async def create(
    client: httpx.AsyncClient, w: World, path: str, **body: Any
) -> dict[str, Any]:
    res = await client.post(f"{API}/{path}", headers=w.headers(), json=body)
    assert res.status_code == 201, res.text
    data: dict[str, Any] = res.json()
    return data


async def test_explicit_roles_and_entitlement(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    for user in (w.owner, w.reporter):
        assert (
            await async_client.get(f"{API}/orders", headers=w.headers(user))
        ).status_code == 403
    h = w.headers(w.reporter)
    report = await async_client.post(f"{API}/orders", headers=h, json=ORDER)
    assert report.status_code == 201
    assert report.json()["requested_by"] == str(w.reporter.id)
    for field in ("template_id", "asset_id"):
        lookup = await async_client.post(
            f"{API}/orders", headers=h, json={**ORDER, field: "unknown"}
        )
        assert lookup.status_code == 403
    for field in ("assigned_to", "status", "source_id"):
        forged = await async_client.post(
            f"{API}/orders", headers=h, json={**ORDER, field: "closed"}
        )
        assert forged.status_code == 422
    url = f"{API}/orders/{report.json()['id']}"
    assert (
        await async_client.patch(
            url, headers=h, json={"team": "Electrical", "version": 1}
        )
    ).status_code == 403
    assert (
        await async_client.post(f"{url}/close", headers=h, json={"version": 1})
    ).status_code == 403
    await organisations.set_app_enabled(
        db_async, organisation_id=w.org, app_key="workorders", enabled=False
    )
    await db_async.commit()
    assert (await async_client.get(url, headers=w.headers())).status_code == 403


async def test_asset_retirement_history_and_isolation(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    a, b = await world(db_async, async_client), await world(db_async, async_client)
    asset = await create(async_client, a, "assets", **ASSET)
    order = await create(async_client, a, "orders", **ORDER, asset_id=asset["id"])
    assert order["number"].endswith("-0001")
    for path in (f"orders/{order['id']}", f"assets/{asset['id']}"):
        assert (
            await async_client.get(f"{API}/{path}", headers=b.headers())
        ).status_code == 404
    for params in (
        {},
        {"number": order["number"]},
        {"q": "light"},
        {"asset_id": asset["id"]},
    ):
        page = (
            await async_client.get(f"{API}/orders", headers=b.headers(), params=params)
        ).json()
        assert page["count"] == 0
        assert page["data"] == []
    assert (
        await async_client.post(
            f"{API}/orders",
            headers=b.headers(),
            json={**ORDER, "asset_id": asset["id"]},
        )
    ).status_code == 404
    assert (await create(async_client, b, "orders", **ORDER))["number"] == order[
        "number"
    ]
    retired = await async_client.patch(
        f"{API}/assets/{asset['id']}", headers=a.headers(), json={"in_service": False}
    )
    assert retired.status_code == 200
    assert (
        await async_client.post(
            f"{API}/orders",
            headers=a.headers(),
            json={**ORDER, "asset_id": asset["id"]},
        )
    ).status_code == 409
    history = await async_client.get(
        f"{API}/orders", headers=a.headers(), params={"asset_id": asset["id"]}
    )
    assert [item["id"] for item in history.json()["data"]] == [order["id"]]


async def test_lifecycle_lock_audit_and_board(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    template = await create(async_client, w, "templates", **TEMPLATE)
    order = await create(
        async_client,
        w,
        "orders",
        **ORDER,
        template_id=template["id"],
        due_at="2020-01-01T00:00:00Z",
    )
    url = f"{API}/orders/{order['id']}"
    officer = w.headers(w.officer)
    assigned = await async_client.patch(
        url, headers=w.headers(), json={"assigned_to": str(w.officer.id), "version": 1}
    )
    assert assigned.status_code == 200
    params = {
        "mine": "true",
        "late": "true",
        "status": "assigned",
        "q": "LIGHT",
        "size": "1",
    }
    page = await async_client.get(f"{API}/orders", headers=officer, params=params)
    assert page.json()["count"] == 1
    assert (
        await async_client.get(
            f"{API}/orders", headers=officer, params={**params, "page": "2"}
        )
    ).json()["data"] == []
    assert (
        await async_client.post(f"{url}/start", headers=officer, json={"version": 2})
    ).status_code == 200
    assert (
        await async_client.post(f"{url}/complete", headers=officer, json={"version": 3})
    ).status_code == 409
    check = f"{url}/checks/{order['checks'][0]['id']}"
    assert (
        await async_client.patch(
            check, headers=officer, json={"version": 3, "done": True}
        )
    ).status_code == 200
    for version, path, payload in (
        (4, "comments", {"text": "Private detail"}),
        (5, "lines", {"minutes": 20}),
        (6, "lines", {"part": "Lamp", "quantity": 2}),
    ):
        res = await async_client.post(
            f"{url}/{path}", headers=officer, json={"version": version, **payload}
        )
        assert res.status_code == 200, res.text
    assert (
        await async_client.post(f"{url}/complete", headers=officer, json={"version": 7})
    ).status_code == 200
    assert (
        await async_client.post(f"{url}/close", headers=officer, json={"version": 8})
    ).status_code == 403
    closed = await async_client.post(
        f"{url}/close", headers=w.headers(), json={"version": 8}
    )
    assert closed.json()["status"] == "closed"
    assert len(closed.json()["lines"]) == 3
    assert (
        await async_client.post(
            f"{url}/comments", headers=officer, json={"version": 9, "text": "Locked"}
        )
    ).status_code == 409
    assert (
        await async_client.patch(
            check, headers=officer, json={"version": 9, "done": False}
        )
    ).status_code == 409
    assert (
        await async_client.post(f"{url}/reopen", headers=officer, json={"version": 9})
    ).status_code == 403
    reopened = await async_client.post(
        f"{url}/reopen", headers=w.headers(), json={"version": 9}
    )
    assert reopened.json()["status"] == "open"
    entries = (
        await db_async.scalars(
            select(AuditEntry).where(
                AuditEntry.entity_id == w.org,
                AuditEntry.record_type.startswith("work_order"),
            )
        )
    ).all()
    assert any(
        e.actor_user_id == w.manager.id
        and any(
            c["field"] == "status" and c["old"] == "closed" and c["new"] == "open"
            for c in e.changes
        )
        for e in entries
    )
    for value in (
        "Private detail",
        "Power isolated",
        "Lamp",
        "Repair light",
        "Stand 7",
    ):
        assert value not in str([e.changes for e in entries])


async def test_concurrent_writers_cannot_overwrite(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    order = await create(async_client, w, "orders", **ORDER)
    results = await asyncio.gather(
        *(
            async_client.post(
                f"{API}/orders/{order['id']}/comments",
                headers=w.headers(user),
                json={"version": 1, "text": "Inspect"},
            )
            for user in (w.manager, w.officer)
        )
    )
    assert sorted(r.status_code for r in results) == [200, 409]
    saved = (
        await async_client.get(f"{API}/orders/{order['id']}", headers=w.headers())
    ).json()
    assert saved["version"] == 2
    assert len(saved["lines"]) == 1


async def test_label_code_is_local_and_stable(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    a, b = await world(db_async, async_client), await world(db_async, async_client)
    first = await create(async_client, a, "assets", **ASSET)
    url = f"{API}/assets/by-code/l7"
    assert (await async_client.get(url, headers=b.headers())).status_code == 404
    assert (
        await async_client.get(url, headers=a.headers(a.reporter))
    ).status_code == 403
    other = await create(async_client, b, "assets", **{**ASSET, "code": "l7"})
    for tenant, asset in ((a, first), (b, other)):
        found = await async_client.get(url, headers=tenant.headers(tenant.officer))
        assert found.json()["id"] == asset["id"]
        assert found.json()["code"] == "L7"
    duplicate = await async_client.post(
        f"{API}/assets", headers=a.headers(), json=ASSET
    )
    assert duplicate.status_code == 409
    page = await async_client.get(
        f"{API}/assets", headers=a.headers(), params={"q": "L7"}
    )
    assert page.json()["count"] == 1


async def test_foreign_assignee_template_and_invalid_lines_are_refused(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    a, b = await world(db_async, async_client), await world(db_async, async_client)
    template = await create(async_client, b, "templates", **TEMPLATE)
    wrong = await async_client.post(
        f"{API}/orders",
        headers=a.headers(),
        json={**ORDER, "template_id": template["id"]},
    )
    assert wrong.status_code == 404
    order = await create(async_client, a, "orders", **ORDER)
    url = f"{API}/orders/{order['id']}"
    foreign = await async_client.patch(
        url, headers=a.headers(), json={"version": 1, "assigned_to": str(b.officer.id)}
    )
    assert foreign.status_code == 404
    for line in (
        {"minutes": 0},
        {"part": "Bulb"},
        {"minutes": 5, "part": "Bulb", "quantity": 1},
        {"text": "Comment"},
    ):
        res = await async_client.post(
            f"{url}/lines", headers=a.headers(), json={"version": 1, **line}
        )
        assert res.status_code == 422
    assert (await async_client.get(url, headers=a.headers())).json()["version"] == 1


async def test_only_completed_work_order_photos_from_this_organisation(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from src.storage import service as storage
    from tests.incidents.test_attachments_and_links import _upload
    from tests.storage.test_uploads import FakeStore

    monkeypatch.setattr(storage, "storage_service", FakeStore())
    a, b = await world(db_async, async_client), await world(db_async, async_client)
    order = await create(async_client, a, "orders", **ORDER)
    url = f"{API}/orders/{order['id']}/attachments"
    for tenant, purpose, complete, expected in (
        (b, "workorder-photo", True, 422),
        (a, "incident-photo", True, 422),
        (a, "workorder-photo", False, 422),
        (a, "workorder-photo", True, 200),
    ):
        file_id = await _upload(
            db_async,
            tenant.org,
            tenant.manager,
            app="workorders",
            purpose=purpose,
            complete=complete,
        )
        res = await async_client.post(
            url, headers=a.headers(), json={"version": 1, "file_id": str(file_id)}
        )
        assert res.status_code == expected
    assert res.json()["lines"][0]["file_id"] == str(file_id)
    repeat = await async_client.post(
        url, headers=a.headers(), json={"version": 2, "file_id": str(file_id)}
    )
    assert repeat.status_code == 409
    read = f"/api/v1/storage/files/{file_id}"
    for headers in (b.headers(), a.headers(a.owner), a.headers(a.reporter)):
        assert (await async_client.get(read, headers=headers)).status_code == 404
    assert (
        await async_client.get(read, headers=a.headers(a.officer))
    ).status_code == 200


async def test_administration_only_delegates_to_others(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    w = await world(db_async, async_client)
    owner_id = await db_async.scalar(
        select(Membership.id).where(
            Membership.organisation_id == w.org, Membership.user_id == w.owner.id
        )
    )
    url = f"/api/v1/organisations/org/members/{owner_id}/grants"
    for user in (w.owner, w.manager):
        res = await async_client.post(
            url, headers=w.headers(user), json={"role_key": "workorders-manager"}
        )
        assert res.status_code == 403
    assert (
        await async_client.post(f"{API}/orders", headers=w.headers(w.owner), json=ORDER)
    ).status_code == 403
