"""#4087: export download and delete views take a database id, not a path."""

import json
import os
import tempfile
from unittest import mock
from urllib.parse import urlencode

from django.contrib.auth import get_user_model
from django.test import Client, TestCase, override_settings

from wx.export_files import prepared_by_label
from wx.models import CombineDataFile, DataFile, DataFileStation

DOWNLOAD = "/wx/data/export/download/"
DOWNLOAD_XLSX = "/wx/data/export/download_xlsx/"
DELETE = "/wx/data/export/delete/"
REMOVE_MANUAL = "/wx/data/manual-import/remove-file/"


class ExportFileAccessTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        User = get_user_model()
        cls.alice = User.objects.create_user("alice", password="x", first_name="Alice", last_name="Able")
        cls.bob = User.objects.create_user("bob", password="x")
        cls.staff = User.objects.create_user("lead", password="x", is_staff=True)
        cls.alice_file = DataFile.objects.create(prepared_by=prepared_by_label(cls.alice), requested_by=cls.alice)
        cls.bob_file = DataFile.objects.create(prepared_by=prepared_by_label(cls.bob), requested_by=cls.bob)
        cls.alice_combined = CombineDataFile.objects.create(
            prepared_by=prepared_by_label(cls.alice), requested_by=cls.alice, stations_ids="1_", variable_ids="1_"
        )

    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        override = override_settings(EXPORTED_DATA_CELERY_PATH=self.dir.name + "/")
        override.enable()
        self.addCleanup(override.disable)
        patcher = mock.patch("wx.decorators.user_can", return_value=True)
        patcher.start()
        self.addCleanup(patcher.stop)
        # a file outside the export directory that no request may reach
        self.secret = os.path.join(tempfile.mkdtemp(), "secret.csv")
        with open(self.secret, "w") as fh:
            fh.write("secret")

    def write(self, name, text="a,b\n1,2\n"):
        with open(os.path.join(self.dir.name, name), "w") as fh:
            fh.write(text)

    def body(self, response):
        return b"".join(response.streaming_content).decode()

    def test_own_file_is_served(self):
        self.write(f"{self.alice_file.pk}.csv")
        self.client.force_login(self.alice)
        response = self.client.get(DOWNLOAD, {"id": str(self.alice_file.pk)})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.body(response), "a,b\n1,2\n")

    def test_own_combined_file_is_served(self):
        self.write(f"combine-{self.alice_combined.pk}.xlsx", "xlsx")
        self.client.force_login(self.alice)
        response = self.client.get(DOWNLOAD, {"id": f"combine-{self.alice_combined.pk}"})
        self.assertEqual(response.status_code, 200)

    def test_staff_can_read_any_file(self):
        self.write(f"{self.alice_file.pk}.csv")
        self.client.force_login(self.staff)
        self.assertEqual(self.client.get(DOWNLOAD, {"id": str(self.alice_file.pk)}).status_code, 200)

    def test_other_users_file_is_refused(self):
        self.write(f"{self.alice_file.pk}.csv")
        self.client.force_login(self.bob)
        for url in (DOWNLOAD, DOWNLOAD_XLSX):
            with self.subTest(url=url):
                self.assertEqual(self.client.get(url, {"id": str(self.alice_file.pk)}).status_code, 404)
        self.assertEqual(self.client.get(DOWNLOAD, {"id": f"combine-{self.alice_combined.pk}"}).status_code, 404)

    def test_paths_are_refused(self):
        self.client.force_login(self.alice)
        stem = self.secret[: -len(".csv")]
        bad_ids = [
            "../secret",
            "../../etc/passwd",
            "/etc/passwd",
            stem,
            self.secret,
            f"{self.alice_file.pk}/../{self.alice_file.pk}",
            f"{self.alice_file.pk}.csv",
            f"combine-../{self.alice_file.pk}",
            "combine",
            "-1",
            "1e3",
            " 1",
            "1\n",
            "",
        ]
        for url in (DOWNLOAD, DOWNLOAD_XLSX, DELETE):
            send = (lambda u, q: self.client.post(f"{u}?{urlencode(q)}")) if url == DELETE else self.client.get
            for bad in bad_ids:
                with self.subTest(url=url, id=bad):
                    self.assertEqual(send(url, {"id": bad}).status_code, 404)
        self.assertEqual(self.client.get(DOWNLOAD).status_code, 404)
        self.assertTrue(os.path.exists(self.secret))
        self.assertTrue(DataFile.objects.filter(pk=self.alice_file.pk).exists())

    def test_unknown_id_is_404_not_500(self):
        self.client.force_login(self.alice)
        self.assertEqual(self.client.post(DELETE + "?id=999999").status_code, 404)

    def test_delete_refuses_get_and_needs_csrf(self):
        self.write(f"{self.alice_file.pk}.csv")
        self.client.force_login(self.alice)
        self.assertEqual(self.client.get(DELETE, {"id": str(self.alice_file.pk)}).status_code, 405)
        strict = Client(enforce_csrf_checks=True)
        strict.force_login(self.alice)
        self.assertEqual(strict.post(f"{DELETE}?id={self.alice_file.pk}").status_code, 403)
        self.assertTrue(DataFile.objects.filter(pk=self.alice_file.pk).exists())

    def test_unowned_row_is_staff_only(self):
        orphan = DataFile.objects.create(prepared_by=prepared_by_label(self.alice))
        self.write(f"{orphan.pk}.csv")
        self.client.force_login(self.alice)
        self.assertEqual(self.client.get(DOWNLOAD, {"id": str(orphan.pk)}).status_code, 404)
        self.client.force_login(self.staff)
        self.assertEqual(self.client.get(DOWNLOAD, {"id": str(orphan.pk)}).status_code, 200)

    def test_lists_are_filtered_to_owner(self):
        self.client.force_login(self.bob)
        ids = [row["id"] for row in self.client.get("/wx/data/export/files/").json()]
        self.assertEqual(ids, [self.bob_file.pk])
        self.assertEqual(self.client.get("/wx/data/export/combine_files/").json(), [])
        self.client.force_login(self.staff)
        ids = {row["id"] for row in self.client.get("/wx/data/export/files/").json()}
        self.assertEqual(ids, {self.alice_file.pk, self.bob_file.pk})
        self.assertEqual(len(self.client.get("/wx/data/export/combine_files/").json()), 1)

    def test_manual_import_requires_csrf_and_uses_own_folder(self):
        from wx.export_files import manual_check_dir
        strict = Client(enforce_csrf_checks=True)
        strict.force_login(self.alice)
        for path in ("check/", "remove-file/", "upload-files/"):
            with self.subTest(path=path):
                self.assertEqual(strict.post("/wx/data/manual-import/" + path, "{}", content_type="application/json").status_code, 403)
        self.assertNotEqual(manual_check_dir(self.alice), manual_check_dir(self.bob))

    def test_lists_return_200(self):
        self.client.force_login(self.alice)
        self.assertEqual(self.client.get("/wx/data/export/combine_files/").status_code, 200)
        self.assertEqual(self.client.get("/wx/data/export/files/").status_code, 200)
        self.assertEqual(self.client.get("/wx/data/manual-import/data-files/").status_code, 200)

    def test_manual_file_delete_is_post_with_csrf(self):
        self.client.force_login(self.alice)
        self.assertEqual(self.client.get("/wx/data/manual-import/delete/?id=1").status_code, 405)
        strict = Client(enforce_csrf_checks=True)
        strict.force_login(self.alice)
        self.assertEqual(strict.post("/wx/data/manual-import/delete/?id=1").status_code, 403)

    def test_schedule_and_combine_need_csrf(self):
        strict = Client(enforce_csrf_checks=True)
        strict.force_login(self.alice)
        for path in ("/wx/data/export/schedule/", "/wx/data/export/combine_xlsx/"):
            with self.subTest(path=path):
                response = strict.post(path, "{}", content_type="application/json")
                self.assertEqual(response.status_code, 403)

    def test_delete_own_file_removes_record_and_file(self):
        self.write(f"{self.alice_file.pk}.csv")
        DataFileStation.objects.filter(datafile=self.alice_file).delete()
        self.client.force_login(self.alice)
        response = self.client.post(f"{DELETE}?id={self.alice_file.pk}")
        self.assertEqual(response.status_code, 200)
        self.assertFalse(DataFile.objects.filter(pk=self.alice_file.pk).exists())
        self.assertFalse(os.path.exists(os.path.join(self.dir.name, f"{self.alice_file.pk}.csv")))

    def test_delete_other_users_file_changes_nothing(self):
        self.write(f"{self.alice_file.pk}.csv")
        self.client.force_login(self.bob)
        response = self.client.post(f"{DELETE}?id={self.alice_file.pk}")
        self.assertEqual(response.status_code, 404)
        self.assertTrue(DataFile.objects.filter(pk=self.alice_file.pk).exists())
        self.assertTrue(os.path.exists(os.path.join(self.dir.name, f"{self.alice_file.pk}.csv")))

    def test_delete_own_combined_file(self):
        self.write(f"combine-{self.alice_combined.pk}.xlsx", "xlsx")
        self.client.force_login(self.alice)
        response = self.client.post(f"{DELETE}?id=combine-{self.alice_combined.pk}")
        self.assertEqual(response.status_code, 200)
        self.assertFalse(CombineDataFile.objects.filter(pk=self.alice_combined.pk).exists())
        self.assertFalse(os.path.exists(os.path.join(self.dir.name, f"combine-{self.alice_combined.pk}.xlsx")))

    def test_manual_import_remove_refuses_paths(self):
        self.client.force_login(self.alice)
        for bad in ("../secret.csv", self.secret, "..", "a/../b"):
            with self.subTest(file=bad):
                response = self.client.post(REMOVE_MANUAL, json.dumps({"file": bad}), content_type="application/json")
                self.assertEqual(response.status_code, 404)
        self.assertTrue(os.path.exists(self.secret))


