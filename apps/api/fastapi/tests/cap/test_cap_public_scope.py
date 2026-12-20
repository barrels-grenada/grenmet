"""Security regression tests for the anonymous CAP public feeds.

Covers two hardening fixes:
- Public feeds must expose only ``scope == Public`` alerts. Restricted/Private
  alerts (which carry ``restriction``/``addresses`` targeting) must never surface
  on the unauthenticated endpoints.
- ``GET /api/v1/cap/catalogs`` must require authentication like every other
  authenticated CAP route.
"""

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from src.baseline.models import ApprovalPolicy
from src.cap.models import CapAlert, CapMessageType, CapStatus

pytestmark = pytest.mark.asyncio


async def _publish_alert(
    async_client: httpx.AsyncClient,
    headers: dict[str, str],
    approver_headers: dict[str, str],
    *,
    scope: str,
    restriction: str | None = None,
    addresses: list[str] | None = None,
    status: str = "Actual",
) -> str:
    """Create an alert, drive it through the lifecycle to PUBLISHED, and
    return its identifier."""
    payload = _alert_payload(scope=scope, restriction=restriction, addresses=addresses)
    payload["status"] = status

    create_response = await async_client.post(
        "/api/v1/cap/alerts", headers=headers, json=payload
    )
    assert create_response.status_code == 201, create_response.text
    alert_id: str = create_response.json()["id"]
    identifier: str = create_response.json()["identifier"]

    for action, body in (
        ("submit", {"note": "Ready"}),
        ("approve", {"note": "Approved"}),
        ("publish", {"note": "Published"}),
    ):
        response = await async_client.post(
            f"/api/v1/cap/alerts/{alert_id}/{action}",
            headers=approver_headers if action == "approve" else headers,
            json=body,
        )
        assert response.status_code == 200, response.text

    return identifier


async def test_restricted_alert_hidden_from_public_feeds(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
    second_superuser_headers_async: dict[str, str],
) -> None:
    # Explicit single-actor policy for publication/feed tests.
    db_async.add(ApprovalPolicy(key="cap", allow_self_approval=True))
    await db_async.commit()
    public_id = await _publish_alert(
        async_client,
        superuser_token_headers_async,
        second_superuser_headers_async,
        scope="Public",
    )
    restricted_id = await _publish_alert(
        async_client,
        superuser_token_headers_async,
        second_superuser_headers_async,
        scope="Restricted",
        restriction="Emergency responders only",
    )

    # Public alert IS visible; restricted alert is NOT, on the list feed.
    list_response = await async_client.get("/api/cap/alerts")
    assert list_response.status_code == 200
    identifiers = {item["identifier"] for item in list_response.json()["data"]}
    assert public_id in identifiers
    assert restricted_id not in identifiers

    # Restricted alert is not addressable by identifier.
    detail_response = await async_client.get(f"/api/cap/alerts/{restricted_id}")
    assert detail_response.status_code == 404

    # Restricted alert's raw signed XML snapshot is not served.
    xml_response = await async_client.get(f"/api/cap/{restricted_id}.xml")
    assert xml_response.status_code == 404

    # Control: the public alert's XML IS served.
    public_xml = await async_client.get(f"/api/cap/{public_id}.xml")
    assert public_xml.status_code == 200


async def test_private_alert_hidden_from_public_feeds(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
    second_superuser_headers_async: dict[str, str],
) -> None:
    # Explicit single-actor policy for publication/feed tests.
    db_async.add(ApprovalPolicy(key="cap", allow_self_approval=True))
    await db_async.commit()
    private_id = await _publish_alert(
        async_client,
        superuser_token_headers_async,
        second_superuser_headers_async,
        scope="Private",
        addresses=["ops@example.com"],
    )

    list_response = await async_client.get("/api/cap/alerts")
    assert list_response.status_code == 200
    identifiers = {item["identifier"] for item in list_response.json()["data"]}
    assert private_id not in identifiers

    detail_response = await async_client.get(f"/api/cap/alerts/{private_id}")
    assert detail_response.status_code == 404


async def test_catalogs_requires_authentication(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
) -> None:
    _ = db_async
    anon_response = await async_client.get("/api/v1/cap/catalogs")
    assert anon_response.status_code == 401

    auth_response = await async_client.get(
        "/api/v1/cap/catalogs", headers=superuser_token_headers_async
    )
    assert auth_response.status_code == 200
    assert "Public" in auth_response.json()["scopes"]


def _alert_payload(
    *,
    scope: str,
    restriction: str | None = None,
    addresses: list[str] | None = None,
) -> dict[str, Any]:
    now = datetime.now(UTC)
    return {
        "sender": "cap@example.com",
        "sent": now.isoformat(),
        "status": "Actual",
        "msg_type": "Alert",
        "scope": scope,
        "restriction": restriction,
        "addresses": addresses or [],
        "info": [
            {
                "language": "en",
                "categories": ["Met"],
                "event": "Heavy Rainfall",
                "urgency": "Expected",
                "severity": "Severe",
                "certainty": "Likely",
                "effective": now.isoformat(),
                "onset": (now + timedelta(minutes=30)).isoformat(),
                "expires": (now + timedelta(hours=6)).isoformat(),
                "headline": "Heavy rainfall warning",
                "description": "Heavy rainfall is expected across Grenada.",
                "instruction": "Monitor official updates.",
                "areas": [
                    {
                        "kind": "POLYGON",
                        "area_desc": "Grenada",
                        "polygons": [
                            [
                                [-61.8, 12.0],
                                [-61.7, 12.2],
                                [-61.6, 12.1],
                                [-61.8, 12.0],
                            ]
                        ],
                    }
                ],
            }
        ],
    }


