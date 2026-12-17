"""The delivery route through the HTTP client (#907)."""

import uuid

import httpx
import pytest

from tests.cap.test_cap_api import _alert_payload

pytestmark = pytest.mark.asyncio


async def test_get_delivery_over_http(
    async_client: httpx.AsyncClient,
    superuser_token_headers_async: dict[str, str],
) -> None:
    created = await async_client.post(
        "/api/v1/cap/alerts",
        headers=superuser_token_headers_async,
        json=_alert_payload(),
    )
    assert created.status_code == 201, created.text
    alert_id = created.json()["id"]
    url = f"/api/v1/cap/alerts/{alert_id}/delivery"

    response = await async_client.get(url, headers=superuser_token_headers_async)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["alert_id"] == alert_id
    keys = [c["key"] for c in body["channels"]]
    assert keys == ["public_feed", "email", "push", "webhooks", "social", "wis2box"]
    # A draft has gone nowhere.
    assert body["channels"][0]["status"] == "not_queued"

    assert (await async_client.get(url)).status_code == 401
    missing = await async_client.get(
        f"/api/v1/cap/alerts/{uuid.uuid4()}/delivery",
        headers=superuser_token_headers_async,
    )
    assert missing.status_code == 404
