import argparse
import logging
import os
import shutil
import sys
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path

from app.api import ArchiveClient
from app.config import require_reachable_store
from app.pipelines import FINISH_FAILED_STAT
from scrapy import signals
from scrapy.crawler import CrawlerProcess
from scrapy.utils.project import get_project_settings
from twisted.internet.defer import Deferred
from twisted.python.failure import Failure

FUTURE_TIMESTAMP_TOLERANCE = timedelta(minutes=15)
#: ``EX_CONFIG`` of sysexits.h: the machine is not set up, so nothing was asked for.
CONFIGURATION_ERROR = 78
#: A local store needs this much room. Pictures for object storage never touch the disk.
MIN_FREE_BYTES = 1024**3


@dataclass(frozen=True, slots=True)
class CrawlPolicy:
    """Observable requirements for a successful source crawl."""

    required_images: int
    max_age: timedelta | None = None
    timeout_seconds: int = 15 * 60
    expected_images_stat: str | None = None
    gone_images_stat: str | None = None
    freshness_fields: tuple[str, ...] = ("observation_time", "source_modified")


def parse_utc_datetime(value: object) -> datetime | None:
    """Parse an item timestamp into an aware UTC datetime."""
    if not isinstance(value, str) or not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=UTC)
    return parsed.astimezone(UTC)


SECRETS = (
    "WXWATCH_INGEST_TOKEN",
    "STORAGE_ACCESS_KEY_ID",
    "STORAGE_SECRET_ACCESS_KEY",
)


def describe(failure: Failure) -> str:
    """What went wrong, in one line that holds none of this program's keys."""
    text = " ".join(f"{failure.type.__name__}: {failure.value}".split())
    for name in SECRETS:
        secret = os.environ.get(name, "").strip()
        if secret:
            text = text.replace(secret, "[key]")
    return text[:300]


