"""The alerts snapshot is one form value: it always fits, and it is read at issue."""

import json
from collections.abc import AsyncGenerator
from datetime import datetime, timedelta
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from src import advisory_snapshot, advisory_sources
from src.advisory_sources import ActiveWarning, ActiveWarnings
from src.forecasts import advisories
from src.main import app
from src.wxproducts import forecast_pdf, validation
from src.wxproducts.dependencies import ProductAuthor, get_author, get_session
from tests.wxproducts.test_authoring import actor as actor
from tests.wxproducts.test_authoring import weather_sessions as weather_sessions
from tests.wxproducts.test_public_products import insert_product, snapshot
from tests.wxproducts.test_public_products import weather_db as weather_db
from tests.wxproducts.test_validation import body, complete

PRODUCTS = "/api/v1/wxproducts/products"
LIMIT = 12_000
PLAIN = "Heavy rain over the north and west of the island. "
ODD = 'Pluie "forte" à Saint-André \\ 大雨 '


def full(text: str, length: int) -> str:
    return (text * (length // len(text) + 1))[:length]


def sources(monkeypatch, text: str, *, identifier: int) -> None:
    """Eight alerts and eight All Clears, every text as long as it can be."""
    warnings = [
        ActiveWarning(
            identifier=full(f"gms-{number}-", identifier),
            sent=datetime.now(validation.GRENADA),
            event=full(text, 255),
            certainty="Likely",
            severity="Severe",
            description=full(text, 12_000),
            instruction=full(text, 12_000),
            onset=None,
            effective=None,
            expires=None,
            parameters={
                "awareness_level": "3; orange; Severe",
                "GMS:product": full(text, 1000),
            },
            areas=tuple(full(text, 1000) for _ in range(8)),
        )
        for number in range(8)
    ]
    keys = ("area", "impacts", "response", "likelihood", "impact")
    start = datetime.now(validation.GRENADA) - timedelta(days=1)
    all_clears = [
        SimpleNamespace(
            id=uuid4(),
            kind="marine",
            revision=1,
            values={key: full(text, 12_000) for key in keys}
            | {"level": "Green", "notice": "All clear", "validTo": ""}
            # In force, so that they reach the snapshot.
            | {"validFrom": f"{start:%Y-%m-%dT%H:%M}"},
        )
        for _ in range(8)
    ]

    async def active(*_):
        return ActiveWarnings(warnings)

    async def published(*_, **__):
        return all_clears

    monkeypatch.setattr(advisory_sources, "active_warnings", active)
    monkeypatch.setattr(advisories.published_products, "list_current", published)


@pytest.mark.parametrize(
    ("text", "identifier"), [(PLAIN, 40), (ODD, 255)], ids=["ordinary", "largest"]
)
async def test_the_largest_snapshot_can_be_previewed_and_published(
    async_client: httpx.AsyncClient,
    weather_sessions,
    superuser_token_headers_async: dict[str, str],
    monkeypatch,
    text,
    identifier,
):
    assert weather_sessions is not None
    sources(monkeypatch, text, identifier=identifier)
    # The newest 05:00 issue that is not in the future.
    day = (datetime.now(validation.GRENADA) - timedelta(hours=5)).date()
    values = complete("marine-forecast") | {"issuedAt": f"{day}T05:00"}
    preview = {
        "kind": "marine-forecast",
        "values": values,
        "expectedRevision": 0,
        "changeSummary": "",
    }
    headers = superuser_token_headers_async
    for action in ("preview", "preview/pdf"):
        response = await async_client.post(
            f"{PRODUCTS}/{action}", headers=headers, json=preview
        )
        assert response.status_code == 200, response.text
    product = body("marine-forecast", values=values, action="publish")
    saved = await async_client.post(
        PRODUCTS, headers=headers, json=product.model_dump(mode="json")
    )
    assert saved.status_code == 200, saved.text
    stored = saved.json()["values"]["advisories"]
    assert len(stored) <= LIMIT
    data = json.loads(stored)
    in_force = [i for i in data["items"] if not advisory_snapshot.is_all_clear(i)]
    # Every alert is listed or counted; ordinary wording loses none.
    assert len(in_force) + data.get("omitted", 0) == 8
    if text == PLAIN:
        assert len(in_force) == 8
        cleared = data["items"][len(in_force) :]
        assert cleared
        assert all(item["areas"] == item["impacts"] == "" for item in cleared)
    for item in in_force:
        assert len(item["areas"]) <= 200
        assert item["areas"].endswith("…")


def test_clipped_areas_send_the_reader_to_the_full_text():
    item = {"title": "Flood", "areas": "St. Mark, St. John…"}
    values = {
        "advisories": json.dumps(
            {
                "capturedAt": "2026-09-24T10:55:00+00:00",
                "complete": True,
                "items": [item],
            }
        )
    }
    context = forecast_pdf.forecast_context("morning", values, status="", revision="r")
    assert context["advisories"][0]["clipped"]


@pytest.mark.parametrize(
    ("kind", "hour"), [("marine-forecast", 5), ("morning", 7)], ids=["marine", "land"]
)
async def test_bulletins_in_force_now_and_at_the_issue_are_both_kept(
    async_client: httpx.AsyncClient, weather_db: AsyncSession, actor, kind, hour
):
    today = datetime.now(validation.GRENADA).date()
    tomorrow = today + timedelta(days=1)
    begins_at_issue = snapshot(
        "marine",
        level="Green",
        issuedAt=f"{today}T00:00",
        validFrom=f"{tomorrow}T{hour:02}:00",
        validTo=f"{tomorrow}T23:00",
    )
    ends_before_issue = snapshot(
        "flood",
        level="Green",
        issuedAt=f"{today}T00:00",
        validFrom=f"{today}T00:00",
        validTo=f"{tomorrow}T00:30",
    )
    for product in (begins_at_issue, ends_before_issue):
        await insert_product(weather_db, product)

    async def override() -> AsyncGenerator[AsyncSession]:
        yield weather_db

    app.dependency_overrides[get_session] = override
    app.dependency_overrides[get_author] = lambda: ProductAuthor(actor, [kind])
    try:
        response = await async_client.post(
            f"{PRODUCTS}/preview",
            json={
                "kind": kind,
                "values": complete(kind) | {"issuedAt": f"{tomorrow}T{hour:02}:00"},
                "expectedRevision": 0,
                "changeSummary": "",
            },
        )
    finally:
        app.dependency_overrides.pop(get_session, None)
        app.dependency_overrides.pop(get_author, None)
    assert response.status_code == 200, response.text
    items = json.loads(response.json()["values"]["advisories"])["items"]
    # The forecast can be public before its hour, while the flood alert is in force.
    assert sorted(item["title"] for item in items) == ["Flood", "Marine"]
