from datetime import UTC, date, datetime

import pytest
from pydantic import SecretStr

from src.auth.browser import get_browser_or_token_user
from src.auth.models import User
from src.main import app
from src.wxwatch.alerts import ONE_OFF_SOURCES
from src.wxwatch.config import wxwatch_settings
from src.wxwatch.public_router import SOURCES
from tests.wxwatch.test_gallery import image_database as image_database

HEADERS = {"Authorization": "Bearer " + "model-monitoring-" + "x" * 40}
BASE = "/api/v1/wxwatch"


@pytest.mark.no_db_reset
async def test_sheet_dates_are_browsable_but_never_observations(
    async_client, image_database, monkeypatch
):
    assert image_database is None
    monkeypatch.setattr(wxwatch_settings, "LOCAL_IMAGES_DIR", None)
    token = HEADERS["Authorization"].removeprefix("Bearer ")
    monkeypatch.setattr(wxwatch_settings, "INGEST_TOKEN", SecretStr(token))

    async def run(source):
        response = await async_client.post(
            BASE + "/runs", json={"source": source}, headers=HEADERS
        )
        assert response.status_code == 200, response.text
        return response.json()["id"]

    def payload(run_id, source, name, **values):
        return {
            "run_id": run_id,
            "storage_path": f"{source}/{name}",
            "name": name,
            "image_url": f"local-import:{source}/{name}",
            "checksum": name,
            "fetched_at": "2026-12-31T00:00:00Z",
        } | values

    async def send(body):
        return await async_client.post(BASE + "/ingest", json=body, headers=HEADERS)

    sheet = {"observation_time": "2019-01-15T00:00:00Z", "time_basis": "sheet_date"}
    ours = await run("model_monitoring")
    for name, values in (("dated.png", sheet), ("undated.png", {})):
        response = await send(payload(ours, "model_monitoring", name, **values))
        assert response.status_code == 200, response.text
    month = payload(
        ours,
        "model_monitoring",
        "month.png",
        raw_metadata={"sheet_month": "2018-03"},
    )
    assert (await send(month)).status_code == 200
    claimed = sheet | {"time_basis": "source_observation"}
    response = await send(payload(ours, "model_monitoring", "claimed.png", **claimed))
    assert response.status_code == 422
    other = await run("cimss")
    assert (await send(payload(other, "cimss", "x.png", **sheet))).status_code == 422

    app.dependency_overrides[get_browser_or_token_user] = lambda: User(
        email="staff@example.test"
    )
    try:

        async def browse(**params):
            response = await async_client.get(
                BASE + "/archive",
                params={"source": "model_monitoring"} | params,
            )
            assert response.status_code == 200, response.text
            return response.json()["items"]

        found = await browse(start="2019-01-15", end="2019-01-15")
        assert [(i["title"], i["observed_at"]) for i in found] == [
            ("Model Monitoring 2019", None)
        ]
        assert datetime.fromisoformat(found[0]["nominal_time"]) == datetime(
            2019, 1, 15, tzinfo=UTC
        )
        unknown = await browse(unknown_time="true")
        assert sorted(i["title"] for i in unknown) == [
            "Model Monitoring 2018-03",
            "Model Monitoring date unknown",
        ]
        assert {i["nominal_time"] for i in unknown} == {None}
        gallery = await async_client.get(
            BASE + "/metadata", params={"day": date(2019, 1, 15).isoformat()}
        )
        assert gallery.status_code == 200, gallery.text
        assert gallery.json()["groups"] == []
    finally:
        app.dependency_overrides.pop(get_browser_or_token_user, None)


def test_the_import_is_private_and_never_stale():
    assert "model_monitoring" not in SOURCES
    assert "model_monitoring" in ONE_OFF_SOURCES
