import json
import re
from datetime import UTC, datetime
from typing import ClassVar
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
MONTHS = (
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
)
WEEKDAYS = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")
CHART_TIME = (
    r" ([A-Z][a-z]{2}) ([0-9]{1,2}) ([A-Z][a-z]{2}) ([0-9]{4}) "
    r"([0-9]{2}) UTC(?=\s|$)"
)
VALID_TIME = re.compile(r"\bValid time:" + CHART_TIME)
BASE_TIME = re.compile(r"\bBase time:" + CHART_TIME)
AREA = re.compile(r"\bArea\s*:\s*([^\r\n]+)")


def _chart_time(pattern: re.Pattern[str], description: str) -> datetime | None:
    # OpenCharts uses English names, independent of the collector's locale.
    match = pattern.search(description)
    if match is None:
        return None
    weekday, day, month, year, hour = match.groups()
    try:
        parsed = datetime(
            int(year), MONTHS.index(month) + 1, int(day), int(hour), tzinfo=UTC
        )
    except ValueError:
        return None
    return parsed if WEEKDAYS[parsed.weekday()] == weekday else None


class EcmwfChartsSpider(WeatherSpider):
    """ECMWF open charts (CC-BY-4.0): wind and waves for the current three hours."""

    name = "ecmwf_charts"
    allowed_domains: ClassVar[list[str]] = [HOST]
    # A chart is about 1.5 MB.
    custom_settings: ClassVar[dict[str, object]] = {
        "DOWNLOAD_MAXSIZE": 10 * 1024 * 1024,
        **OWN_PLACE_ONLY,
    }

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
        given_product = None
        try:
            data = json.loads(response.text)["data"]
            attributes = data["attributes"]
            given_product = attributes.get("name")
            description = attributes["description"]
            given_valid = _chart_time(VALID_TIME, description)
        except AttributeError, KeyError, TypeError, ValueError:
            given_valid = None

        if given_product != product or given_valid != valid:
            self.logger.warning(
                "Skipping ECMWF chart for %s: asked for valid time %s, got %s (product %.80r)",
                product,
                valid,
                given_valid or "unavailable",
                given_product if isinstance(given_product, str) else None,
            )
            return

        area = AREA.search(description)
        if area is None or area[1].strip() != "Central America":
            self.logger.warning("Skipping ECMWF chart for %s: wrong area", product)
            return

        try:
            image_url = data["link"]["href"]
            title = attributes["title"]
        except KeyError, TypeError:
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
        base = _chart_time(BASE_TIME, description)
        if base is not None:
            item["raw_metadata"]["base_time"] = base.isoformat().replace("+00:00", "Z")
        yield response.follow(
            image_url,
            method="HEAD",
            callback=self.parse_headers,
            errback=self.handle_error,
            # An answer that sends us to another place is not the chart we asked for.
            meta={"item": item, "dont_redirect": True},
        )
