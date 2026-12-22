"""The impact-based matrix on raise-to-warning: the CAP escalation reads the library.

The matrix, suggestions and library lookups are tested in
``tests/hazard_library/test_ibf.py``; these need the CAP desk (``escalation.py``)
and the weather database fixtures that live under ``tests/cap``.
"""

import uuid
from uuid import UUID

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src.cap.escalation import (
    IBF_LIBRARY,
    IMPACT_PARAMETER,
    LIKELIHOOD_PARAMETER,
    OVERRIDE_REASON,
    SUGGESTED_COLOUR,
)
from src.hazard_library import profiles
from src.hazard_library.schemas import CapProfileSave
from src.wxproducts import service
from tests.factories import make_user
from tests.hazard_library.test_ibf import CUSTOM_GRID, with_matrix_content
from tests.wxproducts.test_validation import body, complete

pytestmark = pytest.mark.asyncio

URL = "/api/v1/cap/escalations"


async def saved_flood(weather_sessions, actor, **values: str) -> UUID:
    payload = body("flood", action="draft", values={**complete("flood"), **values})
    async with weather_sessions() as session:
        await service.write_product(session, payload, actor)
    return payload.id


def request(product_id: UUID, level: str, reason: str | None = None) -> dict:
    data = {"product_id": str(product_id), "revision": 1, "awareness_level": level}
    if reason is not None:
        data["override_reason"] = reason
    return data


def parameters(alert: dict) -> dict[str, str]:
    return {p["value_name"]: p["value"] for p in alert["info"][0]["parameters"]}


async def raised(
    async_client: httpx.AsyncClient, headers: dict[str, str], product_id: UUID, **kw
) -> httpx.Response:
    return await async_client.post(URL, headers=headers, json=request(product_id, **kw))


async def test_the_matching_colour_needs_no_reason_and_is_recorded(
    async_client: httpx.AsyncClient,
    weather_sessions,
    actor,
    superuser_token_headers_async: dict[str, str],
) -> None:
    product_id = await saved_flood(
        weather_sessions, actor, likelihood="High", impact="Significant"
    )
    response = await raised(
        async_client, superuser_token_headers_async, product_id, level="orange"
    )
    assert response.status_code == 201, response.text
    alert = (
        await async_client.get(
            f"/api/v1/cap/alerts/{response.json()['alert_id']}",
            headers=superuser_token_headers_async,
        )
    ).json()
    values = parameters(alert)
    assert values[LIKELIHOOD_PARAMETER] == "High"
    assert values[IMPACT_PARAMETER] == "Significant"
    assert values[SUGGESTED_COLOUR] == "orange"
    assert OVERRIDE_REASON not in values
    assert IBF_LIBRARY not in values


async def test_a_different_colour_needs_a_reason_that_is_recorded(
    async_client: httpx.AsyncClient,
    weather_sessions,
    actor,
    superuser_token_headers_async: dict[str, str],
) -> None:
    product_id = await saved_flood(
        weather_sessions, actor, likelihood="Low", impact="Minor"
    )  # the matrix says green
    for reason in (None, "too short"):
        refused = await raised(
            async_client,
            superuser_token_headers_async,
            product_id,
            level="red",
            reason=reason,
        )
        assert refused.status_code == 422, refused.text
        assert "matrix suggests green" in refused.text
    why = "Observed 90 mm in 2 hours upstream; forecaster judgement"
    created = await raised(
        async_client,
        superuser_token_headers_async,
        product_id,
        level="red",
        reason=why,
    )
    assert created.status_code == 201, created.text
    alert = (
        await async_client.get(
            f"/api/v1/cap/alerts/{created.json()['alert_id']}",
            headers=superuser_token_headers_async,
        )
    ).json()
    values = parameters(alert)
    assert values[SUGGESTED_COLOUR] == "green"
    assert values[OVERRIDE_REASON] == why


async def test_an_alert_without_a_valid_likelihood_and_impact_needs_no_reason(
    async_client: httpx.AsyncClient,
    weather_sessions,
    actor,
    superuser_token_headers_async: dict[str, str],
) -> None:
    product_id = await saved_flood(weather_sessions, actor, likelihood="", impact="")
    response = await raised(
        async_client, superuser_token_headers_async, product_id, level="yellow"
    )
    assert response.status_code == 201, response.text
    alert = (
        await async_client.get(
            f"/api/v1/cap/alerts/{response.json()['alert_id']}",
            headers=superuser_token_headers_async,
        )
    ).json()
    values = parameters(alert)
    assert SUGGESTED_COLOUR not in values
    assert OVERRIDE_REASON not in values


async def test_the_approved_library_and_its_grid_decide_the_suggestion(
    async_client: httpx.AsyncClient,
    weather_sessions,
    actor,
    db_async: AsyncSession,
    superuser_token_headers_async: dict[str, str],
) -> None:
    author = await make_user(db_async, superuser=True)
    reviewer = await make_user(db_async, superuser=True)
    saved = await profiles.save_version(
        db_async,
        author,
        "ibf-flood",
        CapProfileSave(definition=with_matrix_content(matrix={"cells": CUSTOM_GRID})),
    )
    approved = await profiles.approve(db_async, reviewer, saved.id)
    assert isinstance(approved.id, uuid.UUID)
    # WMO says orange for Medium x Significant; the library's own grid says yellow.
    product_id = await saved_flood(
        weather_sessions, actor, likelihood="Medium", impact="Significant"
    )
    refused = await raised(
        async_client, superuser_token_headers_async, product_id, level="orange"
    )
    assert refused.status_code == 422, refused.text
    assert "matrix suggests yellow" in refused.text
    created = await raised(
        async_client, superuser_token_headers_async, product_id, level="yellow"
    )
    assert created.status_code == 201, created.text
    alert = (
        await async_client.get(
            f"/api/v1/cap/alerts/{created.json()['alert_id']}",
            headers=superuser_token_headers_async,
        )
    ).json()
    assert parameters(alert)[IBF_LIBRARY] == "ibf-flood:v1"
