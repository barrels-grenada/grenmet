from datetime import datetime, timezone, timedelta
import json
import os
import unittest
from probe import CATALOGUE, check, check_scan_api, request_headers, transition
from report import build_reports
from journal import compact
from incidents import reconcile
from alert_test import exercise
import betterstack
import io
import urllib.error
from unittest.mock import MagicMock, Mock, patch


class MonitoringTests(unittest.TestCase):
    def test_repeated_failures_and_single_recovery(self):
        state, event = transition(None, "down")
        self.assertIsNone(event)
        state, event = transition(state, "down")
        self.assertEqual(event, "opened")
        state, event = transition(state, "down")
        self.assertIsNone(event)
        for _ in range(3):
            state, event = transition(state, "up")
            self.assertIsNone(event)
        state, event = transition(state, "up")
        self.assertEqual(event, "recovered")
        _, event = transition(state, "up")
        self.assertIsNone(event)

    def test_flapping_connection_sends_one_opening_and_no_recovery(self):
        state, opened, recovered = None, 0, 0
        for status in ["down", "down", "up"] * 30:
            state, event = transition(state, status)
            opened += event == "opened"
            recovered += event == "recovered"
        self.assertEqual((opened, recovered), (1, 0))

    def test_half_down_window_opens_without_two_failures_in_a_row(self):
        state, event = None, None
        for status in ["down", "up"] * 6:
            state, event = transition(state, status)
        self.assertEqual(event, "opened")

    def test_flapping_incident_recovers_once_the_connection_is_quiet(self):
        state = None
        for status in ["down", "up"] * 6:
            state, _ = transition(state, status)
        recovered = 0
        for _ in range(12):
            state, event = transition(state, "up")
            recovered += event == "recovered"
        self.assertEqual(recovered, 1)

    def test_pending_never_becomes_healthy(self):
        services = {s["id"]: s for s in json.loads(CATALOGUE.read_text())["services"]}
        # The worker has no origin, so it can never be probed into "up".
        self.assertEqual(check(services["worker"], "production")["status"], "pending")

    def test_catalogue_provider_ids_match_the_better_stack_manifest(self):
        catalogue = json.loads(CATALOGUE.read_text())
        manifest = json.loads(
            (CATALOGUE.parents[4] / "scripts/monitoring/betterstack.json").read_text()
        )
        declared = {(r["environment"], r["kind"]): set() for r in manifest["resources"]}
        for r in manifest["resources"]:
            if "id" in r:
                declared[(r["environment"], r["kind"])].add(int(r["id"]))
        for service in catalogue["services"]:
            monitor = service["environments"]["production"]["availability"]["monitorId"]
            if monitor is not None:
                self.assertIn(monitor, declared[("production", "monitors")])
        for job in catalogue["operations"]["production"].values():
            self.assertIn(job["heartbeatId"], declared[("production", "heartbeats")])
        # Live sites without a Better Stack slot stay covered by the probe runner.
        services = {s["id"]: s for s in catalogue["services"]}
        for app in ("admin", "commit", "printix", "gmsdash", "mbia"):
            entry = services[app]["environments"]["production"]
            self.assertTrue(entry["origin"].startswith("https://"))
            self.assertNotEqual(entry["deployment"], "pending")

    def test_scan_api_probe_is_up_only_on_a_401_for_an_unknown_pairing(self):
        api = {s["id"]: s for s in json.loads(CATALOGUE.read_text())["services"]}["api"]

        def answer(code):
            opener = Mock()
            opener.open.side_effect = urllib.error.HTTPError(
                "u", code, "m", {}, io.BytesIO(b"")
            )
            return check_scan_api(api, "production", opener), opener

        up, opener = answer(401)
        self.assertEqual((up["status"], up["app"]), ("up", "printix-scan-api"))
        sent = opener.open.call_args.args[0]
        self.assertTrue(sent.full_url.endswith("/api/v1/printix/public/summary"))
        self.assertTrue(sent.get_header("Authorization").startswith("Bearer "))
        # Long enough to pass the API's length check, so the database lookup runs.
        self.assertGreaterEqual(len(sent.get_header("Authorization")) - 7, 43)
        for code in (404, 429, 500, 503):
            self.assertEqual(answer(code)[0]["status"], "down")
        ok = MagicMock()
        ok.open.return_value.__enter__.return_value.status = 200
        self.assertEqual(check_scan_api(api, "production", ok)["status"], "down")
        dead = Mock()
        dead.open.side_effect = OSError
        self.assertEqual(check_scan_api(api, "production", dead)["status"], "down")
        self.assertEqual(check_scan_api(api, "development")["status"], "pending")

    def test_staging_edge_credential_only_reaches_staging_web_hosts(self):
        services = {s["id"]: s for s in json.loads(CATALOGUE.read_text())["services"]}
        with patch.dict(os.environ, {"STAGING_PROBE_CREDENTIALS": "probe:secret"}):
            web = request_headers(services["auth"], "staging")
            self.assertEqual(web["Authorization"], "Basic cHJvYmU6c2VjcmV0")
            self.assertNotIn(
                "Authorization", request_headers(services["api"], "staging")
            )
            self.assertNotIn(
                "Authorization", request_headers(services["auth"], "production")
            )
        with patch.dict(os.environ, {"STAGING_PROBE_CREDENTIALS": ""}):
            self.assertNotIn(
                "Authorization", request_headers(services["auth"], "staging")
            )
        opener = Mock()
        opener.open.side_effect = OSError
        with patch.dict(os.environ, {"STAGING_PROBE_CREDENTIALS": "probe:secret"}):
            check(services["auth"], "staging", opener)
        sent = opener.open.call_args.args[0]
        self.assertTrue(sent.get_header("Authorization").startswith("Basic "))

    def _live(self, app):
        services = {s["id"]: s for s in json.loads(CATALOGUE.read_text())["services"]}
        live = json.loads(json.dumps(services[app]))
        live["environments"]["production"]["deployment"] = "unverified"
        return live

    def _redirected(self, location):
        opener = Mock()
        opener.open.side_effect = urllib.error.HTTPError(
            "https://admin.barrels.gd/api/health",
            302,
            "Found",
            {"Location": location},
            None,
        )
        return opener

    def test_access_token_reaches_only_staging_hosts_and_the_access_protected_one(self):
        token = {
            "PROBE_ACCESS_CLIENT_ID": "id.access",
            "PROBE_ACCESS_CLIENT_SECRET": "s",
        }
        with patch.dict(os.environ, token):
            sent = request_headers(self._live("admin"), "production")
            self.assertEqual(sent["CF-Access-Client-Id"], "id.access")
            self.assertEqual(sent["CF-Access-Client-Secret"], "s")
            for app, environment in (
                ("auth", "production"),
                ("api", "production"),
                ("events", "production"),
            ):
                service = self._live(app)
                headers = request_headers(service, environment)
                self.assertNotIn("CF-Access-Client-Id", headers)
                self.assertNotIn("CF-Access-Client-Secret", headers)
            # Every https host under the staging domain gets the token (one
            # Access gate), the API and the Cloudflare Pages ones included.
            for app in ("admin", "auth", "api", "events", "shopkeeper"):
                headers = request_headers(self._live(app), "staging")
                self.assertEqual(headers["CF-Access-Client-Id"], "id.access", app)
                self.assertEqual(headers["CF-Access-Client-Secret"], "s", app)
            # Never a host outside the staging domain, even in the staging column.
            for origin in (
                "https://admin.barrels.gd",
                "https://admin.staging.barrels.gd.evil.example",
                "https://evil-staging.barrels.gd",
                "http://admin.staging.barrels.gd",
                "https://admin.staging.barrels.gd:8443",
                "",
                None,
            ):
                service = self._live("admin")
                service["environments"]["staging"]["origin"] = origin
                headers = request_headers(service, "staging")
                self.assertNotIn("CF-Access-Client-Id", headers, origin)
                self.assertNotIn("CF-Access-Client-Secret", headers, origin)
        with patch.dict(
            os.environ,
            {"PROBE_ACCESS_CLIENT_ID": "id.access", "PROBE_ACCESS_CLIENT_SECRET": ""},
        ):
            self.assertNotIn(
                "CF-Access-Client-Id",
                request_headers(self._live("admin"), "production"),
            )

    def test_access_login_redirect_is_access_gated_without_a_token(self):
        login = "https://broad-fire-5917.cloudflareaccess.com/cdn-cgi/access/login/admin.barrels.gd"
        empty = {"PROBE_ACCESS_CLIENT_ID": "", "PROBE_ACCESS_CLIENT_SECRET": ""}
        with patch.dict(os.environ, empty):
            gated = check(self._live("admin"), "production", self._redirected(login))
            self.assertEqual(
                (gated["status"], gated["httpStatus"]), ("access-gated", 302)
            )
            # A redirect anywhere else is still down.
            elsewhere = check(
                self._live("admin"),
                "production",
                self._redirected("https://cloudflareaccess.com.evil.example/x"),
            )
            self.assertEqual(elsewhere["status"], "down")
            # Another Access team's login is not ours: down.
            other_team = check(
                self._live("admin"),
                "production",
                self._redirected("https://someone.cloudflareaccess.com/x"),
            )
            self.assertEqual(other_team["status"], "down")
            # An app that should be public is down if it starts asking for Access.
            public = check(self._live("auth"), "production", self._redirected(login))
            self.assertEqual(public["status"], "down")
        # With a token, a redirect to the login means the token was refused: down.
        with patch.dict(
            os.environ,
            {"PROBE_ACCESS_CLIENT_ID": "id.access", "PROBE_ACCESS_CLIENT_SECRET": "s"},
        ):
            refused = check(self._live("admin"), "production", self._redirected(login))
            self.assertEqual(refused["status"], "down")

    def test_staging_edge_credential_never_reaches_a_pages_host(self):
        # Shop Keeper and Salesbus have staging hosts on Cloudflare Pages, which
        # the staging Traefik does not serve and which ask for no credential.
        services = {s["id"]: s for s in json.loads(CATALOGUE.read_text())["services"]}
        with patch.dict(os.environ, {"STAGING_PROBE_CREDENTIALS": "probe:secret"}):
            for app in ("shopkeeper", "salesbus"):
                self.assertEqual(services[app]["platform"], "cloudflare-pages")
                self.assertNotIn(
                    "Authorization", request_headers(services[app], "staging")
                )
            # The same once the host is live and the check is really sent.
            live = json.loads(json.dumps(services["shopkeeper"]))
            live["environments"]["staging"]["deployment"] = "unverified"
            opener = Mock()
            opener.open.side_effect = OSError
            check(live, "staging", opener)
        sent = opener.open.call_args.args[0]
        self.assertEqual(sent.full_url, "https://shopkeeper.staging.barrels.gd/")
        self.assertIsNone(sent.get_header("Authorization"))

    def test_staging_edge_credential_follows_the_platform_for_every_service(self):
        # A wrong `platform` on any entry would send the credential to a public
        # host or withhold it from the staging Traefik, so every service with a
        # staging host is checked, not only the newest apps.
        services = json.loads(CATALOGUE.read_text())["services"]
        known = {"digitalocean", "cloudflare-pages", "vercel", "external"}
        checked = 0
        with patch.dict(os.environ, {"STAGING_PROBE_CREDENTIALS": "probe:secret"}):
            for service in services:
                self.assertIn(service["platform"], known, service["id"])
                if not service["environments"]["staging"]["origin"]:
                    continue
                checked += 1
                sent = "Authorization" in request_headers(service, "staging")
                expected = (
                    service["platform"] == "digitalocean" and service["id"] != "api"
                )
                self.assertEqual(sent, expected, service["id"])
                self.assertNotIn(
                    "Authorization",
                    request_headers(service, "production"),
                    service["id"],
                )
        self.assertGreater(checked, 10)

    def test_pages_apps_that_are_not_live_are_listed_and_never_requested(self):
        services = {s["id"]: s for s in json.loads(CATALOGUE.read_text())["services"]}
        for app in ("shopkeeper", "salesbus"):
            for environment, domain in (
                ("staging", "staging.barrels.gd"),
                ("production", "barrels.gd"),
            ):
                entry = services[app]["environments"][environment]
                self.assertEqual(entry["origin"], f"https://{app}.{domain}")
                if entry["deployment"] != "pending":
                    continue  # switched on after launch (issue #2697)
                opener = Mock()
                result = check(services[app], environment, opener)
                self.assertEqual(result["status"], "pending")
                opener.open.assert_not_called()

    def test_synthetic_alert_stays_open_until_manual_recovery(self):
        api = Mock(return_value={"data": {"id": "123"}})
        report = exercise("staging", api)
        self.assertEqual(report["status"], "opened-awaiting-email-confirmation")
        self.assertTrue(report["emailReceipt"].startswith("unknown"))
        self.assertEqual(api.call_count, 1)
        self.assertEqual(api.call_args.args[:2], ("POST", "incidents"))

    def test_synthetic_recovery_checks_identity_and_environment(self):
        for name in [
            "Real outage",
            "TEST ONLY · production · CI monitoring acceptance",
        ]:
            api = Mock(
                return_value={"data": {"id": "123", "attributes": {"name": name}}}
            )
            with self.assertRaises(ValueError):
                exercise("staging", api, "resolve", "123")
            self.assertEqual(api.call_count, 1)
        api = Mock(
            return_value={
                "data": {
                    "id": "123",
                    "attributes": {
                        "name": "TEST ONLY · staging · CI monitoring acceptance"
                    },
                }
            }
        )
        report = exercise("staging", api, "resolve", "123")
        self.assertEqual(api.call_args.args[1], "incidents/123/resolve")
        self.assertTrue(report["recoveryReceipt"].startswith("unknown"))
        for identity in ["", "../1", "１２３"]:
            api.reset_mock()
            with self.assertRaises(ValueError):
                exercise("staging", api, "resolve", identity)
            api.assert_not_called()

    def test_monthly_compaction_is_idempotent_and_expires(self):
        now = datetime.now(timezone.utc)
        sample = {
            "app": "api",
            "owner": "gaa",
            "environment": "staging",
            "status": "up",
            "timestamp": (now - timedelta(days=20)).isoformat(),
        }
        records = [{"results": [sample]}]
        first = compact(records, now)
        self.assertEqual(first[0]["monthly"][0]["samples"], 1)
        self.assertEqual(compact(first, now), first)
        self.assertEqual(compact(first, now + timedelta(days=800)), [{"monthly": []}])

    def test_incident_delivery_and_recovery_are_deduplicated(self):
        state = {"incident": True, "episode": "test", "delivery": "pending"}
        api = Mock(return_value={"data": {"id": "123"}})
        persist = Mock()
        self.assertTrue(reconcile(state, "staging", "api", persist, api))
        self.assertTrue(reconcile(state, "staging", "api", persist, api))
        self.assertEqual(api.call_count, 1)
        state["incident"] = False
        self.assertTrue(reconcile(state, "staging", "api", persist, api))
        self.assertTrue(reconcile(state, "staging", "api", persist, api))
        self.assertEqual(api.call_count, 2)

    def test_uncertain_creation_never_blindly_retries(self):
        state = {"incident": True, "episode": "test", "delivery": "creating"}
        api = Mock(return_value={"data": []})
        self.assertFalse(reconcile(state, "staging", "api", Mock(), api))
        self.assertEqual(api.call_args.args[0], "GET")

    def test_owner_separation_missing_stale_and_real_zero(self):
        catalogue = json.loads(CATALOGUE.read_text())
        now = datetime.now(timezone.utc)
        samples = [
            {
                "app": "elections",
                "environment": "development",
                "timestamp": now.isoformat(),
                "status": "up",
                "private": "secret",
            }
        ]
        reports = build_reports(catalogue, samples, now)
        self.assertNotIn("secret", json.dumps(reports))
        self.assertNotIn("elections", json.dumps(reports["gaa"]))
        rows = next(
            s for s in reports["barrels"]["services"] if s["app"] == "elections"
        )["windows"]
        self.assertEqual(rows[0]["availability"]["failures"], 0)
        self.assertIsNone(rows[2]["availability"]["failures"])
        stale = build_reports(catalogue, samples, now + timedelta(hours=1))
        row = next(s for s in stale["barrels"]["services"] if s["app"] == "elections")[
            "windows"
        ][0]
        self.assertIsNone(row["availability"]["sampledAvailability"])

    def test_a_provider_refusal_names_its_status_and_reason_without_urls(self):
        body = json.dumps(
            {
                "errors": {
                    "url": ["is invalid, see https://example.com/heartbeat/abc123"]
                }
            }
        ).encode()
        refusal = urllib.error.HTTPError(
            "https://provider.invalid/monitors",
            422,
            "Unprocessable",
            {},
            io.BytesIO(body),
        )
        opener = Mock()
        opener.open.side_effect = refusal
        with (
            patch.dict(os.environ, {"BETTERSTACK_API_TOKEN": "token-not-shown"}),
            patch("betterstack.urllib.request.build_opener", return_value=opener),
            self.assertRaises(betterstack.ProviderRefusal) as caught,
        ):
            betterstack.request("POST", "monitors", {"url": "https://x.invalid"})
        message = str(caught.exception)
        self.assertIn("POST monitors answered HTTP 422", message)
        self.assertIn("is invalid", message)
        self.assertNotIn("abc123", message)
        self.assertNotIn("token-not-shown", message)

    def test_redaction_removes_tokens_bearers_and_scheme_less_heartbeat_paths(self):
        with patch.dict(os.environ, {"BETTERSTACK_API_TOKEN": "tok-short"}):
            text = betterstack.redact(
                "echo tok-short; Authorization: Bearer abc.def; "
                "uptime.betterstack.com/api/v1/heartbeat/zK1shortone; "
                "key ABCDEFGHIJKLMNOPQRSTUVWX; url is invalid"
            )
        for secret in (
            "tok-short",
            "abc.def",
            "zK1shortone",
            "ABCDEFGHIJKLMNOPQRSTUVWX",
        ):
            self.assertNotIn(secret, text)
        self.assertIn("url is invalid", text)

    def test_a_refusal_without_a_readable_body_still_names_the_status(self):
        refusal = urllib.error.HTTPError(
            "https://provider.invalid/monitors", 302, "Found", {}, io.BytesIO(b"<html>")
        )
        self.assertEqual(betterstack.refusal_reason(refusal), "no readable reason")

    def test_a_new_resource_is_created_without_a_team_field(self):
        config = {
            "teamId": 1,
            "limitsVerified": True,
            "limits": {"monitors": 10, "heartbeats": 10},
            "resources": [
                {
                    "kind": "heartbeats",
                    "environment": "production",
                    "settings": {"name": "Production · sample", "paused": True},
                }
            ],
        }
        live = {"monitors": [], "heartbeats": []}
        (change,) = betterstack.plan(config, "production", live)
        self.assertEqual(change["method"], "POST")
        self.assertEqual(
            change["settings"], {"name": "Production · sample", "paused": True}
        )


if __name__ == "__main__":
    unittest.main()
