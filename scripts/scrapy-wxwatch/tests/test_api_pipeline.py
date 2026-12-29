import asyncio
import hashlib
import logging
from datetime import UTC, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from threading import Thread
from types import SimpleNamespace
from urllib.error import HTTPError

import pytest
from app import pipelines
from app.api import ArchiveApiError, ArchiveClient
from app.items import ImageItem
from app.pipelines import (
    FINISH_FAILED_STAT,
    FastApiPipeline,
    MinutePathImagesPipeline,
)
from PIL import Image
from run_crawlers import CrawlOutcome, CrawlPolicy
from scrapy.http import Request, Response
from scrapy.settings import Settings


def test_original_animation_is_preserved_and_changed_bytes_get_new_key(tmp_path):
    crawler = SimpleNamespace(
        settings=Settings({"IMAGES_STORE": str(tmp_path)}),
        request_fingerprinter=object(),
    )
    pipeline = MinutePathImagesPipeline(str(tmp_path), crawler=crawler)
    request = Request("https://example.test/loop.gif")
    assert pipeline.media_to_download(request, None) is None
    buffer = BytesIO()
    Image.new("RGB", (4, 4), "red").save(
        buffer,
        format="GIF",
        save_all=True,
        append_images=[Image.new("RGB", (4, 4), "blue")],
        duration=100,
        loop=0,
    )
    response = Response(request.url, body=buffer.getvalue())
    item = ImageItem(spider_name="cimss", fetched_at="2026-09-17T12:00:00Z")
    asyncio.run(pipeline.image_downloaded(response, request, None, item=item))
    path = pipeline.file_path(request, response=response, item=item)
    assert (tmp_path / path).read_bytes() == buffer.getvalue()
    assert item["is_animated"] and item["frame_count"] == 2
    assert path != pipeline.file_path(
        request, response=Response(request.url, body=b"changed"), item=item
    )


def test_worker_requires_shared_secret():
    with pytest.raises(ValueError, match="WXWATCH_INGEST_TOKEN"):
        ArchiveClient(token="short")


@pytest.mark.parametrize("token", ["\n" + "t" * 32, "t" * 32 + "\r\n", "t " * 20])
def test_a_token_that_cannot_be_a_header_is_refused_without_repeating_it(token):
    with pytest.raises(ValueError, match="line break") as error:
        ArchiveClient(token=token)
    assert "ttt" not in str(error.value)


@pytest.mark.parametrize(
    ("url", "allowed"),
    [
        ("https://api.example.test/api/v1/wxwatch", True),
        ("http://127.0.0.1:8000/api/v1/wxwatch", True),
        ("http://localhost:8000/api/v1/wxwatch", True),
        ("http://api.example.test/api/v1/wxwatch", False),
        ("http://127.0.0.1.example.test/", False),
        ("ftp://127.0.0.1/", False),
        ("https://user:pass@api.example.test/", False),
    ],
)
def test_the_token_leaves_this_computer_over_https_only(url, allowed):
    if allowed:
        assert ArchiveClient(url, "t" * 32).base_url == url.rstrip("/")
    else:
        with pytest.raises(ValueError, match="WXWATCH_API_URL"):
            ArchiveClient(url, "t" * 32)


@pytest.mark.parametrize(
    ("url", "through_the_proxy"),
    [
        ("http://127.0.0.1:{port}/api", False),
        ("http://localhost:{port}/api", False),
        ("https://api.example.test/api", True),
    ],
)
def test_only_an_api_elsewhere_is_reached_through_the_proxy(
    url, through_the_proxy, monkeypatch
):
    seen = {"api": [], "proxy": []}

    def server(name):
        class Answer(BaseHTTPRequestHandler):
            def do_POST(self):
                seen[name].append(self.command)
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b"{}")

            def do_CONNECT(self):
                seen[name].append(self.command)
                self.send_error(502)

            def log_message(self, *_args):
                pass

        made = ThreadingHTTPServer(("127.0.0.1", 0), Answer)
        Thread(target=made.serve_forever, daemon=True).start()
        return made

    for name in ("no_proxy", "NO_PROXY"):
        monkeypatch.delenv(name, raising=False)
    with server("api") as api, server("proxy") as proxy:
        for name in ("http_proxy", "https_proxy", "HTTP_PROXY", "HTTPS_PROXY"):
            monkeypatch.setenv(name, f"http://127.0.0.1:{proxy.server_port}")
        client = ArchiveClient(url.format(port=api.server_port), "t" * 32)
        if through_the_proxy:
            with pytest.raises(OSError, match="502"):
                client.post("/runs", {})
        else:
            assert client.post("/runs", {}) == {}
        api.shutdown()
        proxy.shutdown()

    assert seen == (
        {"api": [], "proxy": ["CONNECT"]}
        if through_the_proxy
        else {"api": ["POST"], "proxy": []}
    )


