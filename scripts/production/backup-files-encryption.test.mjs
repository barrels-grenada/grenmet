import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AGE_STUB } from "./age-stub.mjs";

// #3486: file and weather archives are age-encrypted before upload, like the database dumps.
const ROOT = new URL("../../", import.meta.url).pathname;
const hasAge =
  spawnSync("age", ["--version"]).status === 0 &&
  spawnSync("age-keygen", ["--version"]).status === 0;
const AGE_HEADER = "age-encryption.org/v1\n";
const SECRET = "wipay-test-credential-01";
const INSTALL_HINT = /apt-get install -y age/u;
const PLAINTEXT_UNLINK =
  /\(root \/ f"\{name\}\.tar\.gz"\)\.unlink\(missing_ok=True\)/u;
const PUBLIC_KEY = /Public key: (age1\S+)/u;

const FAKE_AWS = `#!/bin/bash
if [[ "$1" == s3api && "$2" == get-bucket-lifecycle-configuration ]]; then
  echo '{"Rules":[{"Status":"Enabled","Expiration":{"Days":30},"Filter":{"Prefix":""}}]}'
elif [[ "$1" == s3 && "$2" == cp ]]; then
  mkdir -p "$BUCKET/$(dirname "\${4#s3://*/}")"; cp "$3" "$BUCKET/\${4#s3://*/}"
elif [[ "$1" == s3api && "$2" == head-object ]]; then
  key=$(printf '%s\\n' "$@" | grep -A1 -x -- --key | tail -1)
  echo "{\\"ContentLength\\": $(stat -c %s "$BUCKET/$key")}"
fi
`;

const ENCRYPT_TREE = /age_backup\.encrypt_tree\(root \/ tree/u;
const NO_MINIO_COPY = /no minio\/ copy found/u;
const ES_COPY_MISSING = /Elasticsearch snapshot copy is missing/u;

const PYTHON = `
import importlib.util, json, os, sys
from pathlib import Path
spec = importlib.util.spec_from_file_location("files", "scripts/production/backup-files.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
module.age_backup.RECIPIENTS = Path(os.environ["RECIPIENTS"])
try:
    module.backup(json.loads(os.environ["CONFIG"]))
except module.age_backup.AgeError as error:
    print(error, file=sys.stderr)
    sys.exit(1)
`;

const lastTryBefore = (lines, before, blockIndent) => {
  for (let index = before - 1; index >= 0; index -= 1) {
    const line = lines[index];
    if (
      line.trim() === "try:" &&
      line.length - line.trimStart().length === blockIndent
    ) {
      return index;
    }
  }
  return -1;
};

const walk = (dir, prefix = "") =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? walk(join(dir, entry.name), `${prefix}${entry.name}/`)
      : [`${prefix}${entry.name}`]
  );

