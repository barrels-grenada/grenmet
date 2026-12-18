"""Stores Tier 2: organisation isolation, state-machine refusals, ledger and per-route permissions.

Complements ``test_stores.py`` (happy lifecycle, department isolation) with the
cases a second organisation, a wrong state or a missing key must refuse.
"""

import uuid
from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.auth.models import RoleAssignmentScope, User
from src.auth.utils import create_access_token
from src.staff.models import Organisation
from tests.factories import (
    assign_role,
    make_department,
    make_employee,
    make_role_with_permission,
    make_user,
)

API = "/api/v1/stores"


def auth(user: User) -> dict[str, str]:
    token = create_access_token(user.id, timedelta(minutes=15))
    return {"Authorization": f"Bearer {token}"}


async def staff(
    db: AsyncSession,
    department_id: str,
    *keys: str,
    organisation_id: str = "gaa",
    scope: RoleAssignmentScope = RoleAssignmentScope.DEPARTMENT,
) -> User:
    if await db.get(Organisation, organisation_id) is None:
        db.add(
            Organisation(id=organisation_id, code=organisation_id, name=organisation_id)
        )
        await db.commit()
    await make_department(db, department_id, organisation_id=organisation_id)
    user = await make_user(db)
    await make_employee(db, user=user, department_id=department_id)
    if keys:
        # stores.view is organisation-wide stock, so never a scoped grant (#4255).
        view_role, _ = await make_role_with_permission(db, "stores.view")
        await assign_role(
            db,
            user=user,
            role=view_role,
            scope=RoleAssignmentScope.ALL,
            organisation_id=organisation_id,
        )
        role, _ = await make_role_with_permission(
            db, *(key for key in keys if key != "stores.view")
        )
        await assign_role(
            db,
            user=user,
            role=role,
            scope=scope,
            department_id=department_id
            if scope == RoleAssignmentScope.DEPARTMENT
            else None,
            organisation_id=organisation_id,
        )
    return user


async def keeper(db: AsyncSession, department_id: str, organisation_id: str) -> User:
    return await staff(
        db,
        department_id,
        "stores.view",
        "stores.manage",
        organisation_id=organisation_id,
        scope=RoleAssignmentScope.ALL,
    )


async def stock_item(
    client: httpx.AsyncClient, storekeeper: User, sku: str, quantity: int
) -> tuple[str, str]:
    headers = auth(storekeeper)
    location = await client.post(
        f"{API}/locations",
        headers=headers,
        json={"code": f"L-{uuid.uuid4().hex[:6]}", "name": "Store"},
    )
    assert location.status_code == 201, location.text
    item = await client.post(
        f"{API}/items",
        headers=headers,
        json={"sku": sku, "name": f"Item {sku}", "category": "C", "unit": "box"},
    )
    assert item.status_code == 201, item.text
    movement = await client.post(
        f"{API}/stock-movements",
        headers=headers,
        json={
            "item_id": item.json()["id"],
            "location_id": location.json()["id"],
            "kind": "RECEIPT",
            "quantity": quantity,
        },
    )
    assert movement.status_code == 201, movement.text
    return item.json()["id"], location.json()["id"]


async def submit(
    client: httpx.AsyncClient, requester: User, item_id: str
) -> dict[str, Any]:
    response = await client.post(
        f"{API}/requisitions",
        headers=auth(requester),
        json={"lines": [{"item_id": item_id, "quantity": 5}], "submit": True},
    )
    assert response.status_code == 201, response.text
    body: dict[str, Any] = response.json()
    return body


def deliver_body(location_id: str, line_id: str, quantity: int) -> dict[str, Any]:
    return {
        "location_id": location_id,
        "lines": [{"line_id": line_id, "quantity": quantity}],
    }


