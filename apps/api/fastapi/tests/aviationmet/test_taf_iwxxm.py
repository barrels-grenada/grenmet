"""IWXXM document of an issued TAF, AMD or CNL (#4101, ``src/iwxxm`` platform module)."""

from typing import Any

import httpx
import pytest
from defusedxml import ElementTree as safe_et
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from src.aviationmet import service_taf
from src.aviationmet.models import Taf
from tests.aviationmet.test_taf import (
    TAFS,
    _check,
    _draft,
    _issue,
    _issued,
)
from tests.aviationmet.test_warning_routes import World, _world
from tests.iwxxm_support import require_schemas

pytestmark = pytest.mark.asyncio

NS = {"iwxxm": "http://icao.int/iwxxm/2025-2", "gml": "http://www.opengis.net/gml/3.2"}


async def _get(
    client: httpx.AsyncClient, world: World, taf_id: str, user: Any = None
) -> httpx.Response:
    return await client.get(
        f"{TAFS}/{taf_id}/iwxxm", headers=world.h(user or world.forecaster)
    )


async def test_an_issued_taf_has_a_valid_iwxxm_document(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    require_schemas()
    world = await _world(db_async)
    taf_id = await _issued(async_client, world)
    response = await _get(async_client, world, taf_id)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["taf_id"] == taf_id
    assert body["message_type"] == "TAF"
    assert body["version"] == "2025-2"
    assert body["errors"] == []
    assert body["valid"] is True
    assert body["schematron"] == "passed"
    root = safe_et.fromstring(body["xml"])
    assert root.tag == f"{{{NS['iwxxm']}}}TAF"
    assert root.get("reportStatus") == "NORMAL"
    designator = root.find(".//{http://www.aixm.aero/schema/5.1.1}designator")
    assert designator is not None
    assert designator.text == "TGPY"


async def test_the_document_matches_the_taf_as_issued(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    taf_id = await _issued(async_client, world)
    body = (await _get(async_client, world, taf_id)).json()
    assert body["xml"] is not None
    root = safe_et.fromstring(body["xml"].split("?>\n")[-1])
    shown = (
        await async_client.get(f"{TAFS}/{taf_id}", headers=world.h(world.forecaster))
    ).json()
    start = root.find(".//iwxxm:validPeriod//gml:beginPosition", NS)
    assert start is not None
    assert start.text == shown["valid_from"].replace("+00:00", "Z")[:19] + "Z"
    assert root.findall(".//iwxxm:changeForecast", NS)


async def test_an_amendment_has_amendment_status(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    original = await _issued(async_client, world)
    amd = (
        await async_client.post(
            f"{TAFS}/{original}/amend",
            headers=world.h(world.forecaster),
            json={"reason": "Wind shift"},
        )
    ).json()
    assert (await _check(async_client, world, amd["id"])).status_code == 200
    assert (await _issue(async_client, world, amd["id"])).status_code == 200
    body = (await _get(async_client, world, amd["id"])).json()
    assert body["message_type"] == "AMD"
    root = safe_et.fromstring(body["xml"].split("?>\n")[-1])
    assert root.get("reportStatus") == "AMENDMENT"
    # The superseded original still has its own document.
    assert (await _get(async_client, world, original)).status_code == 200


async def test_a_cnl_is_a_cancel_report(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    original = await _issued(async_client, world)
    cnl = (
        await async_client.post(
            f"{TAFS}/{original}/cancel",
            headers=world.h(world.forecaster),
            json={"reason": "Aerodrome closed"},
        )
    ).json()
    assert cnl["text"].startswith("TAF AMD TGPY ")
    body = (await _get(async_client, world, cnl["id"])).json()
    assert body["message_type"] == "CNL"
    assert body["errors"] == [] or all("XSD" not in e for e in body["errors"])
    root = safe_et.fromstring(body["xml"].split("?>\n")[-1])
    assert root.get("isCancelReport") == "true"
    assert root.find("iwxxm:cancelledReportValidPeriod", NS) is not None
    assert root.find("iwxxm:baseForecast", NS) is None


async def test_a_draft_or_checked_taf_has_no_document(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    draft = await _draft(async_client, world)
    assert (await _get(async_client, world, draft["id"])).status_code == 409
    assert (await _check(async_client, world, draft["id"])).status_code == 200
    refused = await _get(async_client, world, draft["id"])
    assert refused.status_code == 409, refused.text
    assert "issued" in refused.json()["detail"]


async def test_the_document_is_refused_without_the_read_key_or_for_another_org(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    other = await _world(db_async)
    taf_id = await _issued(async_client, world)
    assert (await _get(async_client, world, taf_id, world.plain)).status_code == 403
    assert (await async_client.get(f"{TAFS}/{taf_id}/iwxxm")).status_code in {401, 403}
    hidden = await async_client.get(
        f"{TAFS}/{taf_id}/iwxxm", headers=other.h(other.forecaster)
    )
    assert hidden.status_code == 404, hidden.text
    assert (await _get(async_client, world, "taf_missing")).status_code == 404


async def test_an_unreadable_issued_text_is_an_invalid_record_not_an_error(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    taf_id = await _issued(async_client, world)
    await db_async.execute(
        update(Taf).where(Taf.id == taf_id).values(issued_text="TAF nonsense=")
    )
    await db_async.commit()
    response = await _get(async_client, world, taf_id)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["xml"] is None
    assert body["valid"] is False
    assert body["errors"][0].startswith("TAF not encoded")


async def test_an_encoder_crash_is_an_invalid_record_not_a_500(
    async_client: httpx.AsyncClient,
    db_async: AsyncSession,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    world = await _world(db_async)
    taf_id = await _issued(async_client, world)

    def crash(**_: object) -> dict[str, Any]:
        raise RuntimeError("boom")

    monkeypatch.setattr(service_taf.iwxxm_taf, "record_for_taf", crash)
    response = await _get(async_client, world, taf_id)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["valid"] is False
    assert body["errors"] == [service_taf.IWXXM_ENCODER_FAILED]


async def test_the_feed_does_not_change_the_row(
    async_client: httpx.AsyncClient, db_async: AsyncSession
) -> None:
    world = await _world(db_async)
    taf_id = await _issued(async_client, world)
    before = (
        await async_client.get(f"{TAFS}/{taf_id}", headers=world.h(world.forecaster))
    ).json()
    await _get(async_client, world, taf_id)
    after = (
        await async_client.get(f"{TAFS}/{taf_id}", headers=world.h(world.forecaster))
    ).json()
    assert before == after


async def test_the_cancellation_header_is_mapped_for_the_encoder() -> None:
    cnl = Taf(message_type="CNL", issued_text="TAF CNL TGPY 151600Z 1518/1618 CNL=")
    assert service_taf.iwxxm_source_text(cnl) == "TAF AMD TGPY 151600Z 1518/1618 CNL="
    original = Taf(message_type="TAF", issued_text="TAF TGPY 151600Z 1518/1618 NIL=")
    assert service_taf.iwxxm_source_text(original).startswith("TAF TGPY ")