function sutronRun({ ageOnPath, real }) {
  const work = mkdtempSync(join(tmpdir(), "files-backup-"));
  try {
    const bin = join(work, "bin");
    const bucket = join(work, "bucket");
    mkdirSync(bin);
    mkdirSync(bucket);
    writeFileSync(join(bin, "aws"), FAKE_AWS, { mode: 0o755 });
    for (const tool of [
      "bash",
      "env",
      "cat",
      "mkdir",
      "cp",
      "stat",
      "grep",
      "tail",
      "dirname",
      "printf",
      "head",
      "chmod",
      "mv",
      "rm",
      "python3",
    ]) {
      for (const dir of ["/usr/bin", "/bin"]) {
        if (existsSync(join(dir, tool)) && !existsSync(join(bin, tool))) {
          symlinkSync(join(dir, tool), join(bin, tool));
        }
      }
    }
    const identity = join(work, "identity.txt");
    let recipient = "age1stubrecipient";
    if (ageOnPath && real) {
      for (const tool of ["age", "age-keygen"]) {
        symlinkSync(
          spawnSync("which", [tool]).stdout.toString().trim(),
          join(bin, tool)
        );
      }
      const keygen = spawnSync("age-keygen", ["-o", identity], {
        encoding: "utf8",
      });
      recipient = PUBLIC_KEY.exec(keygen.stderr)[1];
    } else if (ageOnPath) {
      writeFileSync(join(bin, "age"), AGE_STUB, { mode: 0o700 });
      writeFileSync(identity, "stub-identity\n");
    }
    const recipients = join(work, "recipients.txt");
    writeFileSync(recipients, `${recipient}\n`);
    const handoff = join(work, "handoff");
    mkdirSync(handoff);
    writeFileSync(join(handoff, "obs.csv"), `${SECRET},1\n`);
    const sqlite = join(work, "live.sqlite");
    spawnSync("python3", [
      "-c",
      `import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute("create table t(v text)"); c.execute("insert into t values('${SECRET}')"); c.commit()`,
      sqlite,
    ]);
    const config = {
      environment: "staging",
      kind: "sutron",
      sqlite,
      handoff_directory: handoff,
    };
    const run = spawnSync(join(bin, "python3"), ["-I", "-c", PYTHON], {
      cwd: ROOT,
      encoding: "utf8",
      env: {
        PATH: bin,
        BUCKET: bucket,
        RECIPIENTS: recipients,
        CONFIG: JSON.stringify(config),
        DO_SPACES_BUCKET: "b",
        DO_SPACES_ENDPOINT: "https://example.test",
      },
    });
    const keys = walk(bucket);
    const bodies = Object.fromEntries(
      keys.map((key) => [key, readFileSync(join(bucket, key))])
    );
    let decrypted = null;
    if (ageOnPath && real) {
      const archive = keys.find((key) => key.endsWith("archive.sqlite.age"));
      if (archive) {
        const out = join(work, "restored.sqlite");
        const dec = spawnSync(
          join(bin, "age"),
          ["-d", "-i", identity, "-o", out, join(bucket, archive)],
          { encoding: "utf8" }
        );
        decrypted = { status: dec.status, body: readFileSync(out) };
      }
    }
    return { run, keys, bodies, decrypted };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

test("sutron backup uploads only age objects, never plaintext", () => {
  const { run, keys, bodies } = sutronRun({ ageOnPath: true, real: hasAge });
  assert.equal(run.status, 0, run.stderr);
  const archives = keys.filter((key) => !key.endsWith(".json"));
  assert.deepEqual(archives.map((key) => key.split("/").pop()).sort(), [
    "archive.sqlite.age",
    "handoff.tar.gz.age",
  ]);
  for (const key of archives) {
    assert.equal(
      bodies[key].subarray(0, AGE_HEADER.length).toString(),
      AGE_HEADER,
      key
    );
  }
  // The stand-in age used without the real binary is not a cipher.
  if (hasAge) {
    assert.ok(!archives.some((key) => bodies[key].includes(SECRET)));
  }
  const marker = JSON.parse(
    bodies[keys.find((key) => key.endsWith("latest-success.json"))]
  );
  assert.ok(
    marker.artifacts.every(
      (item) => item.key.endsWith(".age") && item.encrypted
    )
  );
});

test("sutron backup stops without uploading when age is missing", () => {
  const { run, keys } = sutronRun({ ageOnPath: false, real: false });
  assert.equal(run.status, 1);
  assert.match(run.stderr, INSTALL_HINT);
  assert.deepEqual(keys, []);
});

test("restore round trip: a throwaway key decrypts the uploaded archive", {
  skip: hasAge ? false : "age and age-keygen are not installed",
}, () => {
  const { run, decrypted } = sutronRun({ ageOnPath: true, real: true });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(decrypted.status, 0);
  assert.ok(decrypted.body.includes(SECRET));
});

test("an empty source object (a Spaces folder marker) encrypts only when allowed", () => {
  const work = mkdtempSync(join(tmpdir(), "age-empty-"));
  try {
    const bin = join(work, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "age"), AGE_STUB, { mode: 0o700 });
    for (const tool of ["bash", "head", "tail", "grep", "cat"]) {
      symlinkSync(`/usr/bin/${tool}`, join(bin, tool));
    }
    const recipients = join(work, "recipients.txt");
    writeFileSync(recipients, "age1stubrecipient\n");
    writeFileSync(join(work, "empty"), "");
    const result = spawnSync(
      "python3",
      [
        "-I",
        "-c",
        `
import importlib.util, os
from pathlib import Path
spec = importlib.util.spec_from_file_location("a", "scripts/production/age_backup.py")
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
r, e = Path(os.environ["RECIPIENTS"]), Path(os.environ["EMPTY"])
try:
    m.encrypt_file(e, e.with_name("x.age"), r)
except m.AgeError:
    pass
else:
    raise AssertionError("empty dump accepted")
out = m.encrypt_file(e, e.with_name("y.age"), r, allow_empty=True)
assert m.is_age_file(out)
`,
      ],
      {
        cwd: ROOT,
        encoding: "utf8",
        env: {
          PATH: `${bin}:/usr/bin`,
          RECIPIENTS: recipients,
          EMPTY: join(work, "empty"),
        },
      }
    );
    assert.equal(result.status, 0, result.stderr);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("weather backup restarts stopped services from a finally block opened after the stop", () => {
  const source = readFileSync(
    join(ROOT, "scripts/production/weather-backup.py"),
    "utf8"
  );
  const lines = source.split("\n");
  const indent = (line) => line.length - line.trimStart().length;
  const stop = lines.findIndex((line) => line.includes('"docker", "stop"'));
  const start = lines.findIndex((line) => line.includes('["docker", "start"]'));
  assert.ok(stop > 0 && start > stop);
  // Walk up the enclosing blocks of the restart; some "finally:" among them must
  // pair with a "try:" that opened before the stop and still encloses it.
  let threshold = indent(lines[start]);
  let guarded = false;
  for (let cursor = start - 1; cursor >= 0 && !guarded; cursor -= 1) {
    const line = lines[cursor];
    if (!line.trim() || indent(line) >= threshold) {
      continue;
    }
    threshold = indent(line);
    if (line.trim() === "finally:") {
      const blockIndent = threshold;
      const tryLine = lastTryBefore(lines, cursor, blockIndent);
      guarded = tryLine > 0 && tryLine < stop && stop < cursor;
    }
  }
  assert.ok(
    guarded,
    "docker start must run in a finally that covers docker stop"
  );
});

test("weather backup encrypts every tar archive and deletes the plaintext", () => {
  const source = readFileSync(
    join(ROOT, "scripts/production/weather-backup.py"),
    "utf8"
  );
  const tarWrite = source.indexOf('(root / f"{name}.tar.gz").open("wb")');
  const encrypt = source.indexOf(
    'encrypt_file(root / f"{name}.tar.gz", root / f"{name}.tar.gz.age")'
  );
  const sync = source.indexOf('"s3", "sync", str(root)');
  assert.ok(tarWrite > 0 && encrypt > tarWrite && sync > encrypt);
  assert.match(source, PLAINTEXT_UNLINK);
});

test("freshness check rejects a plaintext archive and a missing encrypted one", () => {
  const result = spawnSync(
    "python3",
    [
      "-I",
      "-c",
      `
import datetime, importlib.util
spec = importlib.util.spec_from_file_location("age", "scripts/production/check-backup-age.py")
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
now = datetime.datetime.now(datetime.timezone.utc)
def weather(names):
    return {"environment": "production", "completed_at": now.isoformat(), "stores": sorted(m.WEATHER_STORES), "artifacts": [{"key": "production/weather/b/" + n} for n in names]}
good = [n + ".tar.gz.age" for n in sorted(m.FILE_ARCHIVES)] + ["surface.dump.age", "elasticsearch.tar.gz.age", "minio.tar.gz.age", "minio-buckets.json"]
m.check_marker(weather(good), "production", "weather", now)
for bad in [good + ["minio/bucket/export.tar.gz"], good + ["elasticsearch/index-0"], [n for n in good if n != "minio.tar.gz.age"], good[:-3] + good[-2:], [n for n in good if n != "surface.dump.age"], [n.removesuffix(".age") if n.startswith("grafana") else n for n in good]]:
    try:
        m.check_marker(weather(bad), "production", "weather", now)
    except ValueError:
        pass
    else:
        raise AssertionError("accepted")
sutron = {"environment": "production", "kind": "sutron", "completed_at": now.isoformat(), "tables": ["t"], "artifacts": [{"key": "production/sutron/b/archive.sqlite.age"}, {"key": "production/sutron/b/handoff.tar.gz.age"}]}
m.check_marker(sutron, "production", "sutron", now)
sutron["artifacts"][0]["key"] = "production/sutron/b/archive.sqlite"
try:
    m.check_marker(sutron, "production", "sutron", now)
except ValueError:
    pass
else:
    raise AssertionError("plaintext sutron accepted")
`,
    ],
    { cwd: ROOT, encoding: "utf8" }
  );
  assert.equal(result.status, 0, result.stderr);
});

test("weather elasticsearch and minio trees round trip through tar, age and untar", {
  skip: hasAge ? false : "age and age-keygen are not installed",
}, () => {
  const work = mkdtempSync(join(tmpdir(), "weather-tree-"));
  try {
    const tree = join(work, "minio", "bucket");
    mkdirSync(tree, { recursive: true });
    writeFileSync(join(tree, "obs.json"), SECRET);
    const identity = join(work, "identity.txt");
    const keygen = spawnSync("age-keygen", ["-o", identity], {
      encoding: "utf8",
    });
    const recipients = join(work, "recipients.txt");
    writeFileSync(recipients, `${PUBLIC_KEY.exec(keygen.stderr)[1]}\n`);
    const result = spawnSync(
      "python3",
      [
        "-I",
        "-c",
        `
import importlib.util, os, subprocess
from pathlib import Path
spec = importlib.util.spec_from_file_location("a", "scripts/production/age_backup.py")
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
root = Path(os.environ["WORK"])
subprocess.run(["tar", "-czf", str(root / "minio.tar.gz"), "-C", str(root), "minio"], check=True)
out = m.encrypt_file(root / "minio.tar.gz", root / "minio.tar.gz.age", Path(os.environ["RECIPIENTS"]))
assert m.is_age_file(out)
`,
      ],
      {
        cwd: ROOT,
        encoding: "utf8",
        env: { PATH: process.env.PATH, WORK: work, RECIPIENTS: recipients },
      }
    );
    assert.equal(result.status, 0, result.stderr);
    const encrypted = readFileSync(join(work, "minio.tar.gz.age"));
    assert.ok(!encrypted.includes(SECRET));
    const restored = join(work, "restored");
    mkdirSync(restored);
    assert.equal(
      spawnSync("age", [
        "-d",
        "-i",
        identity,
        "-o",
        join(restored, "m.tar.gz"),
        join(work, "minio.tar.gz.age"),
      ]).status,
      0
    );
    assert.equal(
      spawnSync("tar", ["-xzf", join(restored, "m.tar.gz"), "-C", restored])
        .status,
      0
    );
    assert.equal(
      readFileSync(join(restored, "minio", "bucket", "obs.json"), "utf8"),
      SECRET
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("weather backup encrypts the elasticsearch and minio trees after services restart", () => {
  const source = readFileSync(
    join(ROOT, "scripts/production/weather-backup.py"),
    "utf8"
  );
  const restart = source.indexOf('["docker", "start"]');
  const tree = source.indexOf('for tree in ("elasticsearch", "minio")');
  const sync = source.indexOf('"s3", "sync", str(root)');
  assert.ok(restart > 0 && tree > restart && sync > tree);
  assert.match(source, ENCRYPT_TREE);
  assert.ok(!source.includes("ignore_errors"));
});

const WEATHER_PYTHON = `
import importlib.util, json, os, shutil, subprocess
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
spec = importlib.util.spec_from_file_location("backup", "scripts/production/weather-backup.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
module.age_backup.RECIPIENTS = Path(os.environ["RECIPIENTS"])
capture = Path(os.environ["CAPTURE"])
empty = os.environ["EMPTY_BUCKETS"] == "1"
secret = os.environ["SECRET"].encode()
def run(args, **kwargs):
    if "get-bucket-lifecycle-configuration" in args:
        return SimpleNamespace(stdout=json.dumps({"Rules": [{"Status": "Enabled", "Expiration": {"Days": 30}}]}))
    if args[:2] == ["docker", "ps"]:
        if "label=com.docker.compose.service=elasticsearch" in args:
            return SimpleNamespace(stdout="es\\n")
        if "label=com.docker.compose.service=postgres" in args:
            return SimpleNamespace(stdout="pg\\n")
        return SimpleNamespace(stdout="writer\\n")
    if "pg_dump" in " ".join(args):
        kwargs["stdout"].write(b"dump" + secret)
    elif args[:2] == ["docker", "cp"]:
        if os.environ["NO_ES"] != "1":
            target = Path(args[3])
            target.mkdir()
            (target / "index-0").write_bytes(secret)
    elif args[:3] == ["aws", "s3api", "list-buckets"]:
        return SimpleNamespace(stdout=json.dumps({"Buckets": [{"Name": "bucket1"}]}))
    elif args[:3] == ["aws", "s3", "sync"] and args[3].startswith("s3://bucket1"):
        if not empty:
            target = Path(args[4])
            target.mkdir(parents=True)
            (target / "obs.json").write_bytes(secret)
    elif args[:3] == ["aws", "s3", "sync"]:
        shutil.copytree(args[3], capture)
    elif args[:2] == ["docker", "run"]:
        kwargs["stdout"].write(b"tar" + secret)
    elif args[:3] == ["aws", "s3api", "head-object"]:
        key = args[args.index("--key") + 1]
        return SimpleNamespace(stdout=json.dumps({"ContentLength": (capture / key.split("/", 3)[3]).stat().st_size}))
    return SimpleNamespace(stdout="")
def inspect(container):
    project, service = ("wis", "elasticsearch") if container == "es" else ("surface", "postgres") if container == "pg" else ("wis", "writer")
    return {"State": {"Running": True}, "Config": {"Labels": {"com.docker.compose.project": project, "com.docker.compose.service": service}}}
def es(container, method, path, data=None):
    return {"snapshot": {"state": "SUCCESS"}} if "wait_for_completion" in path else {}
source = Path(os.environ["SOURCE"])
archives = {name: {"type": "bind", "source": str(source), "include": ["media"]} for name in ["surface-files", "wis2box-config", "wis2box-auth", "mosquitto-config", "grafana", "prometheus", "loki"]}
config = dict(environment="staging", wis2box_project="wis", surface_project="surface", minio_endpoint="http://minio.test", archive_image="example@sha256:" + "a" * 64, archives=archives)
env = {"MINIO_BACKUP_ACCESS_KEY_ID": "minio-test-access-01", "MINIO_BACKUP_SECRET_ACCESS_KEY": "minio-test-secret-01", "DO_SPACES_BUCKET": "b", "DO_SPACES_ENDPOINT": "https://example.test"}
with patch.object(module, "run", run), patch.object(module, "inspect", inspect), patch.object(module, "es_request", es), patch.dict(os.environ, env):
    module.backup(config, lock_held=True)
`;

function weatherRun(emptyBuckets, noEs = false) {
  const work = mkdtempSync(join(tmpdir(), "weather-e2e-"));
  try {
    const bin = join(work, "bin");
    mkdirSync(bin);
    for (const tool of [
      "bash",
      "head",
      "tail",
      "grep",
      "cat",
      "tar",
      "gzip",
      "python3",
    ]) {
      for (const dir of ["/usr/bin", "/bin"]) {
        if (existsSync(join(dir, tool)) && !existsSync(join(bin, tool))) {
          symlinkSync(join(dir, tool), join(bin, tool));
        }
      }
    }
    writeFileSync(join(bin, "age"), AGE_STUB, { mode: 0o700 });
    const recipients = join(work, "recipients.txt");
    writeFileSync(recipients, "age1stubrecipient\n");
    const source = join(work, "source");
    mkdirSync(source);
    const capture = join(work, "capture");
    const run = spawnSync(join(bin, "python3"), ["-I", "-c", WEATHER_PYTHON], {
      cwd: ROOT,
      encoding: "utf8",
      env: {
        PATH: bin,
        RECIPIENTS: recipients,
        CAPTURE: capture,
        SOURCE: source,
        SECRET,
        EMPTY_BUCKETS: emptyBuckets ? "1" : "0",
        NO_ES: noEs ? "1" : "0",
      },
    });
    const keys = existsSync(capture) ? walk(capture) : [];
    const heads = Object.fromEntries(
      keys.map((key) => [
        key,
        readFileSync(join(capture, key))
          .subarray(0, AGE_HEADER.length)
          .toString(),
      ])
    );
    return { run, keys, heads };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

test("weather backup syncs only age files and minio-buckets.json", () => {
  const { run, keys, heads } = weatherRun(false);
  assert.equal(run.status, 0, run.stderr);
  for (const key of keys) {
    assert.ok(key === "minio-buckets.json" || key.endsWith(".age"), key);
    if (key.endsWith(".age")) {
      assert.equal(heads[key], AGE_HEADER, key);
    }
  }
  assert.ok(keys.includes("elasticsearch.tar.gz.age"));
  assert.ok(keys.includes("minio.tar.gz.age"));
  assert.ok(keys.includes("surface.dump.age"));
});

test("weather backup with no MinIO objects ships an empty encrypted archive", () => {
  const { run, keys } = weatherRun(true);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, NO_MINIO_COPY);
  assert.ok(keys.includes("minio.tar.gz.age"));
  assert.ok(!keys.some((key) => key.startsWith("minio/")));
});

test("weather backup fails when the elasticsearch copy is missing", () => {
  const { run, keys } = weatherRun(false, true);
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, ES_COPY_MISSING);
  assert.deepEqual(keys, []);
});

function treeFailure({ failTar }) {
  const work = mkdtempSync(join(tmpdir(), "age-tree-fail-"));
  try {
    const bin = join(work, "bin");
    mkdirSync(bin);
    for (const tool of ["bash", "head", "tail", "grep", "cat", "python3"]) {
      symlinkSync(`/usr/bin/${tool}`, join(bin, tool));
    }
    writeFileSync(
      join(bin, "age"),
      failTar ? AGE_STUB : "#!/bin/bash\ncat >/dev/null\nexit 1\n",
      { mode: 0o700 }
    );
    writeFileSync(
      join(bin, "tar"),
      failTar ? "#!/bin/bash\nexit 2\n" : "#!/bin/bash\necho data\n",
      { mode: 0o700 }
    );
    const recipients = join(work, "recipients.txt");
    writeFileSync(recipients, "age1stubrecipient\n");
    mkdirSync(join(work, "tree"));
    const result = spawnSync(
      join(bin, "python3"),
      [
        "-I",
        "-c",
        `
import importlib.util, os
from pathlib import Path
spec = importlib.util.spec_from_file_location("a", "scripts/production/age_backup.py")
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
work = Path(os.environ["WORK"])
try:
    m.encrypt_tree(work / "tree", work / "tree.tar.gz.age", Path(os.environ["RECIPIENTS"]))
except m.AgeError:
    pass
else:
    raise AssertionError("failure accepted")
`,
      ],
      {
        cwd: ROOT,
        encoding: "utf8",
        env: { PATH: bin, WORK: work, RECIPIENTS: recipients },
      }
    );
    return {
      result,
      files: readdirSync(work).filter((f) => f.startsWith("tree.")),
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

test("encrypt_tree raises and leaves no output when tar exits non-zero", () => {
  const { result, files } = treeFailure({ failTar: true });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(files, []);
});

test("encrypt_tree raises and leaves no output when age exits non-zero", () => {
  const { result, files } = treeFailure({ failTar: false });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(files, []);
});

test("the age stub refuses to encrypt when the input argument is dropped", () => {
  const work = mkdtempSync(join(tmpdir(), "age-stub-drop-"));
  try {
    const stub = join(work, "age");
    writeFileSync(stub, AGE_STUB, { mode: 0o700 });
    writeFileSync(join(work, "r.txt"), "age1stubrecipient\n");
    const dropped = spawnSync(
      stub,
      ["-R", join(work, "r.txt"), "-o", join(work, "o.age")],
      { stdio: ["ignore", "pipe", "pipe"] }
    );
    assert.notEqual(dropped.status, 0);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
