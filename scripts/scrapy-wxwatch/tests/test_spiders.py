import asyncio
import json
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import pytest
from app import settings
from app.spiders.ecmwf_charts import EcmwfChartsSpider
from app.spiders.goes19 import Goes19Spider
from app.spiders.trackthetropics import TrackTheTropicsSpider
from scrapy.http import HtmlResponse, Request, TextResponse


class InMemoryStats:
    def __init__(self):
        self.values = {}

    def set_value(self, key, value):
        self.values[key] = value

    def inc_value(self, key):
        self.values[key] = self.values.get(key, 0) + 1


def test_trackthetropics_reports_every_eligible_live_page_product():
    spider = TrackTheTropicsSpider()
    stats = InMemoryStats()
    spider.crawler = SimpleNamespace(stats=stats)
    url = "https://www.trackthetropics.com/"
    response = HtmlResponse(
        url=url,
        request=Request(url),
        encoding="utf-8",
        body=b"""
            <html><body>
              <img src="/weather/current.png">
              <img src="https://www.nhc.noaa.gov/outlook.png">
              <img src="https://cdn.star.nesdis.noaa.gov/excluded.jpg">
              <img src="/white_logo.svg">
            </body></html>
        """,
    )

    requests = list(spider.parse(response))

    assert len(requests) == 2
    assert stats.values["wxwatch/expected_images"] == 2


@pytest.mark.parametrize(("status", "gone"), [(404, 1), (410, 1), (500, 0)])
def test_trackthetropics_counts_only_removed_pictures_as_gone(status, gone):
    spider = TrackTheTropicsSpider()
    stats = InMemoryStats()
    spider.crawler = SimpleNamespace(stats=stats)
    item = {"image_urls": ["https://www.nhc.noaa.gov/92L.png"], "raw_metadata": {}}
    failure = SimpleNamespace(
        request=SimpleNamespace(meta={"item": item}),
        value=SimpleNamespace(response=SimpleNamespace(status=status)),
    )

    assert list(spider.handle_error(failure)) == [item]
    assert stats.values.get("wxwatch/gone_images", 0) == gone


def _listing(spider, directory, *names):
    url = f"https://cdn.star.nesdis.noaa.gov/GOES19/ABI/SECTOR/taw/{directory}/"
    lines = "\n".join(
        f'<a href="{name}">{name}</a>  23-Dec-2026 18:{minute:02d}  123456'
        for minute, name in enumerate(names)
    )
    response = HtmlResponse(
        url=url,
        request=Request(url),
        encoding="utf-8",
        body=f"<html><body><pre>{lines}</pre></body></html>".encode(),
    )
    return [request.url.rsplit("/", 1)[-1] for request in spider.parse(response)]


def test_goes19_keeps_a_phone_size_of_the_views_the_public_site_shows():
    spider = Goes19Spider()
    large = "20263571800_GOES19-ABI-taw-13-7200x4320.jpg"
    small = "20263571800_GOES19-ABI-taw-13-900x540.jpg"
    newer = "20263571810_GOES19-ABI-taw-13-900x540.jpg"
    other = "20263571810_GOES19-ABI-taw-13-1800x1080.jpg"

    assert _listing(spider, "13", large, small, newer, other) == [large, newer]


def test_goes19_true_colour_is_kept_in_the_phone_size_only():
    spider = Goes19Spider()
    large = "20263571800_GOES19-ABI-taw-GEOCOLOR-7200x4320.jpg"
    small = "20263571800_GOES19-ABI-taw-GEOCOLOR-900x540.jpg"

    assert _listing(spider, "GEOCOLOR", large, small) == [small]


def test_goes19_other_views_are_kept_in_the_large_size_only():
    spider = Goes19Spider()
    large = "20263571800_GOES19-ABI-taw-09-7200x4320.jpg"
    small = "20263571800_GOES19-ABI-taw-09-900x540.jpg"

    assert _listing(spider, "09", large, small) == [large]


def test_goes19_takes_a_picture_from_its_own_host_only():
    spider = Goes19Spider()
    name = "20263571800_GOES19-ABI-taw-13-900x540.jpg"

    for place in (
        "https://example.test/",
        "http://cdn.star.nesdis.noaa.gov/",
        "https://cdn.star.nesdis.noaa.gov.example.test/",
        "file:///etc/",
    ):
        assert _listing(spider, "13", place + name) == []


def test_goes19_does_not_follow_a_picture_to_another_place():
    spider = Goes19Spider()
    url = "https://cdn.star.nesdis.noaa.gov/GOES19/ABI/SECTOR/taw/13/"
    name = "20263571800_GOES19-ABI-taw-13-900x540.jpg"
    line = f'<a href="{name}">{name}</a>  23-Dec-2026 18:00  123456'
    response = HtmlResponse(
        url=url,
        request=Request(url),
        encoding="utf-8",
        body=f"<html><body><pre>{line}</pre></body></html>".encode(),
    )

    (request,) = list(spider.parse(response))

    assert request.meta["dont_redirect"] is True
    assert request.dont_filter is False


