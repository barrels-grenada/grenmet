"""#4083: SURFACE is login-only. Anonymous requests must not read observations."""

from django.contrib.auth import get_user_model
from django.test import Client, SimpleTestCase, TestCase
from django.urls import reverse

from tempestas_api import settings as settings_module

# Plain Django views (no decorator, no DRF) that used to answer anonymously.
PLAIN_DATA_PATHS = [
    "/api/rawdata/",
    "/api/hourlysummaries/",
    "/api/dailysummaries/",
    "/api/monthlysummaries/",
    "/api/yearlysummaries/",
    "/api/last24hrsummaries/",
    "/api/station_report/",
    "/api/variable-report/",
]
# DRF views that relied on DRF's old open default.
DRF_DATA_PATHS = [
    "/api/livedata/ABC/",
    "/api/station_telemetry_data/2026-12-01",
    "/api/raw_data_last_24h/1/",
    "/api/latest_data/1/",
    "/api/daily_means/",
    "/api/data_inventory/",
    "/api/data_inventory_by_station/",
    "/api/task/abc/",
    "/api/stations/",
    "/api/variables/",
]


class DefaultPermissionTests(SimpleTestCase):
    def test_drf_is_closed_by_default(self):
        self.assertEqual(
            settings_module.REST_FRAMEWORK["DEFAULT_PERMISSION_CLASSES"],
            ("rest_framework.permissions.IsAuthenticated",),
        )

    def test_login_middleware_is_installed(self):
        self.assertIn("wx.middleware.LoginRequiredMiddleware", settings_module.MIDDLEWARE)


class AnonymousAccessTests(SimpleTestCase):
    def test_plain_data_views_answer_401(self):
        client = Client()
        for path in PLAIN_DATA_PATHS:
            with self.subTest(path=path):
                self.assertEqual(client.get(path).status_code, 401)

    def test_drf_data_views_are_refused(self):
        client = Client()
        for path in DRF_DATA_PATHS:
            with self.subTest(path=path):
                self.assertIn(client.get(path).status_code, (401, 403))

    def test_pages_redirect_to_login(self):
        response = Client().get("/")
        self.assertEqual(response.status_code, 302)
        self.assertTrue(response["Location"].startswith("/accounts/login/"))

    def test_basic_auth_header_does_not_open_plain_views(self):
        response = Client().get("/api/rawdata/", HTTP_AUTHORIZATION="Basic YTpi")
        self.assertEqual(response.status_code, 401)


class SignedInAccessTests(TestCase):
    def test_signed_in_session_passes_the_middleware(self):
        user = get_user_model().objects.create_user("surface-test-user", password="surface-test-pass-01")
        client = Client(raise_request_exception=False)
        client.force_login(user)
        for path in PLAIN_DATA_PATHS + DRF_DATA_PATHS:
            with self.subTest(path=path):
                # Past the login layer: views may still fail on an empty database,
                # but never with the anonymous refusal or the login redirect.
                self.assertNotIn(client.get(path).status_code, (401, 302))

    def test_public_paths_stay_reachable(self):
        client = Client()
        self.assertEqual(client.get("/accounts/login/").status_code, 200)
        # Readiness reads the database, so it lives in a TestCase.
        self.assertNotIn(client.get("/health/ready/").status_code, (301, 302, 401))