class BackfillRequestedByTests(TestCase):
    def test_links_only_unambiguous_names(self):
        import importlib

        from django.apps import apps

        migration = importlib.import_module("wx.migrations.0080_export_requested_by")
        User = get_user_model()
        ann = User.objects.create_user("ann", password="x", first_name="Ann", last_name="Lee")
        User.objects.create_user("twin1", password="x", first_name="Sam", last_name="Roe")
        User.objects.create_user("twin2", password="x", first_name="Sam", last_name="Roe")
        solo = User.objects.create_user("solo", password="x")
        by_name = DataFile.objects.create(prepared_by="Ann Lee")
        by_username = CombineDataFile.objects.create(prepared_by="solo", stations_ids="1_")
        ambiguous = DataFile.objects.create(prepared_by="Sam Roe")
        unknown = DataFile.objects.create(prepared_by="Nobody")
        blank = DataFile.objects.create(prepared_by=None)

        migration.backfill_requested_by(apps, None)

        for record in (by_name, by_username, ambiguous, unknown, blank):
            record.refresh_from_db()
        self.assertEqual(by_name.requested_by_id, ann.pk)
        self.assertEqual(by_username.requested_by_id, solo.pk)
        self.assertIsNone(ambiguous.requested_by_id)
        self.assertIsNone(unknown.requested_by_id)
        self.assertIsNone(blank.requested_by_id)
