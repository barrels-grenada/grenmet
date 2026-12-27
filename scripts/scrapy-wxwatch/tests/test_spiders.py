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
    desk = "20263571800_GOES19-ABI-taw-13-3600x2160.jpg"
    small = "20263571800_GOES19-ABI-taw-13-900x540.jpg"
    newer = "20263571810_GOES19-ABI-taw-13-900x540.jpg"
    other = "20263571810_GOES19-ABI-taw-13-1800x1080.jpg"
    original = "20263571810_GOES19-ABI-taw-13-7200x4320.jpg"

    listed = _listing(spider, "13", desk, small, newer, other, original)

    assert listed == [desk, newer]


def test_goes19_takes_a_picture_from_its_own_host_only():
    spider = Goes19Spider(phone_only=True)
    name = "20263571800_GOES19-ABI-taw-13-900x540.jpg"

    for place in (
        "https://example.test/",
        "http://cdn.star.nesdis.noaa.gov/",
        "https://cdn.star.nesdis.noaa.gov.example.test/",
        "file:///etc/",
    ):
        assert _listing(spider, "13", place + name) == []


def test_goes19_does_not_follow_a_picture_to_another_place():
    spider = Goes19Spider(phone_only=True)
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


def test_goes19_true_colour_is_kept_in_the_phone_size_only():
    spider = Goes19Spider()
    desk = "20263571800_GOES19-ABI-taw-GEOCOLOR-3600x2160.jpg"
    small = "20263571800_GOES19-ABI-taw-GEOCOLOR-900x540.jpg"

    assert _listing(spider, "GEOCOLOR", desk, small) == [small]


def test_goes19_other_views_are_kept_in_the_desk_size_only():
    spider = Goes19Spider()
    desk = "20263571800_GOES19-ABI-taw-09-3600x2160.jpg"
    small = "20263571800_GOES19-ABI-taw-09-900x540.jpg"

    assert _listing(spider, "09", desk, small) == [desk]


def test_the_small_goes19_run_asks_for_the_four_phone_pictures_only():
    spider = Goes19Spider(phone_only=True)
    desk = "20263571800_GOES19-ABI-taw-13-3600x2160.jpg"
    small = "20263571800_GOES19-ABI-taw-13-900x540.jpg"

    views = [url.rstrip("/").rsplit("/", 1)[-1] for url in spider.start_urls]
    assert views == ["EXTENT3", "Dust", "13", "GEOCOLOR"]
    assert _listing(spider, "13", desk, small) == [small]
    # The full run keeps its nine views: the short list belongs to this run alone.
    assert len(Goes19Spider().start_urls) == 9


def test_no_picture_may_be_larger_than_twenty_megabytes():
    for spider in (Goes19Spider, EcmwfChartsSpider):
        limit = spider.custom_settings["DOWNLOAD_MAXSIZE"]
        assert 0 < limit <= 20 * 1024 * 1024


VALID = datetime(2026, 12, 23, 18, tzinfo=UTC)
WIND_API = (
    "https://charts.ecmwf.int/opencharts-api/v1/products/medium-wind-10m/"
    "?projection=opencharts_central_america&valid_time=2026-12-23T18%3A00%3A00Z"
)


def _chart_answer(payload):
    return TextResponse(
        url=WIND_API,
        request=Request(WIND_API),
        encoding="utf-8",
        body=payload if isinstance(payload, bytes) else json.dumps(payload).encode(),
    )


def _chart(href):
    return {
        "data": {
            "link": {"href": href},
            "attributes": {"title": "10 m wind", "description": "Wed 23 Dec 18 UTC"},
        }
    }


def test_ecmwf_chart_carries_its_valid_time_and_licence():
    spider = EcmwfChartsSpider()
    href = "https://charts.ecmwf.int/streaming/map.png"
    answer = _chart_answer(_chart(href))

    (request,) = list(spider.parse(answer, "medium-wind-10m", VALID))

    assert request.url == href
    # Never sent on to another place, and never past the host filter.
    assert request.meta["dont_redirect"] is True
    assert request.dont_filter is False
    item = request.meta["item"]
    assert item["name"] == "2026122318_medium-wind-10m.png"
    assert item["observation_time"] == "2026-12-23T18:00:00+00:00"
    assert item["raw_metadata"]["licence"] == "CC-BY-4.0"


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
