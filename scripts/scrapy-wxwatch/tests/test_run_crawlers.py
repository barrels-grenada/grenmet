import logging
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import ClassVar

import pytest
import run_crawlers
from app.api import ArchiveApiError
from app.items import ImageItem
from scrapy import signals
from scrapy.settings import Settings
from twisted.internet.defer import succeed
from twisted.python.failure import Failure


class FakeSignals:
    def __init__(self):
        self.receivers = {}

    def connect(self, receiver, signal):
        self.receivers.setdefault(signal, []).append(receiver)

    def send(self, signal, *args):
        for receiver in self.receivers.get(signal, []):
            receiver(*args)


@pytest.fixture(autouse=True)
def configured_machine(monkeypatch):
    """A key, and room on the disk."""
    monkeypatch.setenv("WXWATCH_INGEST_TOKEN", "t" * 32)
    monkeypatch.setenv("WXWATCH_API_URL", "http://127.0.0.1:8000/api/v1/wxwatch")
    monkeypatch.setattr(
        run_crawlers.shutil, "disk_usage", lambda _path: SimpleNamespace(free=2**40)
    )


class FakeCrawlerProcess:
    created_spiders: ClassVar[list[str]] = []
    configured_timeouts: ClassVar[list[int]] = []
    stats: ClassVar[dict[str, object]] = {}

    def __init__(self, settings):
        self.settings = settings
        self.crawlers = []

    def create_crawler(self, spider_name):
        self.created_spiders.append(spider_name)
        crawler = SimpleNamespace(
            name=spider_name,
            settings=Settings(),
            signals=FakeSignals(),
            stats=SimpleNamespace(get_value=self.stats.get),
        )
        self.crawlers.append(crawler)
        return crawler

    def crawl(self, crawler):
        self.configured_timeouts.append(crawler.settings.getint("CLOSESPIDER_TIMEOUT"))
        return succeed(None)

    def start(self):
        for crawler in self.crawlers:
            spider = SimpleNamespace(
                name=crawler.name, logger=logging.getLogger("test")
            )
            policy = run_crawlers.CRAWL_POLICIES[crawler.name]
            for index in range(policy.required_images):
                item = ImageItem(
                    observation_time=datetime.now(UTC).isoformat(),
                    fetched_at=datetime.now(UTC).isoformat(),
                    images=[{"path": f"{crawler.name}/{index}.jpg"}],
                )
                crawler.signals.send(signals.item_scraped, item, None, spider)
            crawler.signals.send(signals.spider_closed, spider, "finished")


def test_selected_source_runs_without_starting_other_spiders(monkeypatch):
    FakeCrawlerProcess.created_spiders = []
    FakeCrawlerProcess.configured_timeouts = []
    monkeypatch.setattr(run_crawlers, "CrawlerProcess", FakeCrawlerProcess)
    monkeypatch.setattr(run_crawlers, "get_project_settings", Settings)

    exit_code = run_crawlers.main(["goes19"])

    assert exit_code == 0
    assert FakeCrawlerProcess.created_spiders == ["goes19"]
    assert FakeCrawlerProcess.configured_timeouts == [15 * 60]


@pytest.fixture
def fake_process(monkeypatch):
    for name in ("created_spiders", "configured_timeouts"):
        monkeypatch.setattr(FakeCrawlerProcess, name, [])
    monkeypatch.setattr(run_crawlers, "CrawlerProcess", FakeCrawlerProcess)
    monkeypatch.setattr(run_crawlers, "get_project_settings", Settings)
    return FakeCrawlerProcess


def test_all_starts_every_source_once(fake_process):
    assert run_crawlers.main(["all"]) == 0

    assert fake_process.created_spiders == list(run_crawlers.SPIDER_NAMES)


