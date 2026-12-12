from datetime import datetime, timezone
import importlib.util
import json
from pathlib import Path
import subprocess
from types import SimpleNamespace
import tempfile
import unittest
from unittest.mock import patch

import betterstack
import maintenance

spec = importlib.util.spec_from_file_location(
    "backup_core", maintenance.ROOT / "scripts/production/backup-core.py"
)
backup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backup)


class MaintenanceTests(unittest.TestCase):
    def manifest(self):
        return {
            "environment": "staging",
            "completed_at": datetime.now(timezone.utc).isoformat(),
            "absent_before_provisioning": [],
            "databases": [
                {
                    "database": name,
                    "key": f"staging/core/20261002T020000Z-1234abcd/{name}.dump",
                    "bytes": 123,
                }
                for name in maintenance.inventory("staging")
            ],
        }

    def test_restore_requires_complete_environment_inventory(self):
        manifest = self.manifest()
        self.assertEqual(
            len(
                maintenance.validate_manifest(
                    manifest, "staging", datetime.now(timezone.utc)
                )
            ),
            7,
        )
        self.assertIn(
            "eregister_staging", [row["database"] for row in manifest["databases"]]
        )
        for field, value in [
            (
                "databases",
                [
                    row
                    for row in manifest["databases"]
                    if row["database"] != "transport_staging"
                ],
            ),
            (
                "databases",
                [
                    row
                    for row in manifest["databases"]
                    if row["database"] != "eregister_staging"
                ],
            ),
            ("environment", "production"),
            ("completed_at", "2020-01-01T00:00:00+00:00"),
            ("absent_before_provisioning", ["cms"]),
            ("databases", manifest["databases"][:-1]),
        ]:
            with self.assertRaises(ValueError):
                maintenance.validate_manifest(
                    dict(manifest, **{field: value}),
                    "staging",
                    datetime.now(timezone.utc),
                )
        manifest["databases"][0]["key"] = "production/core/secret.dump"
        with self.assertRaises(ValueError):
            maintenance.validate_manifest(
                manifest, "staging", datetime.now(timezone.utc)
            )

    def test_restore_is_isolated_and_cleans_up_on_failure(self):
        manifest = self.manifest()
        for row in manifest["databases"]:
            row["bytes"] = 4
        calls = []

        def command(args, **kwargs):
            calls.append(args)
            if args[:3] == ["aws", "s3", "cp"]:
                Path(args[4]).write_text(
                    json.dumps(manifest) if args[3].endswith(".json") else "dump"
                )
            if args[:2] == ["docker", "ps"]:
                return SimpleNamespace(stdout="source")
            if args[:3] == ["docker", "image", "inspect"]:
                return SimpleNamespace(stdout='{"/var/lib/postgresql/data":{}}')
            if args[:2] == ["docker", "inspect"]:
                return SimpleNamespace(
                    stdout="healthy" if "Health" in args[3] else "sha256:" + "a" * 64
                )
            if "pg_restore" in args:
                import subprocess

                raise subprocess.CalledProcessError(1, args)
            return SimpleNamespace(stdout="")

        original = Path.read_text

        def read(path, *args, **kwargs):
            return (
                "MemAvailable: 4194304 kB"
                if str(path) == "/proc/meminfo"
                else original(path, *args, **kwargs)
            )

        with (
            patch.dict(
                "os.environ",
                {
                    "DO_SPACES_BUCKET": "bucket",
                    "DO_SPACES_ENDPOINT": "https://storage.example",
                },
            ),
            patch.object(maintenance, "run", side_effect=command),
            patch.object(Path, "read_text", read),
            patch.object(
                maintenance.shutil,
                "disk_usage",
                return_value=SimpleNamespace(free=100 * 1024**3),
            ),
        ):
            import subprocess

            with self.assertRaises(subprocess.CalledProcessError):
                maintenance.restore("staging", "grenmet-staging")
        start = next(args for args in calls if args[:2] == ["docker", "run"])
        self.assertEqual(
            start[start.index("--tmpfs") + 1].split(":")[0], "/var/lib/postgresql/data"
        )
        self.assertIn("PGDATA=/var/lib/postgresql/data/pgdata", start)
        self.assertEqual(start[start.index("--network") + 1], "none")
        self.assertEqual(start[start.index("--memory") + 1], "768m")
        self.assertEqual(start[start.index("--memory-swap") + 1], "768m")
        self.assertEqual(start[start.index("--oom-score-adj") + 1], "1000")
        image_at = start.index("sha256:" + "a" * 64)
        self.assertEqual(
            start[image_at + 1 :],
            [
                "postgres",
                "-c",
                "shared_buffers=64MB",
                "-c",
                "maintenance_work_mem=32MB",
                "-c",
                "max_connections=5",
                "-c",
                "work_mem=4MB",
                "-c",
                "wal_buffers=1MB",
            ],
        )
        self.assertTrue(calls[-1][3].startswith("grenmet-restore-staging-"))
        self.assertEqual(calls[-1][:3], ["docker", "rm", "-fv"])

    def test_restore_storage_follows_the_image_postgresql_major(self):
        def mounts(declared):
            with patch.object(
                maintenance, "run", return_value=SimpleNamespace(stdout=declared)
            ):
                return maintenance.data_mounts("sha256:" + "b" * 64)

        # 17: the existing layout, data in a subdirectory of the tmpfs.
        self.assertEqual(
            mounts('{"/var/lib/postgresql/data":{}}'),
            [
                "--tmpfs",
                "/var/lib/postgresql/data:rw,size=1073741824",
                "--env",
                "PGDATA=/var/lib/postgresql/data/pgdata",
            ],
        )
        # 18 refuses a mount at .../data; its default PGDATA lies inside this tmpfs.
        eighteen = mounts('{"/var/lib/postgresql":{}}')
        self.assertEqual(
            eighteen, ["--tmpfs", "/var/lib/postgresql:rw,size=1073741824"]
        )
        self.assertFalse(any(flag.startswith("PGDATA=") for flag in eighteen))
        with self.assertRaises(ValueError):
            mounts("null")

    def test_every_object_including_markers_is_verified(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "success.json"
            path.write_text("{}")
            with patch.object(
                backup,
                "run",
                side_effect=[
                    SimpleNamespace(),
                    SimpleNamespace(stdout='{"ContentLength":1}'),
                ],
            ) as command:
                with self.assertRaises(ValueError):
                    backup.upload_verified(
                        path,
                        "bucket",
                        "staging/core/latest-success.json",
                        "https://storage.example",
                    )
                self.assertIn("head-object", command.call_args.args[0])

    def test_failed_marker_never_sends_heartbeat(self):
        self.assert_backup_failure_stops_heartbeat("latest-success.json")

    def test_failed_eregister_upload_never_sends_heartbeat(self):
        self.assert_backup_failure_stops_heartbeat("eregister_staging.dump.age")

    def assert_backup_failure_stops_heartbeat(self, failed_object):
        names = maintenance.inventory("staging")

        def command(args, **kwargs):
            if "get-bucket-lifecycle-configuration" in args:
                return SimpleNamespace(
                    stdout=json.dumps(
                        {
                            "Rules": [
                                {
                                    "Status": "Enabled",
                                    "Expiration": {"Days": 30},
                                    "Filter": {"Prefix": "staging/core/"},
                                }
                            ]
                        }
                    )
                )
            if args[:2] == ["docker", "ps"]:
                return SimpleNamespace(stdout="container")
            if "list-objects-v2" in args:
                return SimpleNamespace(stdout="{}")
            if "stdout" in kwargs and hasattr(kwargs["stdout"], "write"):
                kwargs["stdout"].write(b"dump")
                return SimpleNamespace()
            return SimpleNamespace(stdout="\n".join(names))

        with (
            tempfile.TemporaryDirectory() as directory,
            patch.dict(
                "os.environ",
                {
                    "DO_SPACES_BUCKET": "bucket",
                    "DO_SPACES_ENDPOINT": "https://storage.example",
                    "AWS_ACCESS_KEY_ID": "test",
                    "AWS_SECRET_ACCESS_KEY": "test",
                    "AWS_DEFAULT_REGION": "test",
                    "BACKUP_DIR": directory,
                },
            ),
            patch.object(backup, "run", side_effect=command),
            patch.object(backup.subprocess, "run") as heartbeat,
            patch.object(backup.age_backup, "require_age"),
            patch.object(
                backup.age_backup,
                "encrypt_file",
                side_effect=lambda source, destination: destination.write_bytes(
                    b"age-encryption.org/v1\n"
                ),
            ),
        ):

            def upload(path, bucket, key, endpoint):
                if key.endswith(failed_object):
                    raise ValueError("Marker verification failed")

            with (
                patch.object(backup, "upload_verified", side_effect=upload),
                self.assertRaises(ValueError),
            ):
                backup.backup(
                    "staging",
                    "grenmet-staging",
                    maintenance.ROOT / "infra/docker/staging.env",
                )
            heartbeat.assert_not_called()


class ProviderTests(unittest.TestCase):
    def config(self):
        return {
            "teamId": 1,
            "limitsVerified": True,
            "limits": {"monitors": 1, "heartbeats": 1},
            "resources": [
                {
                    "environment": "staging",
                    "kind": "heartbeats",
                    "id": "1",
                    "settings": {
                        "name": "Staging · test",
                        "period": 300,
                        "paused": False,
                    },
                }
            ],
        }

    def test_no_changes_and_unrelated_resources_preserved(self):
        live = {
            "heartbeats": [
                {
                    "id": "1",
                    "attributes": {
                        "name": "Staging · test",
                        "period": 300,
                        "paused_at": None,
                    },
                },
                {"id": "99", "attributes": {"name": "Unrelated"}},
            ],
            "monitors": [],
        }
        self.assertEqual(betterstack.plan(self.config(), "staging", live), [])
        self.assertEqual(betterstack.plan(self.config(), "production", live), [])
        live["heartbeats"][0]["attributes"]["period"] = 60
        self.assertEqual(
            betterstack.plan(self.config(), "staging", live)[0]["settings"],
            {"period": 300},
        )

    def test_unknown_id_and_quota_fail_closed(self):
        config = self.config()
        with self.assertRaises(ValueError):
            betterstack.plan(config, "staging", {"heartbeats": [], "monitors": []})
        config["resources"][0].pop("id")
        config["resources"][0]["settings"]["paused"] = True
        config["limitsVerified"] = False
        with self.assertRaises(ValueError):
            betterstack.plan(config, "staging", {"heartbeats": [], "monitors": []})
        config["limitsVerified"] = True
        with self.assertRaises(ValueError):
            betterstack.plan(
                config,
                "staging",
                {
                    "heartbeats": [{"id": "2", "attributes": {"name": "Unrelated"}}],
                    "monitors": [],
                },
            )

    def test_deferred_resources_are_declared_but_never_created(self):
        config = self.config()
        config["resources"].append(
            {
                "environment": "staging",
                "kind": "monitors",
                "deferred": True,
                "settings": {"pronounceable_name": "Staging · later", "paused": True},
            }
        )
        live = {
            "heartbeats": [
                {
                    "id": "1",
                    "attributes": {
                        "name": "Staging · test",
                        "period": 300,
                        "paused_at": None,
                    },
                }
            ],
            "monitors": [],
        }
        self.assertEqual(betterstack.plan(config, "staging", live), [])
        self.assertEqual(
            betterstack.deferred_names(config, "staging"), ["Staging · later"]
        )
        config["resources"][1]["settings"]["paused"] = False
        with self.assertRaises(ValueError):
            betterstack.plan(config, "staging", live)

    def test_declared_production_resources_are_adopted_within_free_limits(self):
        config = json.loads(
            (Path(betterstack.__file__).with_name("betterstack.json")).read_text()
        )
        production = [
            r for r in config["resources"] if r["environment"] == "production"
        ]
        self.assertTrue(production)
        for resource in production:
            if resource.get("deferred"):
                # Waiting for quota: never created, so no ID, and declared paused.
                self.assertNotIn("id", resource)
                self.assertIs(resource["settings"]["paused"], True)
            elif "id" in resource:
                # Created and adopted by provider ID.
                self.assertRegex(str(resource["id"]), r"^[0-9]+$")
            else:
                # Declared for creation: the provider requires it to start paused.
                self.assertIs(resource["settings"]["paused"], True)
            # Heartbeat URLs are credentials; they never live in the repository.
            if resource["kind"] == "heartbeats":
                self.assertNotIn("url", resource["settings"])
            else:
                self.assertTrue(resource["settings"]["url"].startswith("https://"))
                self.assertIs(resource["settings"]["verify_ssl"], True)
                self.assertGreater(resource["settings"]["ssl_expiration"], 0)
        active = [r for r in production if not r.get("deferred")]
        for kind in ("monitors", "heartbeats"):
            self.assertLessEqual(
                len([r for r in active if r["kind"] == kind]), config["limits"][kind]
            )
        adopted = [r for r in active if "id" in r]
        pending = [r for r in active if "id" not in r]
        # Every production resource is adopted (live account, 1 Dec 2026), so a
        # monitor that lost its ID fails here instead of being created again.
        self.assertEqual(pending, [])
        for resource in production:
            # Secret request headers (the freshness probe bearer) are set by hand
            # in Better Stack; declaring them would put a credential in the repo
            # and let the plan overwrite the live value.
            self.assertNotIn("request_headers", resource["settings"])
            # Email only (owner decision, 1 Dec 2026): push needs a paid plan.
            self.assertIs(resource["settings"]["email"], True)
            self.assertIs(resource["settings"]["push"], False)
        ids = [r["id"] for r in adopted]
        self.assertEqual(len(ids), len(set(ids)))

        def live_copy(resource):
            settings = resource["settings"]
            attributes = {k: v for k, v in settings.items() if k != "paused"}
            attributes["paused_at"] = (
                "2026-11-14T00:00:00Z" if settings["paused"] else None
            )
            return {"id": str(resource["id"]), "attributes": attributes}

        live = {
            kind: [live_copy(r) for r in adopted if r["kind"] == kind]
            for kind in ("monitors", "heartbeats")
        }
        # An inventory that matches the declaration only creates the pending
        # resources, paused, within the free limits.
        changes = betterstack.plan(config, "production", live)
        self.assertEqual(
            [(c["method"], c["path"]) for c in changes],
            [("POST", r["kind"]) for r in pending],
        )
        self.assertTrue(all(c["settings"]["paused"] is True for c in changes))
        # Paused monitors still count against the plan, so the retired ones must
        # be deleted at the provider before the pending ones can be created.
        if pending:
            spare = config["limits"]["monitors"] - len(live["monitors"])
            crowded = {
                "monitors": live["monitors"]
                + [
                    {
                        "id": str(9_000_000 + i),
                        "attributes": {"pronounceable_name": f"Old {i}"},
                    }
                    for i in range(spare)
                ],
                "heartbeats": live["heartbeats"],
            }
            with self.assertRaisesRegex(ValueError, "Free quota"):
                betterstack.plan(config, "production", crowded)
        # A declared ID the provider does not have is refused, never recreated.
        with self.assertRaises(ValueError):
            betterstack.plan(config, "production", {"monitors": [], "heartbeats": []})


class FailureCategoryTests(unittest.TestCase):
    """Every failure prints a fixed category, never exception text."""

    def manifest(self):
        return MaintenanceTests.manifest(self)

    def validate(self, manifest):
        with self.assertRaises(maintenance.MaintenanceFailure) as caught:
            maintenance.validate_manifest(
                manifest, "staging", datetime.now(timezone.utc)
            )
        return caught.exception.category

    def test_manifest_categories(self):
        manifest = self.manifest()
        self.assertEqual(
            self.validate(dict(manifest, environment="production")),
            "manifest: environment",
        )
        self.assertEqual(
            self.validate(dict(manifest, completed_at="2020-01-01T00:00:00+00:00")),
            "manifest: stale",
        )
        self.assertEqual(
            self.validate(dict(manifest, databases=manifest["databases"][:-1])),
            "manifest: inventory",
        )
        self.assertEqual(
            self.validate(dict(manifest, completed_at="not a date")),
            "manifest: invalid",
        )
        broken = self.manifest()
        broken["databases"][0]["key"] = "production/core/secret.dump"
        self.assertEqual(self.validate(broken), "manifest: object")
        mixed = self.manifest()
        mixed["databases"][0]["key"] = mixed["databases"][0]["key"].replace(
            "1234abcd", "abcd1234"
        )
        self.assertEqual(self.validate(mixed), "manifest: batch")

    def test_encrypted_and_legacy_keys_are_both_valid(self):
        encrypted = self.manifest()
        for row in encrypted["databases"]:
            row["key"] += ".age"
        self.assertEqual(
            len(
                maintenance.validate_manifest(
                    encrypted, "staging", datetime.now(timezone.utc)
                )
            ),
            7,
        )
        encrypted["databases"][0]["key"] += ".x"
        self.assertEqual(self.validate(encrypted), "manifest: object")

    def test_encrypted_object_that_is_not_age_fails_the_restore(self):
        manifest = self.manifest()
        for row in manifest["databases"]:
            row["key"] += ".age"
        self.assertEqual(self.restore(manifest), "download: not an age file")

    def test_all_encrypted_is_reported_as_not_restored_and_starts_no_container(self):
        manifest = self.manifest()
        body = "age-encryption.org/v1\n-> X25519 stub\nx"
        for row in manifest["databases"]:
            row["key"] += ".age"
        result = self.restore(manifest, body=body, returns=True)
        self.assertEqual(result["status"], "encrypted-not-restored")
        self.assertEqual(result["databasesRestored"], 0)
        self.assertEqual(result["databasesHeaderChecked"], 7)
        self.assertNotIn("databasesVerified", result)
        self.assertFalse(
            any(call[:2] == ["docker", "run"] for call in self.calls),
            "no restore container may start with nothing to restore",
        )

    def test_restore_result_statuses(self):
        self.assertEqual(maintenance.restore_result(7, 0)["status"], "verified")
        self.assertEqual(
            maintenance.restore_result(3, 4)["status"], "partially-restored"
        )
        self.assertEqual(
            maintenance.restore_result(0, 7)["status"], "encrypted-not-restored"
        )

    def restore(
        self,
        manifest=None,
        memory_kb=4194304,
        free=100 * 1024**3,
        fail=None,
        body="dump",
        returns=False,
    ):
        manifest = manifest or self.manifest()
        self.calls = []
        for row in manifest["databases"]:
            row["bytes"] = len(body)

        def command(args, **kwargs):
            self.calls.append(list(args))
            if args[:3] == ["aws", "s3", "cp"]:
                if fail == "download":
                    raise subprocess.CalledProcessError(1, args, stderr="secret-key")
                Path(args[4]).write_text(
                    json.dumps(manifest) if args[3].endswith(".json") else body
                )
            if args[:2] == ["docker", "ps"]:
                return SimpleNamespace(
                    stdout="a b" if fail == "containers" else "source"
                )
            if args[:3] == ["docker", "image", "inspect"]:
                return SimpleNamespace(stdout='{"/var/lib/postgresql/data":{}}')
            if args[:2] == ["docker", "inspect"]:
                if "Health" in args[3]:
                    return SimpleNamespace(stdout="starting")
                return SimpleNamespace(
                    stdout="latest" if fail == "image" else "sha256:" + "a" * 64
                )
            return SimpleNamespace(stdout="")

        original = Path.read_text

        def read(path, *args, **kwargs):
            if str(path) == "/proc/meminfo":
                return f"MemAvailable: {memory_kb} kB"
            return original(path, *args, **kwargs)

        with (
            patch.dict(
                "os.environ",
                {
                    "DO_SPACES_BUCKET": "bucket",
                    "DO_SPACES_ENDPOINT": "https://storage.example",
                },
            ),
            patch.object(maintenance, "run", side_effect=command),
            patch.object(Path, "read_text", read),
            patch.object(
                maintenance.shutil,
                "disk_usage",
                return_value=SimpleNamespace(free=free),
            ),
            patch("time.sleep"),
        ):
            if returns:
                return maintenance.restore("staging", "grenmet-staging")
            with self.assertRaises(Exception) as caught:
                maintenance.restore("staging", "grenmet-staging")
        return maintenance.failure_category(caught.exception)

    def test_capacity_memory(self):
        import contextlib
        import io

        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            category = self.restore(memory_kb=900 * 1024)
        self.assertEqual(category, "capacity: memory")
        self.assertIn("need 1024 MiB available, have 900 MiB", err.getvalue())

    def test_capacity_memory_passes_at_1_1_gib(self):
        # 1.1 GiB available clears the memory rule, so the run goes on to start
        # the container and fails later (health never turns "healthy").
        self.assertEqual(self.restore(memory_kb=1126 * 1024), "docker: not ready")

    def test_capacity_disk(self):
        self.assertEqual(self.restore(free=1024), "capacity: disk")

    def test_download(self):
        self.assertEqual(self.restore(fail="download"), "download")

    def test_docker_source_container(self):
        self.assertEqual(self.restore(fail="containers"), "docker: source container")

    def test_docker_image(self):
        self.assertEqual(self.restore(fail="image"), "docker: image")

    def test_docker_not_ready(self):
        self.assertEqual(self.restore(), "docker: not ready")

    def test_unclassified_errors_get_generic_categories(self):
        self.assertEqual(
            maintenance.failure_category(
                subprocess.CalledProcessError(1, ["docker", "secret"])
            ),
            "docker",
        )
        self.assertEqual(
            maintenance.failure_category(OSError("/secret/path")), "filesystem"
        )
        self.assertEqual(
            maintenance.failure_category(KeyError("TOKEN")), "configuration"
        )

    def test_report_and_exit_message_carry_only_the_category(self):
        with tempfile.TemporaryDirectory() as directory:
            report = Path(directory) / "report.json"
            with (
                patch(
                    "sys.argv",
                    [
                        "m",
                        "restore",
                        "--environment",
                        "staging",
                        "--report",
                        str(report),
                    ],
                ),
                patch.object(
                    maintenance,
                    "restore",
                    side_effect=ValueError("s3://bucket/secret-key"),
                ),
                self.assertRaises(ValueError),
            ):
                maintenance.main()
            data = json.loads(report.read_text())
        self.assertEqual(data["status"], "failed")
        self.assertEqual(data["failureCategory"], "configuration")
        self.assertNotIn("secret", json.dumps(data))

    def run_entry(self, operation, side_effect):
        with tempfile.TemporaryDirectory() as directory:
            report = Path(directory) / "report.json"
            with (
                patch(
                    "sys.argv",
                    [
                        "m",
                        operation,
                        "--environment",
                        "staging",
                        "--report",
                        str(report),
                    ],
                ),
                patch.dict("os.environ", {"BACKUP_HEARTBEAT_URL": "https://x.example"}),
                patch.object(maintenance, "run", side_effect=side_effect),
                self.assertRaises(SystemExit) as caught,
            ):
                maintenance.entry()
            return str(caught.exception), json.loads(report.read_text())

    def test_entry_prints_the_category_and_nothing_else(self):
        with patch.object(
            maintenance,
            "restore",
            side_effect=maintenance.MaintenanceFailure("capacity: disk"),
        ):
            message, data = self.run_entry("restore", None)
        self.assertTrue(message.startswith("Maintenance failed: capacity: disk."))
        self.assertEqual(data["failureCategory"], "capacity: disk")

    def test_backup_script_failure_is_backup(self):
        error = subprocess.CalledProcessError(1, ["python3", "secret-path"])
        message, data = self.run_entry("backup", error)
        self.assertTrue(message.startswith("Maintenance failed: backup."))
        self.assertEqual(data["failureCategory"], "backup")
        self.assertNotIn("secret", message)

    def test_heartbeat_script_failure_is_backup_heartbeat(self):
        def command(args, **kwargs):
            if "heartbeat.py" in args[1]:
                raise subprocess.CalledProcessError(1, args)

        message, data = self.run_entry("backup", command)
        self.assertTrue(message.startswith("Maintenance failed: backup: heartbeat."))
        self.assertEqual(data["failureCategory"], "backup: heartbeat")


if __name__ == "__main__":
    unittest.main()
