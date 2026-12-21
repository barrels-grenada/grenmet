import { execFileSync } from "node:child_process";
import test from "node:test";

test("freshness rejects missing stores, duplicate databases and stale recovery points", () => {
  execFileSync("python3", [
    "-c",
    `
import datetime
import importlib.util
spec = importlib.util.spec_from_file_location("age", "scripts/production/check-backup-age.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
now = datetime.datetime.now(datetime.timezone.utc)
good = {"environment": "staging", "completed_at": now.isoformat(), "databases": [{"database": name} for name in ["app_staging", "wxwatch_staging", "wxproducts_staging", "transport_staging", "janitorial_staging", "eregister_staging", "gms_cms_staging"]]}
module.check_marker(good, "staging", "core", now)
for bad in [good | {"databases": [row for row in good["databases"] if row["database"] != "eregister_staging"]}, good | {"databases": good["databases"][:-1] + [{"database": "other"}]}, good | {"databases": good["databases"][:-1]}, good | {"databases": [good["databases"][0]] * 6}, good | {"completed_at": (now - datetime.timedelta(hours=25)).isoformat()}, good | {"environment": "production"}]:
    try:
        module.check_marker(bad, "staging", "core", now)
    except ValueError:
        pass
    else:
        raise AssertionError("Invalid backup marker accepted")
objects = {"environment": "staging", "kind": "objects", "completed_at": now.isoformat(), "snapshot_at": now.isoformat(), "artifacts": [], "objects": {}}
module.check_marker(objects, "staging", "objects", now)
`,
  ]);
});

test("weather freshness needs batch-root archives and rejects plaintext at any depth", () => {
  execFileSync("python3", [
    "-c",
    `
import datetime
import importlib.util
spec = importlib.util.spec_from_file_location("age", "scripts/production/check-backup-age.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
now = datetime.datetime.now(datetime.timezone.utc)
root = "staging/weather/20261216T000000Z-abcd1234/"
names = [name + ".tar.gz.age" for name in sorted(module.FILE_ARCHIVES)] + ["surface.dump.age", "elasticsearch.tar.gz.age", "minio.tar.gz.age"]
def marker(keys):
    return {"environment": "staging", "completed_at": now.isoformat(), "stores": sorted(module.WEATHER_STORES), "artifacts": [{"key": key} for key in keys]}
good = [root + name for name in names]
module.check_marker(marker(good), "staging", "weather", now)
def rejected(keys):
    try:
        module.check_marker(marker(keys), "staging", "weather", now)
    except ValueError:
        return
    raise AssertionError("accepted " + repr(keys[-1]))
rejected([key for key in good if not key.endswith("/surface.dump.age")] + [root + "minio/bucket/surface.dump.age"])
rejected([key for key in good if not key.endswith("/grafana.tar.gz.age")] + [root + "archives/grafana.tar.gz.age"])
rejected(good + [root + "archives/grafana.tar.gz"])
rejected(good + [root + "archives/surface.dump"])
rejected(good + [root + "minio/bucket/data.tar.gz"])
`,
  ]);
});

test("cms-media freshness needs one encrypted media archive at the batch root", () => {
  execFileSync("python3", [
    "-c",
    `
import datetime
import importlib.util
spec = importlib.util.spec_from_file_location("age", "scripts/production/check-backup-age.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
now = datetime.datetime.now(datetime.timezone.utc)
root = "production/cms-media/20261220T000000Z-abcd1234/"
def marker(keys, **extra):
    return {"environment": "production", "kind": "cms-media", "snapshot_at": now.isoformat(), "completed_at": now.isoformat(), "artifacts": [{"key": key} for key in keys]} | extra
module.check_marker(marker([root + "media.tar.gz.age"]), "production", "cms-media", now)
def rejected(value):
    try:
        module.check_marker(value, "production", "cms-media", now)
    except ValueError:
        return
    raise AssertionError("accepted " + repr(value))
rejected(marker([]))
rejected(marker([root + "media.tar.gz"]))
rejected(marker([root + "sub/media.tar.gz.age"]))
rejected(marker([root + "other.tar.gz.age"]))
rejected(marker([root + "media.tar.gz.age", root + "extra.age"]))
rejected(marker([root + "media.tar.gz.age"], kind="objects"))
rejected(marker([root + "media.tar.gz.age"], snapshot_at=(now - datetime.timedelta(hours=25)).isoformat()))
`,
  ]);
});