@pytest.mark.parametrize("token", ["", "short"])
def test_a_machine_without_the_key_fetches_nothing(
    fake_process, monkeypatch, capsys, token
):
    monkeypatch.setenv("WXWATCH_INGEST_TOKEN", token)

    assert run_crawlers.main(["goes19"]) == run_crawlers.CONFIGURATION_ERROR

    assert fake_process.created_spiders == []
    said = capsys.readouterr().err
    assert said.startswith("Nothing was fetched: WXWATCH_INGEST_TOKEN")
    assert said.count("\n") == 1


def test_a_full_disk_stops_a_local_store_and_not_the_object_storage(
    fake_process, monkeypatch, tmp_path
):
    monkeypatch.setattr(
        run_crawlers.shutil, "disk_usage", lambda _path: SimpleNamespace(free=2**29)
    )
    local = Settings({"IMAGES_STORE": str(tmp_path / "not" / "there" / "yet")})
    monkeypatch.setattr(run_crawlers, "get_project_settings", lambda: local)
    assert run_crawlers.main(["goes19"]) == run_crawlers.CONFIGURATION_ERROR
    assert fake_process.created_spiders == []

    remote = Settings({"IMAGES_STORE": "s3://bucket/wxwatch/"})
    monkeypatch.setattr(run_crawlers, "get_project_settings", lambda: remote)
    assert run_crawlers.main(["goes19"]) == 0


def test_pictures_that_stay_here_are_not_announced_to_another_computer(
    fake_process, monkeypatch, capsys, tmp_path
):
    monkeypatch.setenv("WXWATCH_API_URL", "https://api.example.test/api/v1/wxwatch")
    local = Settings({"IMAGES_STORE": str(tmp_path)})
    monkeypatch.setattr(run_crawlers, "get_project_settings", lambda: local)

    assert run_crawlers.main(["goes19"]) == run_crawlers.CONFIGURATION_ERROR

    assert fake_process.created_spiders == []
    assert "STORAGE_*" in capsys.readouterr().err

    remote = Settings({"IMAGES_STORE": "s3://bucket/wxwatch/"})
    monkeypatch.setattr(run_crawlers, "get_project_settings", lambda: remote)
    assert run_crawlers.main(["goes19"]) == 0


@pytest.mark.parametrize("prefix", ["elsewhere/", "", "wxwatch/nested/", "wxwatch/?x"])
def test_wrong_storage_prefix_stops_the_command(
    fake_process, monkeypatch, capsys, prefix
):
    settings = Settings({"IMAGES_STORE": f"s3://bucket/{prefix}"})
    monkeypatch.setattr(run_crawlers, "get_project_settings", lambda: settings)

    assert run_crawlers.main(["ecmwf_charts"]) == run_crawlers.CONFIGURATION_ERROR
    assert fake_process.created_spiders == []
    assert "STORAGE_PREFIX must be wxwatch" in capsys.readouterr().err


def test_a_run_that_stays_open_in_the_archive_is_a_failed_run(
    fake_process, monkeypatch
):
    monkeypatch.setattr(fake_process, "stats", {run_crawlers.FINISH_FAILED_STAT: True})

    assert run_crawlers.main(["goes19"]) == 1


def test_the_log_names_the_reason_and_none_of_the_keys(monkeypatch, caplog):
    keys = {name: f"marker-of-{name.lower()}" for name in run_crawlers.SECRETS}
    for name, value in keys.items():
        monkeypatch.setenv(name, value)
    outcome = run_crawlers.CrawlOutcome()

    # An errback gets the failure alone, Scrapy's signals name it.
    outcome.record_error(Failure(ArchiveApiError(503, "/runs")))
    outcome.record_error(
        item={},
        response=None,
        spider=None,
        failure=Failure(ValueError("line one\n" + " ".join(keys.values()))),
    )

    first, second = [record.getMessage() for record in caplog.records]
    assert first.endswith("ArchiveApiError: Archive API returned HTTP 503 for /runs")
    assert second.endswith("ValueError: line one [key] [key] [key]")


