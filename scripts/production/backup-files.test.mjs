import { execFileSync } from "node:child_process";
import test from "node:test";

test("object snapshots honor cutoff and deletions; SQLite backups include WAL records", () => {
  execFileSync("python3", [
    "-c",
    `
import datetime
import importlib.util
import sqlite3
import tempfile
from pathlib import Path
spec = importlib.util.spec_from_file_location("files", "scripts/production/backup-files.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
cutoff = datetime.datetime.fromisoformat("2026-09-07T12:00:00+00:00")
listing = {"Versions": [
    {"Key": "image", "VersionId": "new", "LastModified": "2026-09-07T13:00:00Z"},
    {"Key": "image", "VersionId": "old", "LastModified": "2026-09-07T11:00:00Z", "Size": 7},
    {"Key": "deleted", "VersionId": "old", "LastModified": "2026-09-07T09:00:00Z"}],
    "DeleteMarkers": [{"Key": "deleted", "VersionId": "delete", "LastModified": "2026-09-07T10:00:00Z"}]}
assert module.versions_at(listing, cutoff) == {"deleted": {"version": "delete", "deleted": True, "size": None}, "image": {"version": "old", "deleted": False, "size": 7}}
assert module.versions_at({}, cutoff) == {}
with tempfile.TemporaryDirectory() as directory:
    source, target = Path(directory) / "live.sqlite", Path(directory) / "copy.sqlite"
    with sqlite3.connect(source) as connection:
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("CREATE TABLE observations(value integer)")
        connection.execute("INSERT INTO observations VALUES(42)")
        connection.commit()
        assert module.sqlite_copy(source, target) == ["observations"]
        with sqlite3.connect(target) as restored:
            assert restored.execute("SELECT value FROM observations").fetchone() == (42,)
`,
  ]);
});

test("restore refuses existing destinations before any external operation", () => {
  execFileSync("python3", [
    "-c",
    `
import importlib.util
import tempfile
from pathlib import Path
spec = importlib.util.spec_from_file_location("restore", "scripts/production/restore-files.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
with tempfile.TemporaryDirectory() as directory:
    sentinel = Path(directory) / "existing"
    sentinel.write_text("preserve")
    try:
        module.restore({"environment": "production", "artifacts": []}, directory)
    except FileExistsError:
        pass
    else:
        raise AssertionError("Existing destination accepted")
    assert sentinel.read_text() == "preserve"
`,
  ]);
});

test("object backup allows an empty object only when the listing says Size 0", () => {
  execFileSync("python3", [
    "-c",
    `
import json
import importlib.util
import os
import types
from pathlib import Path
spec = importlib.util.spec_from_file_location("files", "scripts/production/backup-files.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
os.environ.update({"DO_SPACES_ENDPOINT": "https://example.test", "DO_SPACES_BUCKET": "backup", "STORAGE_ACCESS_KEY_ID": "test-access-id-01", "STORAGE_SECRET_ACCESS_KEY": "test-secret-value-01"})
allowed = []
def encrypt(source, destination, path=None, allow_empty=False):
    allowed.append(allow_empty)
    if not allow_empty and not source.stat().st_size:
        raise ValueError("empty refused")
    destination.write_bytes(source.read_bytes())
    return destination
module.age_backup = types.SimpleNamespace(require_age=lambda: None, encrypt_file=encrypt)
def attempt(listed, downloaded):
    listing = {"Versions": [{"Key": "photo", "VersionId": "v1", "LastModified": "2020-01-01T00:00:00Z", "Size": listed}]}
    def fake_run(args, **kwargs):
        out = ""
        if "get-bucket-lifecycle-configuration" in args:
            out = json.dumps({"Rules": [{"Status": "Enabled", "Expiration": {"Days": 30}, "Filter": {"Prefix": ""}}]})
        elif "get-bucket-versioning" in args:
            out = json.dumps({"Status": "Enabled"})
        elif "list-object-versions" in args:
            out = json.dumps(listing)
        elif "get-object" in args:
            Path(args[-1]).write_bytes(b"x" * downloaded)
        elif "head-object" in args:
            out = json.dumps({"ContentLength": Path(fake_run.last).stat().st_size})
        elif args[:3] == ["aws", "s3", "cp"]:
            fake_run.last = args[3]
        return types.SimpleNamespace(stdout=out)
    module.run = fake_run
    module.backup({"environment": "staging", "kind": "objects", "source_bucket": "source", "source_endpoint": "https://source.test"})
attempt(0, 0)
assert allowed == [True]
for listed, downloaded in [(5, 0), (5, 3), (0, 2)]:
    try:
        attempt(listed, downloaded)
    except ValueError:
        pass
    else:
        raise AssertionError("size mismatch accepted")
`,
  ]);
});

test("cms-media volume archive validates its config and tars read-only through the pinned helper", () => {
  execFileSync("python3", [
    "-c",
    `
import importlib.util
import tempfile
from pathlib import Path
from unittest import mock
spec = importlib.util.spec_from_file_location("files", "scripts/production/backup-files.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
image = "registry.example/tar@sha256:" + "a" * 64
with tempfile.TemporaryDirectory() as directory:
    target = Path(directory) / "media.tar.gz"
    calls = []
    with mock.patch.object(module, "run", lambda args, **kwargs: calls.append(args)):
        module.archive_volume({"volume": "grenmet_cms-media", "archive_image": image}, target)
    assert calls[0] == ["docker", "volume", "inspect", "grenmet_cms-media"]
    tar = calls[1]
    assert "--network=none" in tar and "type=volume,source=grenmet_cms-media,target=/source,readonly" in tar and tar[-1] == "." and image in tar
    for bad in [{"volume": "x,source=/etc", "archive_image": image}, {"volume": "../x", "archive_image": image}, {"volume": "v", "archive_image": "alpine:latest"}]:
        with mock.patch.object(module, "run", lambda args, **kwargs: calls.append(args)):
            try:
                module.archive_volume(bad, target)
            except ValueError:
                continue
        raise AssertionError("accepted " + repr(bad))
    try:
        module.backup({"environment": "production", "kind": "cms-media-x"})
    except ValueError:
        pass
    else:
        raise AssertionError("unknown kind accepted")
`,
  ]);
});