def test_a_source_of_the_public_site_has_limits_and_keeps_to_its_own_place():
    for spider, megabytes in ((Goes19Spider, 40), (EcmwfChartsSpider, 10)):
        used = spider.custom_settings
        assert used["DOWNLOAD_MAXSIZE"] == megabytes * 1024 * 1024
        assert used["MEDIA_ALLOW_REDIRECTS"] is False
        assert used["METAREFRESH_ENABLED"] is False


VALID = datetime(2026, 12, 28, 3, tzinfo=UTC)
WIND_API = (
    "https://charts.ecmwf.int/opencharts-api/v1/products/medium-wind-10m/"
    "?projection=opencharts_central_america&valid_time=2026-12-28T03%3A00%3A00Z"
)
CHART_URL = "https://charts.ecmwf.int/streaming/map.png"
CHART_DESCRIPTION = (
    "Base time: Sun 27 Dec 2026 18 UTC Valid time: Mon 28 Dec 2026 03 UTC (+9h)"
    " Area : Central America"
)


def _chart_answer(payload):
    return TextResponse(
        url=WIND_API,
        request=Request(WIND_API),
        encoding="utf-8",
        body=payload if isinstance(payload, bytes) else json.dumps(payload).encode(),
    )


def _chart(href=CHART_URL, *, name="medium-wind-10m", description=CHART_DESCRIPTION):
    attributes = {"title": "10 m wind", "name": name}
    if description is not None:
        attributes["description"] = description
    return {
        "data": {
            "link": {"href": href},
            "attributes": attributes,
        }
    }


def test_ecmwf_chart_carries_its_base_time_valid_time_and_licence():
    spider = EcmwfChartsSpider()
    answer = _chart_answer(_chart())

    (request,) = list(spider.parse(answer, "medium-wind-10m", VALID))

    assert request.url == CHART_URL
    # Never sent on to another place, and never past the host filter.
    assert request.meta["dont_redirect"] is True
    assert request.dont_filter is False
    item = request.meta["item"]
    assert item["name"] == "2026122803_medium-wind-10m.png"
    assert item["observation_time"] == "2026-12-28T03:00:00+00:00"
    assert item["raw_metadata"]["base_time"] == "2026-12-27T18:00:00Z"
    assert item["raw_metadata"]["licence"] == "CC-BY-4.0"


def test_ecmwf_skips_a_chart_for_the_wrong_area():
    spider = EcmwfChartsSpider()
    answer = _chart_answer(
        _chart(description=CHART_DESCRIPTION.replace("Central America", "Europe"))
    )

    assert list(spider.parse(answer, "medium-wind-10m", VALID)) == []


@pytest.mark.parametrize(
    ("payload", "given_time", "given_product"),
    [
        pytest.param(
            _chart(
                description=CHART_DESCRIPTION.replace("03 UTC (+9h)", "06 UTC (+12h)")
            ),
            "2026-12-28 06:00:00+00:00",
            "'medium-wind-10m'",
            id="wrong-time",
        ),
        pytest.param(
            _chart(name="medium-swh-mwd"),
            "2026-12-28 03:00:00+00:00",
            "'medium-swh-mwd'",
            id="wrong-product",
        ),
        pytest.param(
            _chart(description=None),
            "unavailable",
            "'medium-wind-10m'",
            id="missing-description",
        ),
        pytest.param(
            _chart(description=CHART_DESCRIPTION.replace("03 UTC", "03:30 UTC")),
            "unavailable",
            "'medium-wind-10m'",
            id="unreadable-valid-time",
        ),
        pytest.param(
            {"error": ["Chart unavailable"]}, "unavailable", "None", id="error-answer"
        ),
    ],
)
def test_ecmwf_skips_a_chart_it_did_not_ask_for(
    payload, given_time, given_product, caplog
):
    spider = EcmwfChartsSpider()

    assert list(spider.parse(_chart_answer(payload), "medium-wind-10m", VALID)) == []
    expected_warning = (
        "Skipping ECMWF chart for medium-wind-10m: asked for valid time "
        f"2026-12-28 03:00:00+00:00, got {given_time} (product {given_product})"
    )
    assert caplog.messages == [expected_warning]


@pytest.mark.parametrize(
    "payload",
    [
        b"<html>busy</html>",
        {"data": {}},
        _chart("http://charts.ecmwf.int/map.png"),
        _chart("https://charts.ecmwf.int.example.net/map.png"),
        _chart("file:///etc/hostname"),
    ],
)
def test_ecmwf_answer_without_a_chart_on_its_own_host_is_skipped(payload):
    spider = EcmwfChartsSpider()

    assert list(spider.parse(_chart_answer(payload), "medium-wind-10m", VALID)) == []


def test_every_source_must_prove_who_it_is():
    assert settings.DOWNLOAD_VERIFY_CERTIFICATES is True


def test_ecmwf_asks_for_the_map_of_the_current_three_hours():
    async def collect():
        return [request async for request in EcmwfChartsSpider().start()]

    requests = asyncio.run(collect())

    assert [request.cb_kwargs["product"] for request in requests] == [
        "medium-wind-10m",
        "medium-swh-mwd",
    ]
    for request in requests:
        valid = request.cb_kwargs["valid"]
        assert valid.hour % 3 == 0
        assert timedelta() <= datetime.now(UTC) - valid < timedelta(hours=3, minutes=1)
        assert request.url.startswith("https://charts.ecmwf.int/opencharts-api/v1/")