def test_the_real_program_says_why_it_failed_and_opens_no_console(tmp_path):
    """A process of its own: Scrapy's test crawler switches the consoles off itself."""
    program = Path(run_crawlers.__file__)
    result = subprocess.run(
        [sys.executable, program.name, "ecmwf_charts"],
        cwd=program.parent,
        env={
            "PATH": "/usr/bin:/bin",
            "WXWATCH_INGEST_TOKEN": "marker-of-the-token-" * 2,
            # Nothing listens on port 9, so the run ends before anything is fetched.
            "WXWATCH_API_URL": "http://127.0.0.1:9/api/v1/wxwatch",
            "IMAGES_STORE": str(tmp_path),
        },
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )

    said = result.stdout + result.stderr
    assert result.returncode == 1
    assert "Collection failed: URLError" in said
    assert "marker-of-the-token" not in said
    for console in ("scrapy.extensions.telnet", "scrapy.extensions.remote_control"):
        assert console not in said


@pytest.mark.parametrize(
    ("stored", "gone", "exit_code"),
    [
        (30, 8, 0),  # the source removed some maps
        (29, 8, 1),  # one picture it still has was not stored
        (4, 34, 1),  # most of the page is gone: the source is broken
        (0, 38, 1),
    ],
)
def test_pictures_the_source_removed_do_not_fail_the_run(stored, gone, exit_code):
    policy = run_crawlers.CRAWL_POLICIES["trackthetropics"]
    outcome = run_crawlers.CrawlOutcome({"trackthetropics": policy})
    values = {"wxwatch/expected_images": 38, "wxwatch/gone_images": gone}
    spider = SimpleNamespace(
        name="trackthetropics",
        logger=logging.getLogger("test"),
        crawler=SimpleNamespace(stats=SimpleNamespace(get_value=values.get)),
    )
    now = datetime.now(UTC).isoformat()
    for index in range(stored):
        item = ImageItem(fetched_at=now, images=[{"path": f"{index}.png"}])
        outcome.record_item(item, None, spider)

    outcome.record_closed(spider, "finished")

    assert outcome.exit_code == exit_code


def test_a_picture_stored_after_a_404_head_does_not_excuse_another(caplog):
    policy = run_crawlers.CRAWL_POLICIES["trackthetropics"]
    outcome = run_crawlers.CrawlOutcome({"trackthetropics": policy})
    values = {"wxwatch/expected_images": 2, "wxwatch/gone_images": 1}
    spider = SimpleNamespace(
        name="trackthetropics",
        logger=logging.getLogger("test"),
        crawler=SimpleNamespace(stats=SimpleNamespace(get_value=values.get)),
    )
    # HEAD said 404, GET stored it; the other listed picture failed.
    item = ImageItem(
        fetched_at=datetime.now(UTC).isoformat(),
        images=[{"path": "stored.png"}],
        raw_metadata={"http_status": 404},
    )
    outcome.record_item(item, None, spider)

    outcome.record_closed(spider, "finished")

    assert outcome.exit_code == 1
    assert "Excused" not in caplog.text


def test_clean_close_without_required_images_fails_the_run():
    outcome = run_crawlers.CrawlOutcome(
        {"goes19": run_crawlers.CrawlPolicy(required_images=1)}
    )
    spider = SimpleNamespace(name="goes19", logger=logging.getLogger("test"))

    outcome.record_closed(spider, "finished")

    assert outcome.exit_code == 1


def test_unchanged_stored_image_satisfies_the_run_policy():
    outcome = run_crawlers.CrawlOutcome(
        {"goes19": run_crawlers.CrawlPolicy(required_images=1)}
    )
    spider = SimpleNamespace(name="goes19", logger=logging.getLogger("test"))
    item = ImageItem(
        image_urls=["https://images.example.test/latest.jpg"],
        images=[
            {
                "path": "goes19/2026/07/18/latest.jpg",
                "checksum": "unchanged",
                "status": "uptodate",
            }
        ],
    )

    outcome.record_item(item, None, spider)
    outcome.record_closed(spider, "finished")

    assert outcome.exit_code == 0


