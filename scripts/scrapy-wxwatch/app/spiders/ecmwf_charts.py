import json
from datetime import UTC, datetime
from urllib.parse import urlencode, urlsplit

from scrapy import Request

from app.items import ImageItem
from app.spiders.base import OWN_PLACE_ONLY, WeatherSpider

HOST = "charts.ecmwf.int"
API = f"https://{HOST}/opencharts-api/v1/products"
# The map area that holds the whole Caribbean and the Atlantic to its east.
PROJECTION = "opencharts_central_america"
PRODUCTS = ("medium-wind-10m", "medium-swh-mwd")
STEP_HOURS = 3


class EcmwfChartsSpider(WeatherSpider):
    """ECMWF open charts (CC-BY-4.0): wind and waves for the current three hours."""

    name = "ecmwf_charts"
    allowed_domains = [HOST]
    # A chart is about 1.5 MB.
    custom_settings = {"DOWNLOAD_MAXSIZE": 10 * 1024 * 1024, **OWN_PLACE_ONLY}

    async def start(self):
        now = datetime.now(UTC)
        valid = now.replace(
            hour=now.hour - now.hour % STEP_HOURS, minute=0, second=0, microsecond=0
        )
        for product in PRODUCTS:
            query = urlencode(
                {"projection": PROJECTION, "valid_time": f"{valid:%Y-%m-%dT%H:00:00Z}"}
            )
            yield Request(
                f"{API}/{product}/?{query}",
                callback=self.parse,
                cb_kwargs={"product": product, "valid": valid},
            )

    def parse(self, response, product, valid):
        try:
            data = json.loads(response.text)["data"]
            image_url = data["link"]["href"]
            title, description = (
                data["attributes"]["title"],
                data["attributes"]["description"],
            )
        except KeyError, TypeError, ValueError:
            self.logger.warning("No chart in the answer for %s", product)
            return
        parts = urlsplit(image_url)
        if parts.scheme != "https" or parts.hostname != HOST:
            self.logger.warning("Chart for %s is not on %s", product, HOST)
            return
        item = ImageItem()
        item["name"] = f"{valid:%Y%m%d%H}_{product}.png"
        item["parent_url"] = response.url
        item["page_title"] = self._clean_text(title)
        item["source_modified"] = None
        # A forecast chart: the time it is valid for, never when it was drawn.
        item["observation_time"] = valid.isoformat()
        item["time_basis"] = "filename"
        item["fetched_at"] = datetime.now(UTC).isoformat()
        item["image_urls"] = [image_url]
        item["etag"] = None
        item["raw_metadata"] = {
            "description": description,
            "licence": "CC-BY-4.0",
        }
        yield response.follow(
            image_url,
            method="HEAD",
            callback=self.parse_headers,
            errback=self.handle_error,
            # An answer that sends us to another place is not the chart we asked for.
            meta={"item": item, "dont_redirect": True},
        )
