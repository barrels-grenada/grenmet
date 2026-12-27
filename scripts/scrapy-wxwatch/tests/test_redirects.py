"""The request that stores a picture of the public site, made by the real downloader."""

import subprocess
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from threading import Thread

import pytest
from PIL import Image

PROJECT = Path(__file__).parents[1]
#: One picture behind each address, stored by the project's own pipeline and settings.
PROGRAM = """
import sys
from app.items import ImageItem
from app.spiders.ecmwf_charts import EcmwfChartsSpider
from app.spiders.goes19 import Goes19Spider
from scrapy import Request
from scrapy.crawler import CrawlerProcess
from scrapy.utils.project import get_project_settings


class OneServer({"goes19": Goes19Spider, "ecmwf_charts": EcmwfChartsSpider}[sys.argv[2]]):
    allowed_domains = ["127.0.0.1"]

    async def start(self):
        yield Request("data:,", callback=self.parse, dont_filter=True)

    def parse(self, response):
        for name in ("plain.png", "moved.png", "page.png"):
            yield ImageItem(
                name=name,
                fetched_at="2026-12-24T12:00:00Z",
                image_urls=[sys.argv[1] + name],
            )


settings = get_project_settings()
settings.set(
    "ITEM_PIPELINES",
    {
        "app.pipelines.SpiderNamePipeline": 100,
        "app.pipelines.MinutePathImagesPipeline": 200,
    },
    priority="cmdline",
)
settings.set("DOWNLOAD_DELAY", 0, priority="cmdline")
settings.set("AUTOTHROTTLE_ENABLED", False, priority="cmdline")
process = CrawlerProcess(settings)
process.crawl(OneServer)
process.start()
"""


@pytest.mark.parametrize("source", ["ecmwf_charts", "goes19"])
def test_a_picture_that_moved_is_not_fetched_from_the_other_place(tmp_path, source):
    picture = BytesIO()
    Image.new("RGB", (8, 6), "navy").save(picture, format="PNG")
    asked = []

    class Source(BaseHTTPRequestHandler):
        def do_GET(self):
            asked.append(self.path)
            moved = self.path == "/moved.png"
            page = self.path == "/page.png"
            self.send_response(302 if moved else 200)
            if moved:
                self.send_header("Location", "/elsewhere.png")
            if page:
                self.send_header("Content-Type", "text/html")
            self.end_headers()
            if page:
                self.wfile.write(
                    b'<html><head><meta http-equiv="refresh"'
                    b' content="0;url=/elsewhere.png"></head></html>'
                )
            elif not moved:
                self.wfile.write(picture.getvalue())

        def log_message(self, *_args):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Source) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        result = subprocess.run(
            [
                sys.executable,
                "-c",
                PROGRAM,
                f"http://127.0.0.1:{server.server_port}/",
                source,
            ],
            cwd=PROJECT,
            env={
                "PATH": "/usr/bin:/bin",
                "IMAGES_STORE": str(tmp_path),
                # Empty, so that no value of a local settings file takes their place.
                "STORAGE_ENDPOINT_URL": "",
                "STORAGE_BUCKET": "",
                "STORAGE_ACCESS_KEY_ID": "",
                "STORAGE_SECRET_ACCESS_KEY": "",
            },
            capture_output=True,
            text=True,
            timeout=60,
        )
        server.shutdown()

    assert result.returncode == 0, result.stderr
    # The maps' source is asked for its robots.txt first.
    asked = [path for path in asked if path != "/robots.txt"]
    assert sorted(asked) == ["/moved.png", "/page.png", "/plain.png"], result.stderr
    assert [path.name.rsplit("_", 1)[-1] for path in tmp_path.rglob("*.png")] == [
        "plain.png"
    ]