async def test_override_reason_stays_internal(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
) -> None:
    """The escalation override reason is for staff and audit only (owner decision)."""
    db_async.add(ApprovalPolicy(key="cap", allow_self_approval=True))
    await db_async.commit()
    secret = "Forecaster judgement: radar trend outranks the matrix"
    payload = _alert_payload(scope="Public")
    payload["info"][0]["parameters"] = [
        {"value_name": "GMS:override-reason", "value": secret},
        {"value_name": "awareness_level", "value": "3; orange; Severe"},
    ]
    created = await async_client.post(
        "/api/v1/cap/alerts", headers=superuser_token_headers_async, json=payload
    )
    assert created.status_code == 201, created.text
    alert_id, identifier = created.json()["id"], created.json()["identifier"]
    for action in ("submit", "approve", "publish"):
        response = await async_client.post(
            f"/api/v1/cap/alerts/{alert_id}/{action}",
            headers=superuser_token_headers_async,
            json={"note": "go"},
        )
        assert response.status_code == 200, response.text

    for url in (
        "/api/cap/latest-active",
        "/api/cap/alerts",
        "/api/cap/past",
        f"/api/cap/alerts/{identifier}",
        f"/api/cap/{identifier}.xml",
    ):
        response = await async_client.get(url)
        assert response.status_code == 200, url
        assert identifier in response.text or url.endswith("past"), url
        assert secret not in response.text, url
        assert "override-reason" not in response.text, url

    admin = await async_client.get(
        f"/api/v1/cap/alerts/{alert_id}", headers=superuser_token_headers_async
    )
    assert secret in admin.text

    copy = await async_client.post(
        f"/api/v1/cap/alerts/{alert_id}/duplicate",
        headers=superuser_token_headers_async,
    )
    assert copy.status_code in (200, 201), copy.text
    names = [p["value_name"] for p in copy.json()["info"][0]["parameters"]]
    assert "GMS:override-reason" not in names
    assert "awareness_level" in names


@pytest.mark.parametrize("status", ["Test", "Exercise", "System"])
async def test_non_actual_public_alert_never_reaches_public_reads(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
    second_superuser_headers_async: dict[str, str],
    status: str,
) -> None:
    """The desk can publish a Public Test/Exercise alert (it is exempt from the
    Actual-only pre-publish rules), so every anonymous read must drop it (#4299)."""
    db_async.add(ApprovalPolicy(key="cap", allow_self_approval=True))
    await db_async.commit()
    actual_id = await _publish_alert(
        async_client,
        superuser_token_headers_async,
        second_superuser_headers_async,
        scope="Public",
    )
    other_id = await _publish_alert(
        async_client,
        superuser_token_headers_async,
        second_superuser_headers_async,
        scope="Public",
        status=status,
    )

    for url in (
        "/api/cap/latest-active",
        "/api/cap/alerts",
        "/api/cap/alerts.geojson",
        "/api/cap/active-map",
        "/api/cap/rss.xml",
    ):
        response = await async_client.get(url)
        assert response.status_code == 200, url
        assert actual_id in response.text, url
        assert other_id not in response.text, url

    for url in (f"/api/cap/alerts/{other_id}", f"/api/cap/{other_id}.xml"):
        assert (await async_client.get(url)).status_code == 404, url
    assert (await async_client.get(f"/api/cap/{actual_id}.xml")).status_code == 200


