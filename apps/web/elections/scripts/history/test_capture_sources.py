"""Checks for the source downloader; no network requests."""

import hashlib
import io
import json
import tempfile
import unittest
from contextlib import redirect_stdout
from http.client import HTTPResponse, IncompleteRead
from pathlib import Path
from unittest.mock import patch
from urllib.request import Request

from capture_sources import (
    GEOBOUNDARIES,
    SOURCES,
    CheckedRedirects,
    Source,
    capture,
    check_output_folder,
    fetch,
    read_all,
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


class Connection:
    def __init__(self, data):
        self.data = data

    def makefile(self, _mode):
        return io.BytesIO(self.data)


def response(head, body):
    answer = HTTPResponse(
        Connection(b"HTTP/1.1 200 OK\r\n" + head + b"\r\n\r\n" + body)
    )
    answer.begin()
    return answer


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

    def test_a_cut_off_download_does_not_stop_the_rest(self):
        page = Source("b.html", "https://example.org/b", "secondary")
        with answers({PDF.url: IncompleteRead(b"%PDF"), page.url: b"ok"}):
            self.assertEqual(self.run_quietly([PDF, page]), 1)
        self.assertFalse((self.root / PDF.path).exists())
        self.assertTrue((self.root / "b.html").exists())

    def test_notices_a_cut_off_or_oversized_download(self):
        whole = response(b"Content-Length: 4", b"%PDF")
        self.assertEqual(read_all(whole), b"%PDF")
        for head, body in (
            (b"Content-Length: 9", b"%PDF"),
            (b"Transfer-Encoding: chunked", b"9\r\n%PDF"),
        ):
            with self.subTest(head=head), self.assertRaises(IncompleteRead):
                read_all(response(head, body))
        with self.assertRaises(ValueError):
            read_all(response(b"Content-Length: 4", b"%PDF"), limit=3)

    def test_a_page_in_place_of_the_metadata_fails_and_is_not_saved(self):
        metadata = Source(GEOBOUNDARIES, "https://example.org/api", "open")
        for page in (b"<html>Busy", b"[]"):
            with self.subTest(page=page), answers({metadata.url: page}):
                self.assertEqual(self.run_quietly([metadata]), 1)
                self.assertFalse((self.root / GEOBOUNDARIES).exists())

    def test_a_bad_metadata_file_on_disk_is_a_failure_not_a_crash(self):
        metadata = Source(GEOBOUNDARIES, "https://example.org/api", "open")
        (self.root / GEOBOUNDARIES).parent.mkdir()
        (self.root / GEOBOUNDARIES).write_text("<html>Busy")
        self.assertEqual(self.run_quietly([metadata]), 1)

    def test_an_interrupted_write_leaves_no_file_to_keep(self):
        with (
            answers({PDF.url: b"%PDF-1"}),
            patch("capture_sources.os.replace", side_effect=OSError("stopped")),
        ):
            self.assertEqual(self.run_quietly([PDF]), 1)
        self.assertFalse((self.root / PDF.path).exists())
        with answers({PDF.url: b"%PDF-1"}):
            self.assertEqual(capture(PDF, self.root), "downloaded")

    def test_refuses_a_folder_inside_any_git_checkout(self):
        worktree = self.root / "worktree"
        worktree.mkdir()
        (worktree / ".git").write_text("gitdir: elsewhere")
        here = Path(__file__).parent
        for inside in (here, here / "new", worktree, worktree / "private/new"):
            with self.subTest(inside=inside), self.assertRaises(ValueError):
                check_output_folder(inside)
        check_output_folder(self.root / "sources")

    def test_refuses_other_addresses_before_any_request(self):
        for url in (
            "http://www.ifes.org/a",
            "file:///etc/passwd",
            "https://169.254.169.254/latest",
            "https://ifes.org.example.org/a",
        ):
            with self.subTest(url=url):
                with self.assertRaises(ValueError):
                    fetch(url)
                with self.assertRaises(ValueError):
                    self.redirect(url)
        self.redirect("https://ifes.org/a")

    def redirect(self, url):
        start = Request("https://www.ifes.org/start")
        return CheckedRedirects().redirect_request(start, None, 302, "", {}, url)

    def test_the_list_has_https_addresses_and_unique_paths(self):
        self.assertTrue(all(s.url.startswith("https://") for s in SOURCES))
        self.assertEqual(len({s.path for s in SOURCES}), len(SOURCES))


if __name__ == "__main__":
    unittest.main()