class CrawlOutcome:
    """Collect crawl errors so unattended runs return a useful exit code."""

    def __init__(
        self,
        policies: Mapping[str, CrawlPolicy] | None = None,
        *,
        now: Callable[[], datetime] | None = None,
    ):
        self.failed = False
        self._policies = dict(CRAWL_POLICIES if policies is None else policies)
        self._stored_images: dict[str, dict[str, datetime | None]] = {}
        self._now = now or (lambda: datetime.now(UTC))
        self._stored_despite_gone: dict[str, set[str]] = {}

    def record_error(self, *args, **kwargs):
        """An errback and Scrapy's error signals: each hands over the failure."""
        self.failed = True
        reasons = [
            describe(value)
            for value in (*args, *kwargs.values())
            if isinstance(value, Failure)
        ]
        logging.getLogger(__name__).error(
            "Collection failed: %s", reasons[0] if reasons else "no reason was given"
        )

    def watch(self, deferred: Deferred[None]) -> None:
        """Mark the run failed when a crawl cannot finish bootstrapping."""
        deferred.addErrback(self.record_error)

    def record_item(self, item, response, spider):
        """Count unique images that completed every configured pipeline."""
        paths = {
            image.get("path") for image in item.get("images", []) if image.get("path")
        }
        policy = self._policies.get(spider.name)
        freshness_fields = (
            policy.freshness_fields
            if policy is not None
            else ("observation_time", "source_modified")
        )
        timestamp = None
        for field in freshness_fields:
            timestamp = parse_utc_datetime(item.get(field))
            if timestamp is not None:
                break
        stored_images = self._stored_images.setdefault(spider.name, {})
        for path in paths:
            stored_images[path] = timestamp
        # A HEAD request can say a picture is gone when its download still works.
        if (item.get("raw_metadata") or {}).get("http_status") in (404, 410):
            self._stored_despite_gone.setdefault(spider.name, set()).update(paths)

    def record_closed(self, spider, reason):
        if reason != "finished":
            self.failed = True
            return

        policy = self._policies.get(spider.name)
        stored_images = self._stored_images.get(spider.name, {})
        usable_images = len(stored_images)
        if policy is not None and policy.max_age is not None:
            now = self._now()
            cutoff = now - policy.max_age
            latest = now + FUTURE_TIMESTAMP_TOLERANCE
            usable_images = sum(
                timestamp is not None and cutoff <= timestamp <= latest
                for timestamp in stored_images.values()
            )
        required_images = policy.required_images if policy is not None else 0
        if policy is not None and policy.expected_images_stat is not None:
            crawler = getattr(spider, "crawler", None)
            stats = getattr(crawler, "stats", None)
            expected_images = (
                stats.get_value(policy.expected_images_stat, 0)
                if stats is not None
                else 0
            )
            expected_images = int(expected_images or 0)
            if policy.gone_images_stat is not None and stats is not None:
                # Pictures the source has removed are not a failed run, unless
                # they are more than half of the page: then the source is broken.
                gone = int(stats.get_value(policy.gone_images_stat, 0) or 0)
                gone -= len(self._stored_despite_gone.get(spider.name, ()))
                excused = max(0, min(gone, expected_images // 2))
                if excused:
                    spider.logger.warning(
                        "Excused %d pictures the source has removed", excused
                    )
                expected_images -= excused
            required_images = max(required_images, expected_images)
        if policy is not None and usable_images < required_images:
            spider.logger.error(
                "Crawl produced %d usable images; expected at least %d",
                usable_images,
                required_images,
            )
            self.failed = True

    @property
    def exit_code(self):
        return 1 if self.failed else 0


SPIDER_NAMES = ("goes19", "sfcana", "cimss", "trackthetropics", "uwyo", "ecmwf_charts")
CRAWL_POLICIES = {
    "goes19": CrawlPolicy(required_images=12, max_age=timedelta(hours=3)),
    "ecmwf_charts": CrawlPolicy(
        required_images=2, max_age=timedelta(hours=9), timeout_seconds=5 * 60
    ),
    "sfcana": CrawlPolicy(
        required_images=1, max_age=timedelta(hours=18), timeout_seconds=10 * 60
    ),
    "cimss": CrawlPolicy(
        required_images=22, max_age=timedelta(hours=24), timeout_seconds=20 * 60
    ),
    "trackthetropics": CrawlPolicy(
        required_images=1,
        max_age=timedelta(hours=1),
        timeout_seconds=30 * 60,
        expected_images_stat="wxwatch/expected_images",
        gone_images_stat="wxwatch/gone_images",
        freshness_fields=("fetched_at",),
    ),
    "uwyo": CrawlPolicy(required_images=4, max_age=timedelta(hours=36)),
}


def build_feed_exports(output_dir, timestamp):
    """Build optional JSON feed settings for an individual crawl run."""
    if output_dir is None:
        return {}

    path = Path(output_dir) / f"%(name)s_{timestamp:%Y-%m-%d_%H-%M}.json"
    return {
        str(path): {
            "format": "json",
            "encoding": "utf-8",
            "overwrite": True,
        }
    }


def short_of_space(store: str) -> bool:
    if store.startswith("s3://"):
        return False
    place = Path(store).absolute()
    while not place.exists():
        place = place.parent
    return shutil.disk_usage(place).free < MIN_FREE_BYTES


def main(argv=None):
    parser = argparse.ArgumentParser(description="Run one or all wxwatch spiders")
    parser.add_argument(
        "source",
        choices=("all", *SPIDER_NAMES),
        help="Weather source to crawl; use 'all' only for a manual full run",
    )
    parser.add_argument(
        "--feed-dir",
        type=Path,
        help="Optionally export one timestamped JSON feed per spider",
    )
    args = parser.parse_args(argv)

    # Before anything is asked for: a machine that is not set up fetches nothing.
    try:
        settings = get_project_settings()
        require_reachable_store(
            settings.get("IMAGES_STORE") or "", ArchiveClient().base_url
        )
    except ValueError as error:
        print(f"Nothing was fetched: {error}", file=sys.stderr)
        return CONFIGURATION_ERROR
    if short_of_space(settings.get("IMAGES_STORE") or "."):
        print("Nothing was fetched: less than 1 GB of disk is free", file=sys.stderr)
        return CONFIGURATION_ERROR
    if args.feed_dir is not None:
        args.feed_dir.mkdir(parents=True, exist_ok=True)
    settings.set(
        "FEEDS",
        build_feed_exports(args.feed_dir, datetime.now(UTC)),
    )

    process = CrawlerProcess(settings)
    outcome = CrawlOutcome()
    crawlers = []
    for spider_name in SPIDER_NAMES if args.source == "all" else (args.source,):
        crawler = process.create_crawler(spider_name)
        crawlers.append(crawler)
        crawler.settings.set(
            "CLOSESPIDER_TIMEOUT",
            CRAWL_POLICIES[spider_name].timeout_seconds,
            priority="cmdline",
        )
        crawler.signals.connect(outcome.record_error, signal=signals.spider_error)
        crawler.signals.connect(outcome.record_error, signal=signals.item_error)
        crawler.signals.connect(outcome.record_item, signal=signals.item_scraped)
        crawler.signals.connect(outcome.record_closed, signal=signals.spider_closed)
        outcome.watch(process.crawl(crawler))
    process.start()
    if any(c.stats and c.stats.get_value(FINISH_FAILED_STAT) for c in crawlers):
        outcome.failed = True
    return outcome.exit_code


if __name__ == "__main__":
    raise SystemExit(main())