async def test_non_actual_alert_absent_from_past_and_replacement_links(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
    second_superuser_headers_async: dict[str, str],
) -> None:
    """/past and the replaced-by link also ignore non-Actual alerts (#4299)."""
    db_async.add(ApprovalPolicy(key="cap", allow_self_approval=True))
    await db_async.commit()
    headers = superuser_token_headers_async
    ids: dict[str, tuple[str, str]] = {}
    for label, status in (("actual", "Actual"), ("test", "Test")):
        identifier = await _publish_alert(
            async_client,
            headers,
            second_superuser_headers_async,
            scope="Public",
            status=status,
        )
        alert_id = (
            await db_async.execute(
                select(CapAlert.id).where(CapAlert.identifier == identifier)
            )
        ).scalar_one()
        cancelled = await async_client.post(
            f"/api/v1/cap/alerts/{alert_id}/cancel",
            headers=headers,
            json={"note": "Ended"},
        )
        assert cancelled.status_code == 200, cancelled.text
        ids[label] = (identifier, str(alert_id))

    past = await async_client.get("/api/cap/past")
    assert past.status_code == 200
    assert ids["actual"][0] in past.text
    assert ids["test"][0] not in past.text

    # A published Update that is not Actual must not become the replacement.
    original = await _publish_alert(
        async_client, headers, second_superuser_headers_async, scope="Public"
    )
    original_id = (
        await db_async.execute(
            select(CapAlert.id).where(CapAlert.identifier == original)
        )
    ).scalar_one()
    issued = await async_client.post(
        f"/api/v1/cap/alerts/{original_id}/updates", headers=headers
    )
    assert issued.status_code in (200, 201), issued.text
    update_id, update_identifier = issued.json()["id"], issued.json()["identifier"]
    for action in ("submit", "approve", "publish"):
        response = await async_client.post(
            f"/api/v1/cap/alerts/{update_id}/{action}",
            headers=headers,
            json={"note": "go"},
        )
        assert response.status_code == 200, response.text
    before = await async_client.get(f"/api/cap/alerts/{original}")
    assert before.json()["replaced_by_identifier"] == update_identifier
    await db_async.execute(
        update(CapAlert)
        .where(CapAlert.identifier == update_identifier)
        .values(status=CapStatus.TEST)
    )
    await db_async.commit()
    after = await async_client.get(f"/api/cap/alerts/{original}")
    assert after.json()["replaced_by_identifier"] is None


@pytest.mark.parametrize("status", ["Exercise", "Test"])
async def test_desk_reads_xml_of_non_actual_alert_public_still_404(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
    second_superuser_headers_async: dict[str, str],
    normal_user_token_headers_async: dict[str, str],
    status: str,
) -> None:
    """The desk link works for every status; the public feed stays Actual-only."""
    db_async.add(ApprovalPolicy(key="cap", allow_self_approval=True))
    await db_async.commit()
    identifier = await _publish_alert(
        async_client,
        superuser_token_headers_async,
        second_superuser_headers_async,
        scope="Public",
        status=status,
    )
    alert_id = (
        await db_async.execute(
            select(CapAlert.id).where(CapAlert.identifier == identifier)
        )
    ).scalar_one()
    url = f"/api/v1/cap/alerts/{alert_id}/xml"

    desk = await async_client.get(url, headers=superuser_token_headers_async)
    assert desk.status_code == 200, desk.text
    assert desk.headers["content-type"].startswith("application/xml")
    assert identifier in desk.text
    assert f"<status>{status}</status>" in desk.text

    assert (await async_client.get(f"/api/cap/{identifier}.xml")).status_code == 404
    assert (await async_client.get(url)).status_code == 401
    refused = await async_client.get(url, headers=normal_user_token_headers_async)
    assert refused.status_code == 403
    missing = await async_client.get(
        f"/api/v1/cap/alerts/{uuid.uuid4()}/xml",
        headers=superuser_token_headers_async,
    )
    assert missing.status_code == 404


async def test_desk_xml_of_unpublished_draft_is_a_preview(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    created = await async_client.post(
        "/api/v1/cap/alerts",
        headers=superuser_token_headers_async,
        json=_alert_payload(scope="Public"),
    )
    assert created.status_code == 201, created.text
    response = await async_client.get(
        f"/api/v1/cap/alerts/{created.json()['id']}/xml",
        headers=superuser_token_headers_async,
    )
    assert response.status_code == 200, response.text
    assert created.json()["identifier"] in response.text


async def test_desk_alert_links_forward_to_its_cancel_message(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
    second_superuser_headers_async: dict[str, str],
) -> None:
    """A cancelled Exercise alert names its Cancel message, and that message is
    listed as published (the board's In effect column) (#918)."""
    db_async.add(ApprovalPolicy(key="cap", allow_self_approval=True))
    await db_async.commit()
    headers = superuser_token_headers_async
    identifier = await _publish_alert(
        async_client,
        headers,
        second_superuser_headers_async,
        scope="Public",
        status="Exercise",
    )
    alert_id = (
        await db_async.execute(
            select(CapAlert.id).where(CapAlert.identifier == identifier)
        )
    ).scalar_one()
    before = await async_client.get(f"/api/v1/cap/alerts/{alert_id}", headers=headers)
    assert before.json()["cancelled_by_identifier"] is None
    cancelled = await async_client.post(
        f"/api/v1/cap/alerts/{alert_id}/cancel", headers=headers, json={"note": "Over"}
    )
    assert cancelled.status_code == 200, cancelled.text

    cancel_identifier = (
        await db_async.execute(
            select(CapAlert.identifier).where(
                CapAlert.msg_type == CapMessageType.CANCEL
            )
        )
    ).scalar_one()
    original = await async_client.get(f"/api/v1/cap/alerts/{alert_id}", headers=headers)
    assert original.status_code == 200
    assert original.json()["lifecycle_state"] == "CANCELLED"
    assert original.json()["cancelled_by_identifier"] == cancel_identifier

    listed = await async_client.get(
        "/api/v1/cap/alerts",
        headers=headers,
        params={"lifecycle_state": "PUBLISHED"},
    )
    assert listed.status_code == 200, listed.text
    assert cancel_identifier in {item["identifier"] for item in listed.json()["data"]}
