import re
from datetime import UTC, datetime
from typing import Any
from urllib.parse import urlsplit

from app.items import ImageItem
from app.spiders.base import WeatherSpider

HOST = "cdn.star.nesdis.noaa.gov"


class Goes19Spider(WeatherSpider):
    """Newest GOES-19 picture of each view: a desk size, and a phone size of four.

    ``phone_only`` asks for the four phone sizes and nothing else. That small run is
    made often, the full one every three hours (``docs/operations/weather-pictures.md``).
    """

    name = "goes19"
    allowed_domains = [HOST]
    custom_settings: dict[str, Any] = {
        "ROBOTSTXT_OBEY": False,
        # The largest picture asked for is about 5 MB.
        "DOWNLOAD_MAXSIZE": 20 * 1024 * 1024,
        # The picture is where the listing says, or it is not stored.
        "MEDIA_ALLOW_REDIRECTS": False,
        "METAREFRESH_ENABLED": False,
    }
    start_urls = [
        "https://cdn.star.nesdis.noaa.gov/GOES19/GLM/SECTOR/taw/EXTENT3/",
        "https://cdn.star.nesdis.noaa.gov/GOES19/ABI/SECTOR/taw/AirMass/",
        "https://cdn.star.nesdis.noaa.gov/GOES19/ABI/SECTOR/taw/Dust/",
        "https://cdn.star.nesdis.noaa.gov/GOES19/ABI/SECTOR/taw/02/",
        "https://cdn.star.nesdis.noaa.gov/GOES19/ABI/SECTOR/taw/08/",
        "https://cdn.star.nesdis.noaa.gov/GOES19/ABI/SECTOR/taw/09/",
        "https://cdn.star.nesdis.noaa.gov/GOES19/ABI/SECTOR/taw/10/",
        "https://cdn.star.nesdis.noaa.gov/GOES19/ABI/SECTOR/taw/13/",
        "https://cdn.star.nesdis.noaa.gov/GOES19/ABI/SECTOR/taw/GEOCOLOR/",
    ]

    # For the desk: 1.5 to 4.5 MB. The original (7200x4320) is three times as large.
    desk_suffix = "3600x2160.jpg"
    # The public weather site draws this one: about 0.4 MB.
    web_suffix = "900x540.jpg"
    # These views are kept in that size too; true colour only in that size.
    web_directories = ("GEOCOLOR", "13", "Dust", "EXTENT3")
    web_only = ("GEOCOLOR",)

    # Pattern to match: filename followed by date and size
    # Example: 20253302126_GOES19-ABI-taw-13-3600x2160.jpg 26-Nov-2025 21:26 3234567
    line_pattern = re.compile(
        r'<a[^>]*href="([^"]*-(?:3600x2160|900x540)\.jpg)"[^>]*>([^<]+)</a>\s+'
        r"(\d{2}-\w{3}-\d{4}\s+\d{2}:\d{2})\s+(\d+)"
    )

    # GOES filename pattern: YYYYDDDHHmm (Julian date + HHMM time)
    # Example: 20253392040_GOES19-ABI-taw-02.jpg = Dec 5, 2025 at 20:40z
    goes_time_pattern = re.compile(r"^(\d{4})(\d{3})(\d{2})(\d{2})_")

    def __init__(self, *args: Any, phone_only: bool = False, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self.phone_only = phone_only
        if phone_only:
            self.job = "goes19-phone"
            self.start_urls = [
                url
                for url in self.start_urls
                if self._directory(url) in self.web_directories
            ]

    @staticmethod
    def _directory(url: str) -> str:
        return url.rstrip("/").rsplit("/", 1)[-1]

    def _extract_observation_time(self, filename):
        """Extract observation time from GOES filename.

        GOES filenames encode the observation time as:
        - YYYY: 4-digit year
        - DDD: 3-digit Julian day (001-366)
        - HH: 2-digit hour (00-23)
        - mm: 2-digit minute (00-59)
        """
        match = self.goes_time_pattern.match(filename)
        if not match:
            return None

        year, julian_day, hour, minute = match.groups()
        try:
            dt = datetime.strptime(f"{year}{julian_day}", "%Y%j")
            return dt.replace(
                hour=int(hour), minute=int(minute), tzinfo=UTC
            ).isoformat()
        except ValueError:
            return None

    def parse(self, response):
        # Parse the <pre> block content using regex
        pre_content = response.xpath("//pre").get() or response.text
        directory = self._directory(response.url)
        if not self.phone_only and directory not in self.web_only:
            yield from self._latest(response, pre_content, self.desk_suffix)
        if directory in self.web_directories:
            yield from self._latest(response, pre_content, self.web_suffix)

    def _latest(self, response, pre_content, suffix):
        """Ask for the newest picture of one size in a directory listing."""
        matches = [
            match
            for match in self.line_pattern.findall(pre_content)
            if match[0].endswith(suffix)
        ]

        if not matches:
            self.logger.warning(
                "No files matching *%s found in %s", suffix, response.url
            )
            return

        # Find the latest file by parsing timestamps
        latest_match = None
        latest_dt = None

        for href, filename, date_str, size_str in matches:
            dt = self._parse_datetime(date_str)
            if dt and (latest_dt is None or dt > latest_dt):
                latest_dt = dt
                latest_match = (href, filename, date_str, size_str)

        if latest_match is None:
            self.logger.warning("Could not determine latest file in %s", response.url)
            return

        href, filename, date_str, size_str = latest_match
        image_url = response.urljoin(href)
        parts = urlsplit(image_url)
        if parts.scheme != "https" or parts.hostname != HOST:
            self.logger.warning("Picture in %s is not on %s", response.url, HOST)
            return

        # Extract observation time from GOES filename
        observation_time = self._extract_observation_time(filename)

        item = ImageItem()
        item["name"] = filename
        item["parent_url"] = response.url
        item["page_title"] = self._clean_text(response.xpath("//title/text()").get())
        item["source_modified"] = self._parse_datetime_iso(date_str)
        item["observation_time"] = observation_time
        item["time_basis"] = "filename"
        item["fetched_at"] = datetime.now(UTC).isoformat()
        item["image_urls"] = [image_url]
        item["etag"] = None
        item["raw_metadata"] = {
            "directory_path": response.url.rstrip("/"),
            "last_modified_raw": date_str,
            "size_text": size_str,
            "size_bytes": self._parse_size(size_str),
        }

        request = response.follow(
            image_url,
            method="HEAD",
            callback=self.parse_headers,
            errback=self.handle_error,
            # An answer that sends us to another place is not the picture we asked for.
            meta={"item": item, "dont_redirect": True},
        )
        yield request
