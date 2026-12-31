from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.baseline.models import ApprovalPolicy
from src.cap.models import CapIntegrationStatus, CapMqttBroker

pytestmark = pytest.mark.asyncio


async def test_duplicate_preserves_stored_utc_times(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    payload = _alert_payload()
    # Still to come: a time that has passed is not copied (test_cap_lineage.py).
    payload["info"][0]["effective"] = payload["info"][0]["onset"]
    created = await async_client.post(
        "/api/v1/cap/alerts", headers=superuser_token_headers_async, json=payload
    )
    assert created.status_code == 201, created.text
    original = created.json()
    duplicate = await async_client.post(
        f"/api/v1/cap/alerts/{original['id']}/duplicate",
        headers=superuser_token_headers_async,
    )
    assert duplicate.status_code == 200, duplicate.text
    for key in ("effective", "onset", "expires"):
        assert duplicate.json()["info"][0][key] == original["info"][0][key]


@pytest.mark.parametrize(
    ("original_status", "copy_status"),
    [
        ("Exercise", "Exercise"),
        ("Test", "Test"),
        # A copy of a real warning starts as Draft, so nobody issues one by accident.
        ("Actual", "Draft"),
        ("System", "Draft"),
        ("Draft", "Draft"),
    ],
)
async def test_duplicate_keeps_a_drill_a_drill_and_never_copies_actual(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
    original_status: str,
    copy_status: str,
) -> None:
    created = await async_client.post(
        "/api/v1/cap/alerts",
        headers=superuser_token_headers_async,
        json={**_alert_payload(), "status": original_status},
    )
    assert created.status_code == 201, created.text
    duplicate = await async_client.post(
        f"/api/v1/cap/alerts/{created.json()['id']}/duplicate",
        headers=superuser_token_headers_async,
    )
    assert duplicate.status_code == 200, duplicate.text
    assert duplicate.json()["status"] == copy_status
    assert duplicate.json()["lifecycle_state"] == "DRAFT"


async def test_cap_mixed_offsets_return_validation_error(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    payload = _alert_payload()
    payload["info"][0]["effective"] = "2026-09-23T12:00:00"
    payload["info"][0]["expires"] = "2026-09-23T14:00:00Z"
    response = await async_client.post(
        "/api/v1/cap/alerts", headers=superuser_token_headers_async, json=payload
    )
    assert response.status_code == 422, response.text


async def test_cap_workflow_publish_public_outputs_and_jobs(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
    second_superuser_headers_async: dict[str, str],
) -> None:
    # Explicit single-actor policy for publication/feed tests.
    db_async.add(ApprovalPolicy(key="cap", allow_self_approval=True))
    await db_async.commit()
    payload = _alert_payload()

    create_response = await async_client.post(
        "/api/v1/cap/alerts",
        headers=superuser_token_headers_async,
        json=payload,
    )
    assert create_response.status_code == 201
    alert = create_response.json()
    alert_id = alert["id"]
    identifier = alert["identifier"]

    validate_response = await async_client.post(
        f"/api/v1/cap/alerts/{alert_id}/validate",
        headers=superuser_token_headers_async,
    )
    assert validate_response.status_code == 200
    assert validate_response.json()["is_valid"] is True

    submit_response = await async_client.post(
        f"/api/v1/cap/alerts/{alert_id}/submit",
        headers=superuser_token_headers_async,
        json={"note": "Ready for approval"},
    )
    assert submit_response.status_code == 200
    assert submit_response.json()["lifecycle_state"] == "SUBMITTED"

    approve_response = await async_client.post(
        f"/api/v1/cap/alerts/{alert_id}/approve",
        headers=second_superuser_headers_async,
        json={"note": "Approved"},
    )
    assert approve_response.status_code == 200
    assert approve_response.json()["lifecycle_state"] == "APPROVED"

    publish_response = await async_client.post(
        f"/api/v1/cap/alerts/{alert_id}/publish",
        headers=superuser_token_headers_async,
        json={"note": "Published"},
    )
    assert publish_response.status_code == 200
    assert publish_response.json()["alert"]["lifecycle_state"] == "PUBLISHED"
    assert publish_response.json()["snapshot"]["content_hash"]

    xml_response = await async_client.get(f"/api/cap/{identifier}.xml")
    assert xml_response.status_code == 200
    assert "<msgType>Alert</msgType>" in xml_response.text
    assert "<headline>Heavy rainfall warning</headline>" in xml_response.text

    rss_response = await async_client.get("/api/cap/rss.xml")
    assert rss_response.status_code == 200
    assert "Heavy rainfall warning" in rss_response.text

    geojson_response = await async_client.get("/api/cap/alerts.geojson")
    assert geojson_response.status_code == 200
    assert (
        geojson_response.json()["features"][0]["properties"]["identifier"] == identifier
    )

    integrations_response = await async_client.get(
        "/api/v1/cap/integrations",
        headers=superuser_token_headers_async,
    )
    assert integrations_response.status_code == 200
    # Seven queued channels; MQTT and WIS2 are not queued (not configured).
    kinds = {item["kind"] for item in integrations_response.json()["job_events"]}
    assert len(kinds) == 7
    assert not kinds & {"publish.mqtt", "publish.wis2box"}
    # The board links a failed job to its alert and says when it failed.
    for item in integrations_response.json()["job_events"]:
        assert item["alert_id"]
        assert item["updated_at"]


def _alert_payload() -> dict[str, Any]:
    now = datetime.now(UTC)
    return {
        "sender": "cap@example.com",
        "sent": now.isoformat(),
        "status": "Actual",
        "msg_type": "Alert",
        "scope": "Public",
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


async def test_integrations_report_mqtt_and_wis2_as_not_configured(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
    db_async: AsyncSession,
) -> None:
    db_async.add(
        CapMqttBroker(
            name="Test broker",
            host="broker.example.test",
            port=1883,
            topic="cap/test",
            status=CapIntegrationStatus.ACTIVE,
        )
    )
    await db_async.commit()

    resp = await async_client.get(
        "/api/v1/cap/integrations", headers=superuser_token_headers_async
    )

    assert resp.status_code == 200, resp.text
    body = resp.json()
    channels = {item["kind"]: item["status"] for item in body["publish_channels"]}
    assert channels == {
        "publish.wis2box": "not_configured",
        "publish.mqtt": "not_configured",
    }
    assert body["mqtt_brokers"]
    assert all(item["delivery"] == "not_configured" for item in body["mqtt_brokers"])


async def test_cap_unknown_predefined_area_is_a_client_error(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    payload = _alert_payload()
    payload["info"][0]["areas"][0]["predefined_area_id"] = (
        "00000000-0000-4000-8000-000000000001"
    )
    response = await async_client.post(
        "/api/v1/cap/alerts", headers=superuser_token_headers_async, json=payload
    )
    assert response.status_code == 422, response.text
