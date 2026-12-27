import http.client
import json
import socket
import subprocess
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest.mock import patch

import weather_health as wh

READY = json.dumps({"status": "ready"})
COLLECTIONS = json.dumps({"collections": [{"id": "x"}]})


class Server:
    """A throwaway loopback HTTP server with a fixed reply and optional delay."""

    def __init__(self, body, status=200, delay=0.0):
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                outer.hosts.append(self.headers.get("Host"))
                time.sleep(delay)
                self.send_response(status)
                self.end_headers()
                try:
                    self.wfile.write(body.encode())
                except OSError:
                    pass

            def log_message(self, *args):
                pass

        self.hosts = []
        self.httpd = HTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.httpd.server_port}/"
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


def surface(url, expect=wh.expect_surface):
    return ("surface", "http", url, {"Host": "surface.barrels.gd"}, expect)


class CheckTests(unittest.TestCase):
    def test_healthy(self):
        server = Server(READY)
        self.addCleanup(server.close)
        self.assertIsNone(wh.run_check(surface(server.url)))
        self.assertEqual(server.hosts, ["surface.barrels.gd"])

    def test_down_connection_refused(self):
        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        sock.close()
        reason = wh.run_check(surface(f"http://127.0.0.1:{port}/"))
        self.assertIn("unreachable", reason)

    def test_timeout_is_a_failure(self):
        server = Server(READY, delay=1.0)
        self.addCleanup(server.close)

        def fetch(url, headers):
            return wh.http_fetch(url, headers, timeout=0.2)

        reason = wh.run_check(surface(server.url), fetch=fetch)
        self.assertIn("no answer within", reason)

    def test_slow_but_correct_is_a_failure(self):
        def fetch(url, headers):
            return 200, READY, wh.SLOW_SECONDS + 1

        self.assertIn("slow", wh.run_check(surface("http://x/"), fetch=fetch))

    def test_wrong_answer_with_status_200(self):
        server = Server(json.dumps({"status": "starting"}))
        self.addCleanup(server.close)
        self.assertIn("ready", wh.run_check(surface(server.url)))

    def test_wis2box_needs_a_collections_list(self):
        target = ("w", "http", "http://x/", {}, wh.expect_collections)
        self.assertIsNone(
            wh.run_check(target, fetch=lambda u, h: (200, COLLECTIONS, 0.1))
        )
        self.assertIn(
            "collections", wh.run_check(target, fetch=lambda u, h: (200, "{}", 0.1))
        )
        self.assertIn(
            "JSON", wh.run_check(target, fetch=lambda u, h: (200, "<html>", 0.1))
        )

    def test_redirect_is_not_followed(self):
        server = Server("", status=302)
        self.addCleanup(server.close)
        self.assertEqual(wh.run_check(surface(server.url)), "HTTP 302")

    def test_elasticsearch(self):
        target = ("es", "docker", "elasticsearch", {}, None)
        self.assertIsNone(wh.run_check(target, docker=lambda n: (0, "healthy")))
        self.assertIn(
            "starting", wh.run_check(target, docker=lambda n: (0, "starting"))
        )
        self.assertIn("failed", wh.run_check(target, docker=lambda n: (1, "")))


class StateTests(unittest.TestCase):
    def test_single_failure_does_not_alert(self):
        entry, kind = wh.step({}, "down")
        self.assertIsNone(kind)
        self.assertEqual(entry["failures"], 1)

    def test_two_in_a_row_alerts_once_then_quiet(self):
        entry, kind = wh.step({}, "x")
        entry, kind = wh.step(entry, "x")
        self.assertEqual(kind, "down")
        entry["alerted"] = True
        entry, kind = wh.step(entry, "x")
        self.assertIsNone(kind)

    def test_success_between_failures_resets_the_count(self):
        entry, _ = wh.step({}, "x")
        entry, kind = wh.step(entry, None)
        self.assertIsNone(kind)
        entry, kind = wh.step(entry, "x")
        self.assertIsNone(kind)

    def test_recovery_alerts_once(self):
        entry, kind = wh.step({"failures": 3, "alerted": True}, None)
        self.assertEqual(kind, "recovered")
        entry["recovery_pending"] = False  # the recovery alert was sent
        entry, kind = wh.step(entry, None)
        self.assertIsNone(kind)


class RunTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.state = Path(self.dir.name) / "sub" / "state.json"
        self.sent = []
        self.up = True

    def run_once(self, alert_ok=True):
        def fetch(url, headers):
            if not self.up:
                raise ConnectionRefusedError()
            return 200, (READY if "8081" in url else COLLECTIONS), 0.1

        def docker(name):
            return (0, "healthy" if self.up else "unhealthy")

        def alert(text):
            self.sent.append(text)
            return alert_ok

        return wh.run_all({}, self.state, "h", fetch, docker, alert)

    def test_down_recovery_cycle(self):
        self.assertEqual(self.run_once(), 0)
        self.up = False
        self.assertEqual(self.run_once(), 1)
        self.assertEqual(self.sent, [])
        self.assertEqual(self.run_once(), 1)
        # One comment lists all three targets.
        self.assertEqual(len(self.sent), 1)
        for name in ("surface-local", "wis2box-local", "elasticsearch"):
            self.assertIn(f"DOWN {name}", self.sent[0])
        self.run_once()
        self.run_once()
        self.assertEqual(len(self.sent), 1)
        self.up = True
        self.assertEqual(self.run_once(), 0)
        self.assertEqual(len(self.sent), 2)
        self.assertIn("RECOVERED surface-local", self.sent[1])
        self.run_once()
        self.assertEqual(len(self.sent), 2)

    def test_failed_alert_is_retried_and_exits_2(self):
        self.up = False
        self.run_once()
        self.assertEqual(self.run_once(alert_ok=False), 2)
        self.assertEqual(len(self.sent), 1)
        self.assertEqual(self.run_once(), 1)
        self.assertEqual(len(self.sent), 2)
        self.assertEqual(self.run_once(), 1)
        self.assertEqual(len(self.sent), 2)

    def test_failed_recovery_alert_does_not_silence_the_next_outage(self):
        self.up = False
        self.run_once()
        self.run_once()
        self.up = True
        self.assertEqual(self.run_once(alert_ok=False), 2)
        self.assertEqual(len(self.sent), 2)
        self.up = False
        self.run_once()
        self.assertEqual(len(self.sent), 2)
        self.run_once()
        self.assertEqual(len(self.sent), 3)
        self.assertIn("DOWN surface-local", self.sent[2])

    def test_failed_recovery_alert_is_retried(self):
        self.up = False
        self.run_once()
        self.run_once()
        self.up = True
        self.run_once(alert_ok=False)
        self.run_once()
        self.assertEqual(len(self.sent), 3)
        self.assertIn("RECOVERED", self.sent[2])
        self.run_once()
        self.assertEqual(len(self.sent), 3)

    def test_a_crashing_check_counts_as_a_failure_and_state_is_saved(self):
        def fetch(url, headers):
            raise http.client.IncompleteRead(b"")

        target = surface("http://x/")
        self.assertIn("IncompleteRead", wh.run_check(target, fetch=fetch))
        deep = "[" * 100000
        target = ("s", "http", "http://x/", {}, wh.expect_surface)
        # Depending on the interpreter this is a decode error or a RecursionError;
        # either way it is a failed check and nothing escapes.
        self.assertIsNotNone(wh.run_check(target, fetch=lambda u, h: (200, deep, 0.1)))
        with patch.object(wh.json, "loads", side_effect=RecursionError):
            reason = wh.run_check(target, fetch=lambda u, h: (200, "{}", 0.1))
        self.assertIn("RecursionError", reason)
        self.assertEqual(
            wh.run_all(
                {}, self.state, "h", fetch, lambda n: (0, "healthy"), lambda t: True
            ),
            1,
        )
        self.assertTrue(self.state.exists())

    def test_state_file_persists_and_holds_no_secret(self):
        self.up = False
        self.run_once()
        data = json.loads(self.state.read_text())
        self.assertEqual(
            data["surface-local"],
            {"failures": 1, "alerted": False, "recovery_pending": False},
        )

    def test_corrupt_state_is_ignored(self):
        self.state.parent.mkdir(parents=True)
        for bad in (
            "{not json",
            "[]",
            '{"surface-local": 5}',
            '{"surface-local": {"failures": "x"}}',
            '{"surface-local": {"failures": true}}',
            '{"surface-local": {"failures": 1, "alerted": "yes"}}',
        ):
            self.state.write_text(bad)
            self.assertEqual(wh.load_state(self.state), {}, bad)
            self.assertEqual(self.run_once(), 0)


