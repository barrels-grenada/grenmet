"""Invented purchasing desks. Every HTTP request opens its own database session."""

import asyncio
from collections.abc import Collection
from dataclasses import dataclass
from datetime import timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from cryptography.fernet import Fernet
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth import shown_names
from src.auth.config import auth_settings
from src.auth.models import RoleAssignmentScope
from src.config import settings as app_settings
from src.feature_flags import service as flags
from src.feature_flags.models import FeatureFlag
from src.feature_flags.releases import PURCHASE_ORDERS
from src.organisations import service
from src.organisations.models import (
    Membership,
    MembershipGrant,
    MembershipRole,
    MembershipStatus,
    new_grant_id,
)
from src.staff.models import EmploymentRecord, Organisation
from src.stores import models as m
from src.stores import purchases
from src.stores.exceptions import StoresStateError
from src.utils.datetime import utc_now
from src.workorders.models import WorkOrderAsset
from tests.auth.test_step_up import Admin, make_admin
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
)
from tests.stores.test_budget_request_deletion import _delete
from tests.utils.lock_waits import wait_until_blocked

pytestmark = pytest.mark.real_step_up
API = "/api/v1/stores/org/purchase-orders"
DEPT = "dept_moonbeams"
THRESHOLD = 731


@dataclass
class Pilot:
    client: httpx.AsyncClient
    db: AsyncSession
    admin: Admin
    maker: Admin
    requester: Admin
    primary: Admin
    backup: Admin
    last: Admin
    asset: WorkOrderAsset

    async def call(
        self,
        actor: Admin,
        method: str,
        path: str = "",
        body: dict[str, Any] | None = None,
        *,
        code: int | None = 200,
        key: str | None = None,
    ) -> httpx.Response:
        response = await self.client.request(
            method,
            API + path,
            json=body,
            headers={**actor.headers, "Idempotency-Key": key or str(uuid4())},
        )
        if code is not None:
            assert response.status_code == code, response.text
        return response

    async def setup(self, version: int = 0, *, second: bool = True) -> dict[str, Any]:
        levels = [
            {
                "name": "Comet",
                "minimum_minor": 0,
                "signers": [
                    str(p.user.id) for p in (self.primary, self.requester, self.maker)
                ],
                "backups": [str(self.backup.user.id)],
            }
        ]
        if second:
            levels.append(
                {
                    "name": "Stardust",
                    "minimum_minor": THRESHOLD,
                    "signers": [str(self.primary.user.id), str(self.last.user.id)],
                }
            )
        settings: dict[str, Any] = (
            await self.call(
                self.admin,
                "PUT",
                "/settings",
                {"version": version, "currency": "XCD", "levels": levels},
            )
        ).json()
        return settings

    async def body(
        self,
        total: int = THRESHOLD,
        *,
        org: str = "gaa",
        department: str = DEPT,
        status: m.RequisitionStatus = m.RequisitionStatus.APPROVED,
        requester: Admin | None = None,
    ) -> dict[str, Any]:
        item = m.StoreItem(
            organisation_id=org,
            sku=uuid4().hex,
            name="Imaginary wing",
            category="Mooncraft",
            unit="piece",
        )
        self.db.add(item)
        await self.db.flush()
        line = m.RequisitionLine(
            item_id=item.id, requested_quantity=5, approved_quantity=3
        )
        req = m.Requisition(
            organisation_id=org,
            department_id=department,
            requester_user_id=(requester or self.requester).user.id,
            status=status,
            lines=[line],
        )
        self.db.add(req)
        await self.db.commit()
        return {
            "asset_id": self.asset.id,
            "supplier": "Pretend Comet Factory",
            "budget_reference": "FAKE-LUNAR",
            "budget_year": 2038,
            "currency": "XCD",
            "requisition_id": str(req.id),
            "lines": [{"source_line_id": str(line.id), "amount_minor": total}],
        }

    async def draft(self, total: int = THRESHOLD) -> str:
        response = await self.call(self.maker, "POST", body=await self.body(total))
        return f"/{response.json()['id']}"

    async def pending(self, total: int = THRESHOLD) -> str:
        path = await self.draft(total)
        await self.call(self.maker, "POST", path + "/submit", {"version": 1})
        return path


async def member(
    db: AsyncSession, *roles: str, department: str = DEPT, org: str = "gaa"
) -> Admin:
    actor = await make_admin(db, superuser=False, stepped_up=True, app_name="ops")
    actor.headers["X-Barrels-Organisation"] = org
    await make_department(db, department, organisation_id=org)
    await make_employee(db, user=actor.user, department_id=department)
    membership = await service.add_member(
        db, organisation_id=org, user_id=actor.user.id, role=MembershipRole.MEMBER
    )
    for role in roles:
        db.add(
            MembershipGrant(
                id=new_grant_id(),
                membership_id=membership.id,
                organisation_id=org,
                role_key=role,
            )
        )
    await db.commit()
    return actor


