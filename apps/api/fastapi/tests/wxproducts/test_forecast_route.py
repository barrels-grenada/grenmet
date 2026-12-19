"""The public forecast route reads the wxproducts database through the hook (#3001)."""

from sqlalchemy import text

from src import published_products
from src.forecasts import service as forecast
from src.main import app
from src.product_values import local_time
from src.wxproducts.schemas import PublishedProductAdapter
from tests.forecasts.test_forecast import publication
from tests.wxproducts.test_public_products import insert_product
from tests.wxproducts.test_public_products import weather_db as weather_db


def stored(kind="morning"):
    issue = publication(kind)
    return PublishedProductAdapter.validate_python(
        {
            "id": issue.id,
            "kind": issue.kind,
            "revision": issue.revision,
            "publishedAt": issue.published_at,
            "values": issue.values,
        }
    )


async def test_public_endpoint_privacy_withdrawal_and_outage(
    async_client, weather_db, monkeypatch
):
    await insert_product(weather_db, stored())
    await insert_product(weather_db, stored("midday"), published=False)
    original = forecast.load_forecast

    async def fixed_clock(session, _now):
        return await original(session, local_time("2026-09-14T13:00"))

    monkeypatch.setattr(forecast, "load_forecast", fixed_clock)

    async def override():
        yield weather_db

    app.dependency_overrides[published_products.weather_session] = override
    url = "/api/v1/wxproducts/public/forecast"
    try:
        result = await async_client.get(url)
        assert result.status_code == 200, result.text
        assert result.headers["cache-control"] == "no-store"
        assert result.json()["periods"][0]["source"]["kind"] == "morning"
        assert "PRIVATE" not in result.text
        await weather_db.execute(text("UPDATE authored_products SET published=NULL"))
        result = await async_client.get(url)
        assert result.status_code == 200
        assert result.json()["periods"][0]["source"] is None

        async def unavailable():
            yield None

        app.dependency_overrides[published_products.weather_session] = unavailable
        assert (await async_client.get(url)).status_code == 503
    finally:
        app.dependency_overrides.pop(published_products.weather_session, None)