class UndeliverableAlertTests(unittest.TestCase):
    def test_run_saves_state_and_exits_2_when_gh_is_missing(self):
        for error in (FileNotFoundError("gh"), subprocess.TimeoutExpired("gh", 60)):
            with tempfile.TemporaryDirectory() as tmp:
                state = Path(tmp) / "state.json"

                def run(args, error=error, **kwargs):
                    raise error

                def alert(text):
                    return wh.send_alert(text, run=run)

                def fetch(url, headers):
                    raise ConnectionRefusedError()

                def docker(name):
                    return (0, "healthy")

                wh.run_all({}, state, "h", fetch, docker, alert)
                code = wh.run_all({}, state, "h", fetch, docker, alert)
                self.assertEqual(code, 2)
                data = json.loads(state.read_text())
                self.assertEqual(data["surface-local"]["failures"], 2)
                self.assertFalse(data["surface-local"]["alerted"])


class TargetTests(unittest.TestCase):
    def test_public_names_off_by_default(self):
        self.assertEqual(len(wh.build_targets({})), 3)

    def test_surface_local_uses_the_loopback_host(self):
        server = Server(READY)
        self.addCleanup(server.close)
        with patch.object(wh, "LOCAL_SURFACE", server.url):
            surface_local, *_ = wh.build_targets({})

        with patch.dict("os.environ", {"no_proxy": "127.0.0.1"}):
            self.assertIsNone(wh.run_check(surface_local))
        self.assertEqual(server.hosts, [f"127.0.0.1:{server.httpd.server_port}"])

    def test_staging_gets_the_access_token_only_on_staging(self):
        env = {
            "WEATHER_HEALTH_PUBLIC": "staging",
            "PROBE_ACCESS_CLIENT_ID": "id-test-01",
            "PROBE_ACCESS_CLIENT_SECRET": "secret-test-01",
        }
        targets = wh.build_targets(env)
        public = [t for t in targets if t[0].endswith("-staging")]
        self.assertEqual(len(public), 2)
        for target in public:
            self.assertTrue(target[2].startswith("https://"))
            self.assertIn("staging.barrels.gd", target[2])
            self.assertEqual(target[3]["CF-Access-Client-Id"], "id-test-01")
        for target in targets:
            if not target[0].endswith("-staging"):
                self.assertNotIn("CF-Access-Client-Id", target[3])
        self.assertFalse(wh.is_staging_https("https://surface.barrels.gd/"))
        self.assertFalse(
            wh.is_staging_https("https://evil-staging.barrels.gd.example/")
        )
        self.assertFalse(wh.is_staging_https("http://surface.staging.barrels.gd/"))


class AlertTests(unittest.TestCase):
    def fake(self, listed, commented=0):
        calls = []

        def run(args, **kwargs):
            calls.append((args, kwargs))
            if args[1] == "issue" and args[2] == "list":
                return type("R", (), {"returncode": 0, "stdout": listed})()
            return type("R", (), {"returncode": commented, "stdout": ""})()

        return run, calls

    def test_comments_on_the_factory_landed_issue(self):
        run, calls = self.fake("123\n")
        self.assertTrue(wh.send_alert("hello", run=run))
        self.assertEqual(calls[1][0][:4], ["gh", "issue", "comment", "123"])
        self.assertEqual(calls[1][1]["input"], "hello")

    def test_missing_gh_or_timeout_is_a_failed_send(self):
        for error in (
            FileNotFoundError("gh"),
            subprocess.TimeoutExpired("gh", 60),
        ):

            def run(args, error=error, **kwargs):
                raise error

            self.assertFalse(wh.send_alert("hello", run=run))

    def test_no_open_issue_means_no_alert(self):
        run, calls = self.fake("")
        self.assertFalse(wh.send_alert("hello", run=run))
        self.assertEqual(len(calls), 1)


if __name__ == "__main__":
    unittest.main()