@pytest.fixture
async def pilot(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> Pilot:
    monkeypatch.setattr(
        auth_settings, "AUTH_TOTP_ENCRYPTION_KEYS", [Fernet.generate_key().decode()]
    )
    db = db_async
    db.add(
        FeatureFlag(key=PURCHASE_ORDERS.key, enabled=True, audience={"everyone": True})
    )
    flags.clear_cache()
    for app in ("purchasing", "workorders"):
        await service.set_app_enabled(
            db, organisation_id="gaa", app_key=app, enabled=True
        )
    asset = WorkOrderAsset(
        organisation_id="gaa",
        code="FABLE",
        name="Invented comet",
        kind="Fantasy",
        place="Moon",
    )
    db.add(asset)
    await db.commit()
    manager = await member(db, "purchasing-policy")
    maker = await member(
        db, "purchasing-preparer", "purchasing-signer", "workorders-officer"
    )
    role, _ = await make_role_with_permission(db, "stores.view", "stores.manage")
    await assign_role(db, user=maker.user, role=role, scope=RoleAssignmentScope.ALL)
    requester, primary, backup, last = [
        await member(db, "purchasing-signer") for _ in range(4)
    ]
    return Pilot(
        async_client, db, manager, maker, requester, primary, backup, last, asset
    )


REQUISITIONS = "/api/v1/stores/requisitions"


async def viewer(p: Pilot, *roles: str) -> Admin:
    actor = await member(p.db, *roles)
    role, _ = await make_role_with_permission(p.db, "stores.view")
    await assign_role(p.db, user=actor.user, role=role, scope=RoleAssignmentScope.ALL)
    return actor


@pytest.fixture
async def preparer(pilot: Pilot) -> Admin:
    return await viewer(pilot, "purchasing-preparer", "workorders-auditor")


async def check_list(
    p: Pilot, actor: Admin, expected: list[str], query: str = "?status=APPROVED"
) -> None:
    response = await p.client.get(REQUISITIONS + query, headers=actor.headers)
    assert response.status_code == 200, response.text
    page = response.json()
    assert page["count"] == len(expected)
    assert [row["id"] for row in page["data"]] == expected


async def check_hidden(
    p: Pilot, actor: Admin, body: dict[str, Any], *, order_code: int = 404
) -> None:
    await check_list(p, actor, [])
    await check_list(p, actor, [], "")
    detail = await p.client.get(
        f"{REQUISITIONS}/{body['requisition_id']}", headers=actor.headers
    )
    assert detail.status_code == 404
    await p.call(actor, "POST", body=body, code=order_code)


async def check_denied(p: Pilot, actor: Admin, body: dict[str, Any], code: int) -> None:
    for suffix in ("?status=APPROVED", f"/{body['requisition_id']}"):
        response = await p.client.get(REQUISITIONS + suffix, headers=actor.headers)
        assert response.status_code == code
    await p.call(actor, "POST", body=body, code=code)


async def test_preparer_reads_source_only(pilot: Pilot, preparer: Admin) -> None:
    p = pilot
    body = await p.body()
    source = body["requisition_id"]
    url = f"{REQUISITIONS}/{source}"
    headers = preparer.headers
    await check_list(p, preparer, [source])
    await check_list(p, preparer, [], "?mine=true")
    detail = await p.client.get(url, headers=headers)
    assert detail.status_code == 200, detail.text
    row = detail.json()
    assert row["id"] == source
    assert not any(
        row[k] for k in ("can_approve", "can_edit", "can_cancel", "can_deliver")
    )
    access = (await p.client.get("/api/v1/stores/access", headers=headers)).json()
    assert not access["can_approve"]
    assert not access["can_manage"]
    assert not access["can_read_budget_requests"]
    history = await p.client.get(
        f"/api/v1/audit/stores_requisition/{source}", headers=headers
    )
    assert history.status_code == 403
    line = row["lines"][0]
    edit = {"lines": [{"item_id": line["item_id"], "quantity": 1}]}
    assert (await p.client.patch(url, headers=headers, json=edit)).status_code == 403
    for action, data in (
        ("approve", {}),
        ("reject", {"note": "Moon dust"}),
        ("cancel", {}),
        (
            "deliver",
            {
                "location_id": str(uuid4()),
                "lines": [{"line_id": line["id"], "quantity": 1}],
            },
        ),
    ):
        reply = await p.client.post(f"{url}/{action}", headers=headers, json=data)
        assert reply.status_code == 404, (action, reply.text)

    await p.setup()
    draft = (await p.call(preparer, "POST", body=body)).json()
    assert draft["can_submit"]
    assert not draft["can_approve"]
    await check_list(p, preparer, [source])
    assert (await p.client.get(url, headers=headers)).json() == row
    await p.call(preparer, "POST", body=body, code=409)
    await p.call(preparer, "POST", f"/{draft['id']}/submit", {"version": 1})
    req = await p.db.get_one(m.Requisition, UUID(source))
    req.status = m.RequisitionStatus.PARTIALLY_DELIVERED
    await p.db.commit()
    await check_hidden(p, preparer, body)


async def test_preparer_other_department(pilot: Pilot, preparer: Admin) -> None:
    await make_department(pilot.db, "dept_orbits")
    body = await pilot.body(department="dept_orbits")
    await check_list(pilot, preparer, [], "?status=APPROVED&department_id=dept_orbits")
    await check_hidden(pilot, preparer, body)


async def test_preparer_other_organisation(pilot: Pilot, preparer: Admin) -> None:
    org = "org_asteroid"
    pilot.db.add(Organisation(id=org, code=org, name="Rocket workshop"))
    await pilot.db.flush()
    await make_department(pilot.db, "dept_clouds", organisation_id=org)
    body = await pilot.body(org=org, department="dept_clouds")
    await check_hidden(pilot, preparer, body)


@pytest.mark.parametrize(
    "status", [s for s in m.RequisitionStatus if s != m.RequisitionStatus.APPROVED]
)
async def test_preparer_other_status(
    pilot: Pilot, preparer: Admin, status: m.RequisitionStatus
) -> None:
    body = await pilot.body(status=status)
    await check_hidden(pilot, preparer, body)


@pytest.mark.parametrize("change", ["revoked", "ended", "moved", "disabled", "removed"])
async def test_preparer_loses_access(
    pilot: Pilot, preparer: Admin, change: str
) -> None:
    p = pilot
    body = await p.body()
    await check_list(p, preparer, [body["requisition_id"]])
    user_id = preparer.user.id
    if change == "revoked":
        await revoke(p, preparer, "purchasing-preparer")
    elif change == "removed":
        membership = (
            await p.db.scalars(select(Membership).where(Membership.user_id == user_id))
        ).one()
        membership.status = MembershipStatus.REMOVED.value
    elif change == "disabled":
        await service.set_app_enabled(
            p.db, organisation_id="gaa", app_key="purchasing", enabled=False
        )
    else:
        record = (
            await p.db.scalars(
                select(EmploymentRecord).where(EmploymentRecord.user_id == user_id)
            )
        ).one()
        if change == "ended":
            record.end_date = utc_now().date() - timedelta(days=2)
        else:
            await make_department(p.db, "dept_orbits")
            record.department_id = "dept_orbits"
    await p.db.commit()
    if change == "ended":
        # Ending employment also ends the Stores view grant itself.
        await check_denied(p, preparer, body, 403)
    else:
        await check_hidden(
            p, preparer, body, order_code=404 if change in {"removed", "moved"} else 403
        )


@pytest.mark.parametrize(
    "roles", [("purchasing-reader", "workorders-auditor"), ("purchasing-preparer",)]
)
async def test_preparer_needs_write_and_assets(
    pilot: Pilot, roles: tuple[str, ...]
) -> None:
    actor = await viewer(pilot, *roles)
    await check_hidden(pilot, actor, await pilot.body(), order_code=403)


@pytest.mark.parametrize("inactive", [False, True])
async def test_preparer_needs_stores_view_and_active_account(
    pilot: Pilot, preparer: Admin, inactive: bool
) -> None:
    p = pilot
    if inactive:
        actor = preparer
        actor.user.is_active = False
        await p.db.commit()
        code = 401
    else:
        actor = await member(p.db, "purchasing-preparer", "workorders-auditor")
        code = 403
    body = await p.body()
    await check_denied(p, actor, body, code)


async def test_preparer_switch_and_own_requests(pilot: Pilot, preparer: Admin) -> None:
    p = pilot
    body = await p.body()
    own = await p.body(status=m.RequisitionStatus.DRAFT, requester=preparer)
    source = own["requisition_id"]
    await check_list(p, preparer, [source], "?mine=true")
    await check_list(p, preparer, [source, body["requisition_id"]], "")
    flag = (
        await p.db.scalars(
            select(FeatureFlag).where(FeatureFlag.key == PURCHASE_ORDERS.key)
        )
    ).one()
    flag.enabled = False
    await p.db.commit()
    flags.clear_cache()
    await check_list(p, preparer, [])
    await check_list(p, preparer, [source], "")
    await check_list(p, p.maker, [body["requisition_id"]])
    for req, code in ((body, 404), (own, 200)):
        response = await p.client.get(
            f"{REQUISITIONS}/{req['requisition_id']}", headers=preparer.headers
        )
        assert response.status_code == code
    await p.call(preparer, "POST", body=body, code=404)


FIRST = {"version": 2, "step": 1, "round": 1}
SECOND = {"version": 3, "step": 2, "round": 1}


async def test_frozen_levels_and_signatures(pilot: Pilot) -> None:
    p = pilot
    settings = await p.setup()
    path = await p.pending()
    await p.setup(1, second=False)
    for actor in (p.maker, p.requester, p.last):
        await p.call(actor, "POST", path + "/approve", FIRST, code=403)
    state = (await p.call(p.primary, "GET", path)).json()
    assert {x["id"] for x in state["eligible"]} == {
        str(p.primary.user.id),
        str(p.backup.user.id),
    }
    assert state["can_approve"]
    assert state["rounds"][0]["levels"] == settings["levels"]
    await p.call(p.primary, "GET", path + "/print", code=409)
    state = (await p.call(p.primary, "POST", path + "/approve", FIRST)).json()
    assert state["step"] == 2
    assert not state["can_approve"]
    await p.call(p.primary, "POST", path + "/approve", SECOND, code=403)
    final = (await p.call(p.last, "POST", path + "/approve", SECOND)).json()
    assert final["number"] == 1
    assert final["status"] == "approved"
    assert len(final["rounds"][0]["decisions"]) == 2
    printed = (await p.call(p.maker, "GET", path + "/print")).json()
    assert printed["total_minor"] == THRESHOLD
    assert printed["lines"][0]["quantity"] == 3
    assert "rounds" not in printed
    await p.call(p.maker, "POST", path + "/withdraw", {"version": 4}, code=409)
    assert not await p.db.scalar(select(m.StockMovement.id))


async def test_number_lock(pilot: Pilot) -> None:
    p = pilot
    await p.setup()
    issued = await p.pending(THRESHOLD - 1)
    await p.call(p.primary, "POST", issued + "/approve", FIRST)
    left = await p.pending(THRESHOLD - 1)
    right = await p.pending(THRESHOLD - 1)
    await p.db.scalar(select(m.PurchaseCounter).with_for_update())
    results = asyncio.gather(
        p.call(p.primary, "POST", left + "/approve", FIRST),
        p.call(p.backup, "POST", right + "/approve", FIRST),
    )
    try:
        await wait_until_blocked(count=2)
    finally:
        await p.db.commit()
    assert sorted(reply.json()["number"] for reply in await results) == [2, 3]


async def test_lost_answers(pilot: Pilot) -> None:
    p = pilot
    await p.setup()
    path = await p.draft(THRESHOLD - 1)
    for actor, action, body in [
        (p.maker, "submit", {"version": 1}),
        (p.backup, "approve", FIRST),
    ]:
        url = path + "/" + action
        missing = await p.client.post(API + url, json=body, headers=actor.headers)
        assert missing.status_code == 400
        await p.db.scalar(
            select(m.PurchaseOrder.id)
            .where(m.PurchaseOrder.id == UUID(path[1:]))
            .with_for_update()
        )
        attempts = asyncio.gather(
            *(p.call(actor, "POST", url, body, key=action) for _ in range(2))
        )
        try:
            await wait_until_blocked(count=2)
        finally:
            await p.db.commit()
        one, two = await attempts
        assert one.json() == two.json()
        assert "true" in [r.headers.get("Idempotency-Replayed") for r in (one, two)]
        retry = await p.call(actor, "POST", url, body, key=action)
        assert retry.headers["Idempotency-Replayed"] == "true"
        await p.call(actor, "POST", url, {**body, "version": 33}, key=action, code=409)
    assert (await p.call(p.maker, "GET", path)).json()["number"] == 1


async def test_off_is_absent(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert PURCHASE_ORDERS.environments == []
    for environment in ("production", "staging", "local"):
        monkeypatch.setattr(app_settings, "ENVIRONMENT", environment)
        flags.clear_cache()
        assert not await flags.is_enabled(db_async, PURCHASE_ORDERS.key)
    path = "/" + str(uuid4())
    for method, suffix in [
        ("GET", ""),
        ("POST", ""),
        ("GET", "/settings"),
        ("PUT", "/settings"),
        ("GET", "/signers"),
        ("GET", path),
        ("PUT", path),
        ("GET", path + "/print"),
        *(
            ("POST", path + "/" + a)
            for a in ("approve", "submit", "return", "reject", "withdraw")
        ),
    ]:
        reply = await async_client.request(method, API + suffix, json={})
        assert reply.status_code == 404, (suffix, reply.text)


@pytest.mark.parametrize("withdraw", [True, False])
async def test_competing_actions(pilot: Pilot, withdraw: bool) -> None:
    p = pilot
    await p.setup()
    path = await p.pending(THRESHOLD - 1)
    await p.db.scalar(
        select(m.PurchaseOrder)
        .where(m.PurchaseOrder.id == UUID(path[1:]))
        .with_for_update()
    )
    first = p.call(p.primary, "POST", path + "/approve", FIRST, code=None)
    other = (
        p.call(p.maker, "POST", path + "/withdraw", {"version": 2}, code=None)
        if withdraw
        else p.call(p.backup, "POST", path + "/approve", FIRST, code=None)
    )
    race = asyncio.gather(first, other)
    try:
        await wait_until_blocked(count=2)
    finally:
        await p.db.commit()
    assert sorted(r.status_code for r in await race) == [200, 409]
    order = (await p.call(p.maker, "GET", path)).json()
    decisions = order["rounds"][0]["decisions"]
    if order["status"] == "withdrawn":
        assert withdraw
        assert not decisions
        assert order["number"] is None
    else:
        assert order["number"] == 1
        assert len(decisions) == 1


async def test_return_edit_and_restart(pilot: Pilot) -> None:
    p = pilot
    await p.setup()
    body = await p.body(THRESHOLD + 1)
    path = "/" + (await p.call(p.maker, "POST", body=body)).json()["id"]
    await p.call(p.backup, "GET", path, code=404)
    await p.call(p.maker, "POST", path + "/submit", {"version": 1})
    await p.call(p.maker, "PUT", path, {**body, "version": 2}, code=409)
    await p.call(p.primary, "POST", path + "/approve", FIRST)
    await p.call(p.last, "POST", path + "/return", SECOND, code=422)
    await p.call(
        p.last, "POST", path + "/return", {**SECOND, "reason": "Recheck freight"}
    )
    body["lines"][0]["amount_minor"] = THRESHOLD - 1
    await p.call(p.maker, "PUT", path, {**body, "version": 4})
    current = (await p.call(p.maker, "POST", path + "/submit", {"version": 5})).json()
    assert [r["content"]["total_minor"] for r in current["rounds"]] == [
        THRESHOLD + 1,
        THRESHOLD - 1,
    ]
    assert current["rounds"][0]["decisions"][-1]["reason"] == "Recheck freight"
    assert current["step"] == 1
    await p.call(p.last, "POST", path + "/approve", {**SECOND, "version": 6}, code=409)
    final = (
        await p.call(
            p.primary, "POST", path + "/approve", {"version": 6, "round": 2, "step": 1}
        )
    ).json()
    assert final["can_print"]
    await p.call(p.maker, "PUT", path, {**body, "version": 7}, code=409)


async def test_scope_and_paging(pilot: Pilot) -> None:
    p = pilot
    await p.setup()
    path = await p.pending()
    another = await p.pending()
    draft = await p.draft()
    outsider = await member(p.db, "purchasing-signer", department="dept_suns")
    await p.call(outsider, "GET", path, code=404)
    await p.call(outsider, "POST", path + "/approve", FIRST, code=404)
    assert (await p.call(outsider, "GET")).json()["count"] == 0
    assert (
        await p.client.get(
            "/api/v1/audit/stores_purchase" + path, headers=outsider.headers
        )
    ).status_code == 403
    outsider.headers["X-Barrels-Organisation"] = "another-world"
    await p.call(outsider, "GET", path, code=404)
    await p.call(p.primary, "GET", draft, code=404)
    for page, expected in enumerate([another, path], 1):
        response = (
            await p.call(
                p.backup,
                "GET",
                f"?size=1&page={page}&waiting_for_me=true&budget_year=2038&asset_id={p.asset.id}",
            )
        ).json()
        assert response["count"] == 2
        assert response["data"][0]["id"] == expected[1:]
    assert (await p.call(p.maker, "GET", "?mine=true&status=draft")).json()[
        "count"
    ] == 1
    assert (await p.call(p.requester, "GET", "?waiting_for_me=true")).json()[
        "count"
    ] == 0
    await p.call(
        p.backup, "POST", path + "/reject", {**FIRST, "reason": "Outside the mission"}
    )
    assert (await p.call(p.primary, "GET", "?waiting_for_me=true")).json()["count"] == 1
    await p.call(p.maker, "POST", path + "/submit", {"version": 3}, code=409)


async def revoke(p: Pilot, actor: Admin, role: str = "purchasing-signer") -> None:
    grant = (
        await p.db.scalars(
            select(MembershipGrant)
            .join(Membership, Membership.id == MembershipGrant.membership_id)
            .where(
                Membership.user_id == actor.user.id,
                MembershipGrant.role_key == role,
            )
        )
    ).one()
    grant.revoked_at = utc_now()
    await p.db.commit()


async def test_blocked_backup_and_recovery(pilot: Pilot) -> None:
    p = pilot
    await p.setup()
    path = await p.pending()
    reason = {**FIRST, "reason": "Need a new signer"}
    await p.call(p.admin, "POST", path + "/return", reason, code=403)
    await revoke(p, p.primary)
    await p.call(p.primary, "POST", path + "/approve", FIRST, code=403)
    assert (await p.call(p.backup, "GET", path)).json()["can_approve"]
    await revoke(p, p.backup)
    state = (await p.call(p.admin, "GET", path)).json()
    assert state["blocked"]
    assert state["remedy"]
    assert state["step"] == 1
    assert state["can_return"]
    assert not state["can_approve"]
    await p.call(p.admin, "POST", path + "/approve", FIRST, code=403)
    returned = (await p.call(p.admin, "POST", path + "/return", reason)).json()
    assert returned["status"] == "draft"


async def test_live_membership_department_and_step_up(pilot: Pilot) -> None:
    p = pilot
    await p.setup()
    path = await p.pending()
    p.primary.row.step_up_verified_at = None
    await p.db.commit()
    await p.call(p.primary, "POST", path + "/approve", FIRST, code=403)
    membership = (
        await p.db.scalars(
            select(Membership).where(Membership.user_id == p.primary.user.id)
        )
    ).one()
    membership.status = MembershipStatus.REMOVED.value
    await make_department(p.db, "dept_orbits")
    record = (
        await p.db.scalars(
            select(EmploymentRecord).where(EmploymentRecord.user_id == p.backup.user.id)
        )
    ).one()
    record.department_id = "dept_orbits"
    await p.db.commit()
    await p.call(p.primary, "POST", path + "/approve", FIRST, code=404)
    await p.call(p.backup, "POST", path + "/approve", FIRST, code=404)
    assert (await p.call(p.maker, "GET", path)).json()["blocked"]
    await service.set_app_enabled(
        p.db, organisation_id="gaa", app_key="purchasing", enabled=False
    )
    await p.db.commit()
    await p.call(p.admin, "GET", path, code=403)


async def test_valid_terms_and_policy(pilot: Pilot) -> None:
    p = pilot
    body = await p.body()
    assert (await p.call(p.admin, "GET", "/settings?currency=XCD")).json() is None
    assert (await p.call(p.admin, "GET")).json()["can_manage_settings"]
    assert (await p.call(p.maker, "GET")).json()["can_create"]
    assert not (await p.call(p.backup, "GET")).json()["can_create"]
    await p.call(p.maker, "POST", body={**body, "lines": body["lines"] * 2}, code=422)
    for bad in [0, -1, 2.5, "7", True, 2**63]:
        await p.call(
            p.maker,
            "POST",
            body={**body, "lines": [{**body["lines"][0], "amount_minor": bad}]},
            code=422,
        )
    await p.call(p.maker, "POST", body={**body, "asset_id": "no-such-ship"}, code=404)
    path = "/" + (await p.call(p.maker, "POST", body=body)).json()["id"]
    state = (await p.call(p.maker, "GET", path)).json()
    assert not state["can_submit"]
    assert state["remedy"]
    await p.call(p.maker, "POST", body=body, code=409)
    await p.call(p.maker, "POST", path + "/submit", {"version": 1}, code=409)
    config = await p.setup()
    assert (await p.call(p.admin, "GET", "/settings?currency=XCD")).json() == config
    assert str(p.primary.user.id) in (await p.call(p.admin, "GET", "/signers")).text
    await p.call(p.maker, "GET", "/signers", code=403)
    self_level = {**config["levels"][0], "signers": [str(p.admin.user.id)]}
    await p.call(
        p.admin, "PUT", "/settings", {**config, "levels": [self_level]}, code=422
    )
    p.asset.in_service = False
    await p.db.commit()
    await p.call(p.maker, "POST", path + "/submit", {"version": 1}, code=404)
    p.asset.in_service = True
    await p.db.commit()
    await p.call(p.admin, "PUT", "/settings", {**config, "version": 0}, code=409)
    await p.call(
        p.admin,
        "PUT",
        "/settings",
        {**config, "levels": config["levels"][::-1]},
        code=422,
    )
    await p.call(p.maker, "PUT", path, {**body, "version": 1, "currency": "USD"})
    await p.call(p.maker, "POST", path + "/submit", {"version": 2}, code=409)


async def test_audit_and_erasure(pilot: Pilot) -> None:
    p = pilot
    await p.setup()
    path = await p.pending(THRESHOLD - 1)
    await p.call(p.primary, "POST", path + "/approve", FIRST)
    history = await p.client.get(
        "/api/v1/audit/stores_purchase" + path, headers=p.maker.headers
    )
    assert history.status_code == 200, history.text
    for field in (
        "supplier",
        "budget_reference",
        "total_minor",
        "amount_minor",
        "content",
        "levels",
    ):
        change = next(
            c
            for row in history.json()["data"]
            for c in row["changes"]
            if c["field"] == field
        )
        assert change["masked"], change
    assert "Pretend Comet Factory" not in history.text
    assert "FAKE-LUNAR" not in history.text
    await _delete(p.primary.user.id)
    state = (await p.call(p.maker, "GET", path)).json()
    assert state["rounds"][0]["decisions"][0]["actor_id"] == str(p.primary.user.id)
    assert state["number"] == 1
    assert str(p.primary.user.id) not in (await p.call(p.admin, "GET", "/signers")).text


async def test_other_organisation_and_source(pilot: Pilot) -> None:
    p = pilot
    await p.setup()
    path = await p.pending()
    org = "org_asteroid"
    p.db.add(Organisation(id=org, code=org, name="Rocket workshop"))
    await service.create_organisation(p.db, name="Rocket workshop", organisation_id=org)
    await service.set_app_enabled(
        p.db, organisation_id=org, app_key="purchasing", enabled=True
    )
    outsider = await member(
        p.db, "purchasing-signer", department="dept_clouds", org=org
    )
    assert (await p.call(outsider, "GET")).json()["count"] == 0
    await p.call(outsider, "GET", path, code=404)
    await p.call(outsider, "POST", path + "/approve", FIRST, code=404)
    other = WorkOrderAsset(
        organisation_id=org, code="DUST", name="Toy", kind="Fantasy", place="Crater"
    )
    p.db.add(other)
    await p.db.commit()
    body = await p.body()
    await p.call(p.maker, "POST", body={**body, "asset_id": other.id}, code=404)
    req = await p.db.get_one(m.Requisition, UUID(body["requisition_id"]))
    req.status = m.RequisitionStatus.SUBMITTED
    await p.db.commit()
    await p.call(p.maker, "POST", body=body, code=422)


async def test_grants_required_and_rechecked_on_replay(pilot: Pilot) -> None:
    p = pilot
    await p.setup()
    path = await p.pending()
    reader = await member(p.db, "purchasing-reader")
    assert not (await p.call(reader, "GET", path)).json()["can_approve"]
    for action in ("approve", "reject", "return", "submit", "withdraw"):
        await p.call(reader, "POST", path + "/" + action, FIRST, code=403)
    await p.call(reader, "GET", "/settings?currency=XCD", code=403)
    await p.call(reader, "PUT", "/settings", {}, code=403)
    await p.call(reader, "POST", body=await p.body(), code=403)
    await p.call(reader, "PUT", path, {}, code=403)
    await p.call(p.primary, "POST", path + "/approve", FIRST, key="lost")
    await revoke(p, p.primary)
    await p.call(p.primary, "POST", path + "/approve", FIRST, key="lost", code=403)
    await p.call(p.primary, "GET", path, code=403)
    await p.call(p.maker, "POST", path + "/withdraw", {"version": 3})
    await p.call(p.last, "POST", path + "/approve", SECOND, code=409)


async def test_failed_final_approval_releases_number(
    pilot: Pilot, monkeypatch: pytest.MonkeyPatch
) -> None:
    p = pilot
    await p.setup()
    path = await p.pending(THRESHOLD - 1)
    allocate = purchases._number

    async def fail_after_number(db: AsyncSession, order: m.PurchaseOrder) -> None:
        await allocate(db, order)
        raise StoresStateError("Simulated failure after allocation")

    with monkeypatch.context() as patch:
        patch.setattr(purchases, "_number", fail_after_number)
        await p.call(p.backup, "POST", path + "/approve", FIRST, code=409, key="flight")
    unchanged = (await p.call(p.maker, "GET", path)).json()
    assert unchanged["number"] is None
    assert not unchanged["rounds"][0]["decisions"]
    final = await p.call(p.backup, "POST", path + "/approve", FIRST, key="flight")
    assert final.json()["number"] == 1


async def test_owner_has_no_implicit_purchase_access(pilot: Pilot) -> None:
    p = pilot
    owner = await member(p.db)
    membership = (
        await p.db.scalars(
            select(Membership).where(Membership.user_id == owner.user.id)
        )
    ).one()
    membership.role = MembershipRole.OWNER.value
    await p.db.commit()
    await p.call(owner, "GET", code=403)
    await p.call(owner, "GET", "/settings?currency=XCD", code=403)
    await p.call(owner, "POST", body=await p.body(), code=403)


@pytest.mark.parametrize("action", ["withdraw", "reject"])
async def test_new_order_after_closure(pilot: Pilot, action: str) -> None:
    p = pilot
    await p.setup()
    body = await p.body()
    path = "/" + (await p.call(p.maker, "POST", body=body)).json()["id"]
    await p.call(p.maker, "POST", path + "/submit", {"version": 1})
    await p.call(p.primary, "POST", path + "/approve", FIRST)
    await p.call(p.maker, "POST", body=body, code=409)
    if action == "withdraw":
        await p.call(p.maker, "POST", path + "/withdraw", {"version": 3})
    else:
        await p.call(p.last, "POST", path + "/reject", {**SECOND, "reason": "Requote"})

    replacement = (await p.call(p.maker, "POST", body=body)).json()
    new = "/" + replacement["id"]
    assert new != path
    assert not replacement["rounds"]
    waiting = (await p.call(p.maker, "POST", new + "/submit", {"version": 1})).json()
    assert waiting["step"] == 1
    assert not waiting["rounds"][0]["decisions"]
    await p.call(p.primary, "POST", new + "/approve", FIRST)
    approved = await p.call(p.last, "POST", new + "/approve", SECOND)
    assert approved.json()["number"] == 1
    await p.call(p.maker, "POST", body=body, code=409)
    old = (await p.call(p.maker, "GET", path)).json()
    assert old["status"] == ("withdrawn" if action == "withdraw" else "rejected")
    assert old["rounds"][0]["decisions"][0]["action"] == "approve"


async def test_two_preparers_replace_one_withdrawn_order(pilot: Pilot) -> None:
    p = pilot
    other = await member(p.db, "purchasing-preparer", "workorders-officer")
    role, _ = await make_role_with_permission(p.db, "stores.view", "stores.manage")
    await assign_role(p.db, user=other.user, role=role, scope=RoleAssignmentScope.ALL)
    body = await p.body()
    path = "/" + (await p.call(p.maker, "POST", body=body)).json()["id"]
    await p.call(p.maker, "POST", path + "/withdraw", {"version": 1})
    await p.db.scalar(
        select(m.Requisition.id)
        .where(m.Requisition.id == UUID(body["requisition_id"]))
        .with_for_update()
    )
    race = asyncio.gather(
        *(p.call(actor, "POST", body=body, code=None) for actor in (p.maker, other))
    )
    try:
        await wait_until_blocked(count=2)
    finally:
        await p.db.commit()
    success, conflict = sorted(await race, key=lambda reply: reply.status_code)
    assert success.status_code == 200, success.text
    assert conflict.status_code == 409
    assert conflict.json()["detail"] == "This requisition already has a purchase order"


async def test_missing_signer_at_reached_level(pilot: Pilot) -> None:
    p = pilot
    config = await p.setup()
    level = config["levels"][1]
    level["signers"] = [str(p.requester.user.id), str(p.maker.user.id)]
    level["backups"] = [str(p.last.user.id)]
    await p.call(p.admin, "PUT", "/settings", config)
    path = await p.draft()
    assert (await p.call(p.maker, "GET", path)).json()["can_submit"]
    await revoke(p, p.last)
    await p.pending(THRESHOLD - 1)
    refused = await p.call(p.maker, "POST", path + "/submit", {"version": 1}, code=409)
    state = (await p.call(p.maker, "GET", path)).json()
    assert state["status"] == "draft"
    assert not state["can_submit"]
    assert not state["rounds"]
    assert "Stardust" in refused.json()["detail"]
    assert state["remedy"] == refused.json()["detail"]


async def test_missing_first_signer_before_submission(pilot: Pilot) -> None:
    p = pilot
    await p.setup()
    await revoke(p, p.primary)
    await revoke(p, p.backup)
    path = await p.draft()
    draft = (await p.call(p.maker, "GET", path)).json()
    assert not draft["can_submit"]
    assert "Comet" in draft["remedy"]
    refused = await p.call(p.maker, "POST", path + "/submit", {"version": 1}, code=409)
    assert refused.json()["detail"] == draft["remedy"]


async def test_reader_gets_all_order_names_in_one_lookup(
    pilot: Pilot, monkeypatch: pytest.MonkeyPatch
) -> None:
    p = pilot
    reader = await member(p.db, "purchasing-reader")
    outsider = await member(p.db, "purchasing-reader", department="dept_suns")
    p.primary.user.first_name, p.primary.user.last_name = "Piper", "Comet"
    p.last.user.first_name, p.last.user.last_name = "Robin", "Stardust"
    p.backup.user.first_name, p.backup.user.last_name = "Sage", "Orbit"
    await p.db.commit()
    await p.setup()
    path = await p.pending()
    await p.call(p.primary, "POST", path + "/approve", FIRST)

    employment = await p.db.scalar(
        select(EmploymentRecord).where(EmploymentRecord.user_id == p.primary.user.id)
    )
    assert employment is not None
    employment.department_id = "dept_suns"
    p.primary.user.last_name = "Nova"
    await p.db.commit()

    lookups: list[set[UUID]] = []
    names_of = shown_names.names_of

    async def track_names(
        session: AsyncSession, ids: Collection[UUID]
    ) -> dict[UUID, str | None]:
        lookups.append(set(ids))
        return await names_of(session, ids)

    monkeypatch.setattr(shown_names, "names_of", track_names)
    expected_ids = {
        actor.user.id for actor in (p.requester, p.maker, p.primary, p.backup, p.last)
    }
    pending = (await p.call(reader, "GET", path)).json()
    assert lookups == [expected_ids]
    names = {person["id"]: person["name"] for person in pending["people"]}
    round_ = pending["rounds"][0]
    assert names[round_["decisions"][0]["actor_id"]] == "Piper Nova"
    assert names[round_["levels"][0]["backups"][0]] == "Sage Orbit"
    assert pending["eligible"] == [
        {"id": str(p.last.user.id), "name": "Robin Stardust"}
    ]

    await p.call(p.last, "POST", path + "/approve", SECOND)
    await _delete(p.primary.user.id)
    lookups.clear()
    approved = (await p.call(reader, "GET", path)).json()
    assert lookups == [expected_ids]
    names = {person["id"]: person["name"] for person in approved["people"]}
    assert [names[d["actor_id"]] for d in approved["rounds"][0]["decisions"]] == [
        "Former staff member",
        "Robin Stardust",
    ]

    lookups.clear()
    await p.call(outsider, "GET", path, code=404)
    listing = (await p.call(reader, "GET")).json()
    assert "people" not in listing["data"][0]
    printed = (await p.call(reader, "GET", path + "/print")).json()
    assert "people" not in printed
    assert (
        printed["approved_at"] == approved["rounds"][0]["decisions"][-1]["decided_at"]
    )
    assert not lookups