def test_every_known_source_has_a_default_nonempty_run_policy():
    for source in run_crawlers.SPIDER_NAMES:
        outcome = run_crawlers.CrawlOutcome()
        spider = SimpleNamespace(name=source, logger=logging.getLogger("test"))

        outcome.record_closed(spider, "finished")

        assert outcome.exit_code == 1, source


def test_stale_stored_image_does_not_satisfy_a_freshness_policy():
    now = datetime(2026, 7, 18, 12, tzinfo=UTC)
    outcome = run_crawlers.CrawlOutcome(
        {
            "goes19": run_crawlers.CrawlPolicy(
                required_images=1,
                max_age=timedelta(hours=3),
            )
        },
        now=lambda: now,
    )
    spider = SimpleNamespace(name="goes19", logger=logging.getLogger("test"))
    item = ImageItem(
        observation_time=(now - timedelta(hours=4)).isoformat(),
        images=[{"path": "goes19/stale.jpg", "status": "uptodate"}],
    )

    outcome.record_item(item, None, spider)
    outcome.record_closed(spider, "finished")

    assert outcome.exit_code == 1


def test_default_goes_policy_rejects_a_complete_but_stale_product_set():
    now = datetime(2026, 7, 18, 12, tzinfo=UTC)
    outcome = run_crawlers.CrawlOutcome(now=lambda: now)
    spider = SimpleNamespace(name="goes19", logger=logging.getLogger("test"))
    for index in range(8):
        item = ImageItem(
            observation_time=(now - timedelta(hours=4)).isoformat(),
            images=[{"path": f"goes19/{index}.jpg", "status": "uptodate"}],
        )
        outcome.record_item(item, None, spider)

    outcome.record_closed(spider, "finished")

    assert outcome.exit_code == 1


def test_source_selection_is_required(monkeypatch):
    FakeCrawlerProcess.created_spiders = []
    monkeypatch.setattr(run_crawlers, "CrawlerProcess", FakeCrawlerProcess)
    monkeypatch.setattr(run_crawlers, "get_project_settings", Settings)

    with pytest.raises(SystemExit) as error:
        run_crawlers.main([])

    assert error.value.code == 2
    assert FakeCrawlerProcess.created_spiders == []


def test_future_dated_image_does_not_satisfy_a_freshness_policy():
    now = datetime(2026, 7, 18, 11, tzinfo=UTC)
    outcome = run_crawlers.CrawlOutcome(
        {
            "uwyo": run_crawlers.CrawlPolicy(
                required_images=1,
                max_age=timedelta(hours=36),
            )
        },
        now=lambda: now,
    )
    spider = SimpleNamespace(name="uwyo", logger=logging.getLogger("test"))
    item = ImageItem(
        observation_time=(now + timedelta(hours=1)).isoformat(),
        images=[{"path": "uwyo/future.png", "status": "downloaded"}],
    )

    outcome.record_item(item, None, spider)
    outcome.record_closed(spider, "finished")

    assert outcome.exit_code == 1


def test_dynamic_source_requires_every_product_discovered_on_the_live_page():
    now = datetime(2026, 7, 18, 12, tzinfo=UTC)
    outcome = run_crawlers.CrawlOutcome(
        {
            "trackthetropics": run_crawlers.CrawlPolicy(
                required_images=1,
                max_age=timedelta(hours=1),
                expected_images_stat="wxwatch/expected_images",
                freshness_fields=("fetched_at",),
            )
        },
        now=lambda: now,
    )
    stats = SimpleNamespace(get_value=lambda key, default=0: 3)
    spider = SimpleNamespace(
        name="trackthetropics",
        logger=logging.getLogger("test"),
        crawler=SimpleNamespace(stats=stats),
    )
    for index in range(2):
        item = ImageItem(
            fetched_at=now.isoformat(),
            images=[{"path": f"trackthetropics/{index}.png"}],
        )
        outcome.record_item(item, None, spider)

    outcome.record_closed(spider, "finished")

    assert outcome.exit_code == 1
