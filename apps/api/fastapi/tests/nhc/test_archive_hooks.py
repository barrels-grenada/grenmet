"""nhc and wxproducts reach the archive through kernel hooks (ADR-0077)."""

from uuid import uuid4

import pytest

from src import guidance_sources, weather_archive
from src.guidance_schemas import GuidanceSource, ProductGuidance
from src.nhc import guidance_provider
from src.wxproducts import guidance
from src.wxproducts.exceptions import WeatherUnavailable


def test_the_owners_are_registered() -> None:
    assert weather_archive._archive is not None
    assert guidance_sources.validator() is guidance_provider.validate_sources


async def test_without_an_archive_nhc_reads_are_unavailable(
    async_client, superuser_token_headers_async, monkeypatch
) -> None:
    monkeypatch.setattr(weather_archive, "_archive", None)
    response = await async_client.get(
        "/api/v1/wxwatch/nhc/editions", headers=superuser_token_headers_async
    )
    assert response.status_code == 503, response.text
    assert response.json()["detail"] == "Weather image metadata is unavailable"


async def test_without_a_source_check_sourced_guidance_is_refused(
    monkeypatch,
) -> None:
    monkeypatch.setattr(guidance_sources, "_validator", None)
    content = ProductGuidance(
        sources=[
            GuidanceSource(
                edition_id=uuid4(), product_key="nhc:x", title="x", sha256="0" * 64
            )
        ]
    )
    with pytest.raises(WeatherUnavailable):
        await guidance.validate(content)