async def test_another_organisation_sees_and_changes_none_of_the_catalogue(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    gaa_keeper = await keeper(db_async, "dept_ops", "gaa")
    item_id, location_id = await stock_item(async_client, gaa_keeper, "GAA-ONLY", 10)
    other_keeper = await keeper(db_async, "other_ops", "other-org")
    headers = auth(other_keeper)

    for path in ("items", "locations", "stock", "stock-movements"):
        listed = await async_client.get(f"{API}/{path}", headers=headers)
        assert listed.status_code == 200
        assert listed.json()["count"] == 0, path

    patched = await async_client.patch(
        f"{API}/items/{item_id}", headers=headers, json={"name": "Hijacked"}
    )
    assert patched.status_code == 404
    patched_location = await async_client.patch(
        f"{API}/locations/{location_id}", headers=headers, json={"name": "Hijacked"}
    )
    assert patched_location.status_code == 404
    receipt = await async_client.post(
        f"{API}/stock-movements",
        headers=headers,
        json={
            "item_id": item_id,
            "location_id": location_id,
            "kind": "RECEIPT",
            "quantity": 99,
        },
    )
    assert receipt.status_code == 404

    mine = await async_client.get(f"{API}/items", headers=auth(gaa_keeper))
    assert [row["name"] for row in mine.json()["data"]] == ["Item GAA-ONLY"]


async def test_sku_is_unique_per_organisation_not_globally(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    gaa_keeper = await keeper(db_async, "dept_ops", "gaa")
    other_keeper = await keeper(db_async, "other_ops", "other-org")
    first = await async_client.post(
        f"{API}/items",
        headers=auth(gaa_keeper),
        json={"sku": "SHARED", "name": "A", "category": "C", "unit": "ea"},
    )
    second = await async_client.post(
        f"{API}/items",
        headers=auth(other_keeper),
        json={"sku": "shared", "name": "B", "category": "C", "unit": "ea"},
    )
    assert first.status_code == 201
    assert second.status_code == 201


async def test_requisitions_never_cross_organisations(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    gaa_keeper = await keeper(db_async, "dept_ops", "gaa")
    item_id, location_id = await stock_item(async_client, gaa_keeper, "X-1", 20)
    requester = await staff(db_async, "dept_a", "stores.view", "stores.request")
    created = await submit(async_client, requester, item_id)
    url = f"{API}/requisitions/{created['id']}"

    # Same department id is not enough: an approver and a keeper of another
    # organisation, with ALL scope, still get 404 everywhere.
    outsider_approver = await staff(
        db_async,
        "other_a",
        "stores.view",
        "stores.approve",
        organisation_id="other-org",
        scope=RoleAssignmentScope.ALL,
    )
    outsider_keeper = await keeper(db_async, "other_ops", "other-org")
    for outsider in (outsider_approver, outsider_keeper):
        headers = auth(outsider)
        assert (await async_client.get(url, headers=headers)).status_code == 404
        listed = await async_client.get(f"{API}/requisitions", headers=headers)
        assert listed.json()["count"] == 0
    approve = await async_client.post(
        f"{url}/approve", headers=auth(outsider_approver), json={}
    )
    assert approve.status_code == 404
    deliver = await async_client.post(
        f"{url}/deliver",
        headers=auth(outsider_keeper),
        json=deliver_body(location_id, created["lines"][0]["id"], 1),
    )
    assert deliver.status_code == 404

    # The foreign item cannot be requisitioned from another organisation either.
    outsider_requester = await staff(
        db_async,
        "other_b",
        "stores.view",
        "stores.request",
        organisation_id="other-org",
    )
    foreign_line = await async_client.post(
        f"{API}/requisitions",
        headers=auth(outsider_requester),
        json={"lines": [{"item_id": item_id, "quantity": 1}]},
    )
    assert foreign_line.status_code == 422
    mine = await async_client.get(
        f"{API}/requisitions", headers=auth(outsider_requester)
    )
    assert mine.json()["count"] == 0

    still = await async_client.get(url, headers=auth(requester))
    assert still.json()["status"] == "SUBMITTED"


async def test_approval_refusals_leave_the_requisition_unchanged(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    gaa_keeper = await keeper(db_async, "dept_ops", "gaa")
    item_id, _ = await stock_item(async_client, gaa_keeper, "A-1", 20)
    requester = await staff(db_async, "dept_a", "stores.view", "stores.request")
    approver = await staff(db_async, "dept_a", "stores.view", "stores.approve")
    created = await submit(async_client, requester, item_id)
    url = f"{API}/requisitions/{created['id']}"
    line_id = created["lines"][0]["id"]

    zero = await async_client.post(
        f"{url}/approve",
        headers=auth(approver),
        json={"lines": [{"line_id": line_id, "approved_quantity": 0}]},
    )
    assert zero.status_code == 422
    unknown = await async_client.post(
        f"{url}/approve",
        headers=auth(approver),
        json={"lines": [{"line_id": str(uuid.uuid4()), "approved_quantity": 1}]},
    )
    assert unknown.status_code == 422
    after = await async_client.get(url, headers=auth(approver))
    assert after.json()["status"] == "SUBMITTED"
    assert after.json()["lines"][0]["approved_quantity"] is None

    approved = await async_client.post(
        f"{url}/approve", headers=auth(approver), json={}
    )
    assert approved.status_code == 200
    assert approved.json()["status"] == "APPROVED"
    # A decision is final: no second approval, no late rejection, no cancel.
    again = await async_client.post(f"{url}/approve", headers=auth(approver), json={})
    assert again.status_code == 409
    late_reject = await async_client.post(
        f"{url}/reject", headers=auth(approver), json={"note": "changed my mind"}
    )
    assert late_reject.status_code == 409
    cancel = await async_client.post(f"{url}/cancel", headers=auth(requester))
    assert cancel.status_code == 409
    final = await async_client.get(url, headers=auth(requester))
    assert final.json()["status"] == "APPROVED"


async def test_only_the_requester_can_cancel_or_submit(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    gaa_keeper = await keeper(db_async, "dept_ops", "gaa")
    item_id, _ = await stock_item(async_client, gaa_keeper, "C-1", 20)
    requester = await staff(db_async, "dept_a", "stores.view", "stores.request")
    approver = await staff(
        db_async, "dept_a", "stores.view", "stores.approve", "stores.request"
    )
    created = await submit(async_client, requester, item_id)
    url = f"{API}/requisitions/{created['id']}"

    visible = await async_client.get(url, headers=auth(approver))
    assert visible.status_code == 200
    cancel = await async_client.post(f"{url}/cancel", headers=auth(approver))
    assert cancel.status_code == 403
    unchanged = await async_client.get(url, headers=auth(requester))
    assert unchanged.json()["status"] == "SUBMITTED"

    draft = await async_client.post(
        f"{API}/requisitions",
        headers=auth(requester),
        json={"lines": [{"item_id": item_id, "quantity": 1}]},
    )
    draft_url = f"{API}/requisitions/{draft.json()['id']}"
    for action in ("submit", "cancel"):
        response = await async_client.post(
            f"{draft_url}/{action}", headers=auth(approver)
        )
        assert response.status_code == 404, action
    patched = await async_client.patch(
        draft_url,
        headers=auth(approver),
        json={"purpose": "mine now", "lines": [{"item_id": item_id, "quantity": 2}]},
    )
    assert patched.status_code == 404
    assert (await async_client.get(draft_url, headers=auth(requester))).json()[
        "status"
    ] == "DRAFT"


async def test_delivery_refusals_change_neither_stock_nor_status(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    gaa_keeper = await keeper(db_async, "dept_ops", "gaa")
    item_id, location_id = await stock_item(async_client, gaa_keeper, "D-1", 30)
    requester = await staff(db_async, "dept_a", "stores.view", "stores.request")
    approver = await staff(db_async, "dept_a", "stores.view", "stores.approve")
    created = await submit(async_client, requester, item_id)
    url = f"{API}/requisitions/{created['id']}"
    line_id = created["lines"][0]["id"]

    # Not approved yet.
    early = await async_client.post(
        f"{url}/deliver",
        headers=auth(gaa_keeper),
        json=deliver_body(location_id, line_id, 1),
    )
    assert early.status_code == 409
    assert "approved" in early.json()["detail"]
    await async_client.post(f"{url}/approve", headers=auth(approver), json={})

    body = deliver_body(location_id, line_id, 1)
    unknown_line = await async_client.post(
        f"{url}/deliver",
        headers=auth(gaa_keeper),
        json=deliver_body(location_id, str(uuid.uuid4()), 1),
    )
    assert unknown_line.status_code == 422
    duplicate = await async_client.post(
        f"{url}/deliver",
        headers=auth(gaa_keeper),
        json={
            "location_id": location_id,
            "lines": body["lines"] * 2,
        },
    )
    assert duplicate.status_code == 422
    missing_location = await async_client.post(
        f"{url}/deliver",
        headers=auth(gaa_keeper),
        json=deliver_body(str(uuid.uuid4()), line_id, 1),
    )
    assert missing_location.status_code == 404

    retired = await async_client.patch(
        f"{API}/locations/{location_id}",
        headers=auth(gaa_keeper),
        json={"is_active": False},
    )
    assert retired.status_code == 200
    inactive = await async_client.post(
        f"{url}/deliver", headers=auth(gaa_keeper), json=body
    )
    assert inactive.status_code == 409

    stock = await async_client.get(f"{API}/stock", headers=auth(gaa_keeper))
    assert [row["quantity"] for row in stock.json()["data"]] == [30]
    state = await async_client.get(url, headers=auth(requester))
    assert state.json()["status"] == "APPROVED"
    assert state.json()["lines"][0]["delivered_quantity"] == 0


async def test_ledger_records_every_change_with_running_balance(
    db_async: AsyncSession, async_client: httpx.AsyncClient
) -> None:
    gaa_keeper = await keeper(db_async, "dept_ops", "gaa")
    item_id, location_id = await stock_item(async_client, gaa_keeper, "L-1", 10)
    other_item, _ = await stock_item(async_client, gaa_keeper, "L-2", 3)
    headers = auth(gaa_keeper)
    issue = await async_client.post(
        f"{API}/stock-movements",
        headers=headers,
        json={
            "item_id": item_id,
            "location_id": location_id,
            "kind": "ISSUE",
            "quantity": 4,
            "reason": "Damaged",
        },
    )
    assert issue.status_code == 201
    assert issue.json()["quantity_delta"] == -4
    assert issue.json()["balance_after"] == 6
    no_reason = await async_client.post(
        f"{API}/stock-movements",
        headers=headers,
        json={
            "item_id": item_id,
            "location_id": location_id,
            "kind": "ISSUE",
            "quantity": 1,
        },
    )
    assert no_reason.status_code == 422
    overdraw = await async_client.post(
        f"{API}/stock-movements",
        headers=headers,
        json={
            "item_id": item_id,
            "location_id": location_id,
            "kind": "ISSUE",
            "quantity": 7,
            "reason": "Too many",
        },
    )
    assert overdraw.status_code == 409
    negative = await async_client.post(
        f"{API}/stock-movements",
        headers=headers,
        json={
            "item_id": item_id,
            "location_id": location_id,
            "kind": "RECEIPT",
            "quantity": -1,
        },
    )
    assert negative.status_code == 422

    ledger = await async_client.get(
        f"{API}/stock-movements", headers=headers, params={"item_id": item_id}
    )
    rows = ledger.json()["data"]
    assert [(r["kind"], r["balance_after"]) for r in rows] == [
        ("ISSUE", 6),
        ("RECEIPT", 10),
    ]
    assert all(r["item_id"] == item_id for r in rows)
    assert other_item not in {r["item_id"] for r in rows}


@pytest.mark.parametrize(
    ("method", "path", "keys", "body"),
    [
        ("GET", "items", (), None),
        ("GET", "stock", (), None),
        ("GET", "stock-movements", (), None),
        ("GET", "requisitions", (), None),
        (
            "POST",
            "requisitions",
            ("stores.view",),
            {"lines": [{"item_id": str(uuid.uuid4()), "quantity": 1}]},
        ),
        (
            "POST",
            "items",
            ("stores.view", "stores.request", "stores.approve"),
            {"sku": "X", "name": "X", "category": "C", "unit": "ea"},
        ),
        (
            "POST",
            "locations",
            ("stores.view", "stores.request", "stores.approve"),
            {"code": "L", "name": "L"},
        ),
    ],
)
async def test_each_route_refuses_a_caller_without_its_key(
    db_async: AsyncSession,
    async_client: httpx.AsyncClient,
    method: str,
    path: str,
    keys: tuple[str, ...],
    body: dict[str, Any] | None,
) -> None:
    user = await staff(db_async, "dept_a", *keys)
    response = await async_client.request(
        method,
        f"{API}/{path}",
        headers=auth(user),
        json=body,
    )
    assert response.status_code == 403, response.text
