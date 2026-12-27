"""Checks for the source downloader; no network requests."""

import hashlib
import io
import json
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

from capture_sources import (
    GEOBOUNDARIES,
    REPO,
    SOURCES,
    Source,
    capture,
    check_output_folder,
    fetch,
    run,
)

PDF = Source("a/report.pdf", "https://example.org/report.pdf", "official")


def answers(replies):
    def reply(url):
        value = replies[url]
        if isinstance(value, Exception):
            raise value
        return value, "application/octet-stream", url

    return patch("capture_sources.fetch", side_effect=reply)


class CaptureTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)

    def run_quietly(self, sources):
        with redirect_stdout(io.StringIO()):
            return run(self.root, sources)

    def test_writes_the_file_and_where_it_came_from(self):
        with answers({PDF.url: b"%PDF-1"}):
            self.assertEqual(capture(PDF, self.root), "downloaded")
        record = json.loads((self.root / "a/report.pdf.source.json").read_text())
        self.assertEqual(record["url"], PDF.url)
        self.assertEqual(record["sha256"], hashlib.sha256(b"%PDF-1").hexdigest())

    def test_never_replaces_a_file(self):
        with answers({PDF.url: b"%PDF-1"}):
            capture(PDF, self.root)
        with answers({PDF.url: b"%PDF-2"}):
            self.assertEqual(capture(PDF, self.root), "kept")
        self.assertEqual((self.root / PDF.path).read_bytes(), b"%PDF-1")

    def test_an_error_page_is_not_saved_as_a_pdf(self):
        with answers({PDF.url: b"<html>Not found"}), self.assertRaises(ValueError):
            capture(PDF, self.root)
        self.assertEqual(list(self.root.rglob("*")), [])

    def test_one_failure_does_not_stop_the_rest(self):
        page = Source("b.html", "https://example.org/b", "secondary")
        with answers({PDF.url: OSError("down"), page.url: b"ok"}):
            self.assertEqual(self.run_quietly([PDF, page]), 1)
        self.assertTrue((self.root / "b.html").exists())

    def test_follows_the_boundary_links_in_the_metadata(self):
        metadata = Source(GEOBOUNDARIES, "https://example.org/api", "open")
        shapes = "https://example.org/shapes.geojson"
        links = json.dumps({"gjDownloadURL": shapes}).encode()
        with answers({metadata.url: links, shapes: b"{}"}):
            self.assertEqual(self.run_quietly([metadata]), 0)
        self.assertTrue((self.root / "geography/geoboundaries.geojson").exists())

    def test_refuses_a_folder_inside_the_repository(self):
        for inside in (REPO, REPO / "apps/web/elections/sources"):
            with self.subTest(inside=inside), self.assertRaises(ValueError):
                check_output_folder(inside)
        check_output_folder(REPO / "private/elections")
        check_output_folder(self.root)

    def test_refuses_addresses_that_are_not_https(self):
        for url in ("http://example.org/a", "file:///etc/passwd"):
            with self.subTest(url=url), self.assertRaises(ValueError):
                fetch(url)

    def test_the_list_has_https_addresses_and_unique_paths(self):
        self.assertTrue(all(s.url.startswith("https://") for s in SOURCES))
        self.assertEqual(len({s.path for s in SOURCES}), len(SOURCES))


if __name__ == "__main__":
    unittest.main()