def _closing(answers, monkeypatch):
    """A pipeline whose archive gives these answers, one for each try to finish."""
    monkeypatch.setattr(pipelines, "FINISH_RETRY_SECONDS", (0, 0, 0))
    left = list(answers)
    stats = {}

    class Client:
        def post(self, path, payload):
            assert path == "/runs/test-run/finish"
            answer = left.pop(0)
            if answer is not None:
                raise answer

    pipeline = object.__new__(FastApiPipeline)
    pipeline.client = Client()
    pipeline.run_id = "test-run"
    pipeline.crawler = SimpleNamespace(
        stats=SimpleNamespace(set_value=stats.__setitem__)
    )
    pipeline.outcome = CrawlOutcome({"cimss": CrawlPolicy(required_images=0)})
    closing = pipeline.spider_closed(SimpleNamespace(name="cimss"), "finished")
    return closing, left, stats


@pytest.mark.parametrize(
    "answers",
    [
        [None],
        [ArchiveApiError(503, "/x"), None],
        [OSError("connection reset"), ArchiveApiError(502, "/x"), None],
        # The first try arrived and only its answer was lost.
        [OSError("timed out"), ArchiveApiError(409, "/x")],
    ],
)
def test_closing_a_run_is_tried_again(answers, monkeypatch):
    closing, left, stats = _closing(answers, monkeypatch)
    asyncio.run(closing)
    assert left == [] and stats == {}


@pytest.mark.parametrize(
    "answers",
    [
        [ArchiveApiError(409, "/x")],
        [ArchiveApiError(401, "/x")],
        [ArchiveApiError(503, "/x")] * 4,
    ],
)
def test_a_run_that_cannot_be_closed_is_reported(answers, monkeypatch):
    closing, left, stats = _closing(answers, monkeypatch)
    with pytest.raises(ArchiveApiError):
        asyncio.run(closing)
    assert left == [] and stats == {FINISH_FAILED_STAT: True}


def test_api_failure_propagates_and_interrupted_run_is_failed():
    class Client:
        def post(self, path, payload):
            if path == "/ingest":
                raise RuntimeError("API unavailable")
            self.finished = payload

    pipeline = object.__new__(FastApiPipeline)
    pipeline.client = Client()
    pipeline.run_id = "test-run"
    spider = SimpleNamespace(name="cimss")
    pipeline.crawler = SimpleNamespace(spider=spider)
    pipeline.outcome = CrawlOutcome({"cimss": CrawlPolicy(required_images=0)})
    item = {
        "images": [{"path": "cimss/a.gif", "checksum": "abc"}],
        "image_urls": ["https://example.test/a.gif"],
    }
    with pytest.raises(RuntimeError, match="API unavailable"):
        asyncio.run(pipeline.process_item(item))
    asyncio.run(pipeline.spider_closed(spider, "shutdown"))
    assert pipeline.client.finished == {"status": "failed"}


@pytest.mark.parametrize("second_image", ["new", "missing", "already ingested"])
def test_ecmwf_run_requires_both_ingested_images_to_be_public(
    monkeypatch, second_image
):
    monkeypatch.setenv("WXWATCH_API_URL", "https://api.example.test/api/v1/wxwatch")
    monkeypatch.setenv("WXWATCH_INGEST_TOKEN", "t" * 32)
    monkeypatch.setenv("WXWATCH_VERIFY_FIRST_RUN", "1")
    spider = SimpleNamespace(name="ecmwf_charts", logger=logging.getLogger(__name__))
    settings = Settings({"IMAGES_STORE": "s3://bucket/wxwatch/"})
    pipeline = FastApiPipeline(SimpleNamespace(spider=spider, settings=settings))
    pipeline.run_id = "test-run"
    client = pipeline.client
    body = b"picture bytes"
    ingested = []
    downloaded = []
    finished = []

    def post(path, payload):
        if path == "/ingest":
            ingested.append(payload["storage_path"])
            return {
                "id": len(ingested),
                "created": len(ingested) == 1 or second_image != "already ingested",
            }
        assert path == "/runs/test-run/finish"
        finished.append(payload["status"])

    def open_public(request, *, timeout):
        assert request.get_method() == "GET"
        assert not request.header_items()
        url = request.full_url
        if url.startswith(client.base_url + "/public/images/"):
            image_id = url.rsplit("/", 1)[-1]
            downloaded.append(image_id)
            raise HTTPError(
                url,
                307,
                "redirect",
                {"Location": f"https://store.example.test/{image_id}"},
                None,
            )
        if second_image == "missing" and url == "https://store.example.test/2":
            raise HTTPError(url, 404, "missing", {}, None)
        return BytesIO(body)

    monkeypatch.setattr(client, "post", post)
    monkeypatch.setattr(client.opener, "open", open_public)

    async def collect():
        for index in (1, 2):
            item = {
                "observation_time": datetime.now(UTC).isoformat(),
                "file_size_bytes": len(body),
                "images": [
                    {
                        "path": f"ecmwf_charts/{index}.png",
                        "checksum": hashlib.md5(
                            body, usedforsecurity=False
                        ).hexdigest(),
                    }
                ],
                "image_urls": [f"https://example.test/{index}.png"],
            }
            if index == 2 and second_image != "new":
                with pytest.raises(
                    RuntimeError, match="public image 2|already in the archive"
                ):
                    await pipeline.process_item(item)
            else:
                await pipeline.process_item(item)
        await pipeline.spider_closed(spider, "finished")

    asyncio.run(collect())
    assert len(ingested) == 2
    assert downloaded == (["1"] if second_image == "already ingested" else ["1", "2"])
    assert finished == ["finished" if second_image == "new" else "failed"]
