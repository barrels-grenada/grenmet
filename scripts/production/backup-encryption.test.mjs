import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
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

// #2356: every database dump that leaves the host is encrypted with age first.
const ROOT = new URL("../../", import.meta.url).pathname;
const RECIPIENTS = join(ROOT, "infra/backups/age-recipients.txt");
const PUBLIC_RECIPIENT =
  "age1n4776t4jwg0qwlmur0yywsu0g6qe59scrrhtdzkrmn65snz43vdsh7m995";
const AGE_HEADER = "age-encryption.org/v1\n";
const hasAge = spawnSync("age", ["--version"]).status === 0;

const YAML_FILE = /\.ya?ml$/u;
const AGE_ENCRYPT_STEP = /age -R "\$AGE_RECIPIENTS"/u;
const AGE_PREFLIGHT = /command -v age/u;
const UPLOAD_OF_DUMP_VARIABLE = /aws s3 (?:cp|sync|mv) "?\$\{?\w*BACKUP_PATH/u;
const UPLOAD_OF_BACKUP_PATH = /aws s3 (?:cp|sync|mv) "\$backup_path"/u;
const S3_CP = /aws s3 cp/u;
const ENCRYPTED_PATH = /\$encrypted_path/u;
const AGE_OBJECT_KEY = /object_key="[^"]*\.age"/u;
const PLAINTEXT_CLEANUP = /rm -f -- "\$plaintext"/u;
const BLANKET_DUMP_DELETE = /-name "\*\.dump"[^\n]*-delete/u;
const REQUIRE_AGE_CALL = /age_backup\.require_age\(\)/u;
const ENCRYPT_CALL = /age_backup\.encrypt_file\(/u;
const UNLINK = /unlink/u;
const INSTALL_HINT = /apt-get install -y age/u;
const DUMP_STAMP = /TIMESTAMP=\$\(date[^)]*\)/gu;
const AGE_INSTALL = /apt-get install -y --no-install-recommends age\b/u;

const read = (path) => readFileSync(join(ROOT, path), "utf8");
const workflows = readdirSync(join(ROOT, ".github/workflows"))
  .filter((name) => YAML_FILE.test(name))
  .map((name) => ({ name, text: read(`.github/workflows/${name}`) }));
const pythonScripts = readdirSync(join(ROOT, "scripts/production"))
  .filter((name) => name.endsWith(".py"))
  .map((name) => ({ name, text: read(`scripts/production/${name}`) }));

const PY_UPLOADS = /"s3",\s*"(?:cp|sync|mv)"/u;
const UPLOADS = /aws s3 (?:cp|sync|mv)|put-object/u;

test("the recipients file is tracked by git, not swallowed by .gitignore", () => {
  const tracked = spawnSync(
    "git",
    ["ls-files", "--error-unmatch", "infra/backups/age-recipients.txt"],
    { cwd: ROOT }
  );
  assert.equal(
    tracked.status,
    0,
    "infra/backups/age-recipients.txt must be committed"
  );
  const ignored = spawnSync(
    "git",
    ["check-ignore", "-q", "infra/backups/age-recipients.txt"],
    { cwd: ROOT }
  );
  assert.equal(
    ignored.status,
    1,
    "infra/backups/age-recipients.txt is ignored"
  );
});

test("everything else under infra/backups stays ignored", () => {
  for (const name of [
    "x.dump.age",
    "key.txt",
    "identity.age",
    "archive.tar.gz",
    "success.json",
    "age-recipients.txt.bak",
  ]) {
    const ignored = spawnSync(
      "git",
      ["check-ignore", "-q", `infra/backups/${name}`],
      { cwd: ROOT }
    );
    assert.equal(ignored.status, 0, `${name} must be ignored`);
  }
});

test("the committed recipient is a public age key and no private key is committed", () => {
  const lines = readFileSync(RECIPIENTS, "utf8")
    .split("\n")
    .filter((line) => line.trim() && !line.startsWith("#"));
  assert.deepEqual(lines, [PUBLIC_RECIPIENT]);
  for (const { name, text } of workflows) {
    assert.ok(!text.includes("AGE-SECRET-KEY-"), name);
  }
});

test("a workflow that dumps a database and uploads it must encrypt first", () => {
  const dumpers = workflows.filter(
    ({ text }) => text.includes("pg_dump") && UPLOADS.test(text)
  );
  assert.ok(dumpers.length > 0, "backup-database.yml must be found");
  for (const { name, text } of dumpers) {
    assert.match(text, AGE_ENCRYPT_STEP, `${name}: no age step`);
    assert.match(text, AGE_PREFLIGHT, `${name}: no age preflight`);
    // The object key and the uploaded file are the .age file, never the dump.
    assert.ok(!UPLOAD_OF_DUMP_VARIABLE.test(text), name);
    assert.ok(!UPLOAD_OF_BACKUP_PATH.test(text), name);
    for (const line of text.split("\n").filter((l) => S3_CP.test(l))) {
      assert.match(line, ENCRYPTED_PATH, `${name}: ${line.trim()}`);
    }
    assert.match(text, AGE_OBJECT_KEY, name);
    assert.match(text, PLAINTEXT_CLEANUP, name);
    assert.ok(
      !BLANKET_DUMP_DELETE.test(text.split("Remove old backups")[0]),
      `${name}: cleanup must not delete retained dumps`
    );
  }
});

test("a script that dumps a database and uploads it must encrypt through age_backup", () => {
  const dumpers = pythonScripts.filter(
    ({ text }) => text.includes("pg_dump") && PY_UPLOADS.test(text)
  );
  assert.ok(dumpers.length >= 2, "backup-core.py and weather-backup.py");
  for (const { name, text } of dumpers) {
    assert.match(text, REQUIRE_AGE_CALL, `${name}: no preflight`);
    assert.match(text, ENCRYPT_CALL, `${name}: no encryption`);
    assert.match(text, UNLINK, `${name}: plaintext is not removed`);
  }
});

test("the restore drill and the freshness gate accept the .age object names", () => {
  const result = spawnSync(
    "python3",
    [
      "-c",
      `
import importlib.util
spec = importlib.util.spec_from_file_location("d", "scripts/production/restore-drill.py")
d = importlib.util.module_from_spec(spec); spec.loader.exec_module(d)
for suffix in (".dump", ".dump.age"):
    assert d.parse_daily_key("production/2026/12/10/app_prod_20261210_020000" + suffix)[0] == "app_prod"
`,
    ],
    { cwd: ROOT, encoding: "utf8" }
  );
  assert.equal(result.status, 0, result.stderr);
});

// ── age_backup.py ────────────────────────────────────────────────────────────

// A directory holding the age stub, put first on PATH so these tests run without age.
function stubDir() {
  const dir = mkdtempSync(join(tmpdir(), "age-stub-"));
  writeFileSync(join(dir, "age"), AGE_STUB, { mode: 0o700 });
  return dir;
}

function agePython(body, { env = {}, path } = {}) {
  return spawnSync(
    "/usr/bin/python3",
    [
      "-c",
      `
import importlib.util, pathlib, sys
spec = importlib.util.spec_from_file_location("age_backup", "scripts/production/age_backup.py")
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
${body}
`,
    ],
    {
      cwd: ROOT,
      encoding: "utf8",
      env: {
        ...process.env,
        ...env,
        ...(path === undefined ? {} : { PATH: path }),
      },
    }
  );
}

test("age_backup refuses without age and names the install step", () => {
  const empty = mkdtempSync(join(tmpdir(), "age-none-"));
  try {
    const result = agePython("sys.exit(m.main(['x', 'check']))", {
      path: empty,
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, INSTALL_HINT);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test("age_backup refuses a recipients file with no key", () => {
  const dir = mkdtempSync(join(tmpdir(), "age-rec-"));
  const stub = stubDir();
  try {
    writeFileSync(join(dir, "r.txt"), "# nothing\n");
    const result = agePython(
      `
try:
    m.require_age(${JSON.stringify(join(dir, "r.txt"))})
except m.AgeError:
    sys.exit(7)
`,
      { path: `${stub}:${process.env.PATH}` }
    );
    assert.equal(result.status, 7, result.stderr);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(stub, { recursive: true, force: true });
  }
});

test("age_backup writes an age file, refuses empty input and leaves no partial file", () => {
  const dir = mkdtempSync(join(tmpdir(), "age-enc-"));
  const stub = stubDir();
  try {
    const plain = join(dir, "x.dump");
    writeFileSync(plain, "PGDMP-rows");
    const out = join(dir, "x.dump.age");
    const path = `${stub}:${process.env.PATH}`;
    const ok = agePython(
      `m.encrypt_file(${JSON.stringify(plain)}, ${JSON.stringify(out)})`,
      { path }
    );
    assert.equal(ok.status, 0, ok.stderr);
    assert.ok(
      readFileSync(out).subarray(0, AGE_HEADER.length).toString() === AGE_HEADER
    );
    assert.ok(!existsSync(`${out}.partial`));
    const empty = join(dir, "e.dump");
    writeFileSync(empty, "");
    const refused = agePython(
      `m.encrypt_file(${JSON.stringify(empty)}, ${JSON.stringify(join(dir, "e.age"))})`,
      { path }
    );
    assert.notEqual(refused.status, 0);
    assert.ok(!existsSync(join(dir, "e.age")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(stub, { recursive: true, force: true });
  }
});

test("every dump is named by UTC, like the day folder it goes to", () => {
  const { text } = workflows.find(({ name }) => name === "backup-database.yml");
  const stamps = text.match(DUMP_STAMP);
  assert.equal(stamps.length, 7);
  for (const stamp of stamps) {
    assert.equal(stamp, "TIMESTAMP=$(date -u +%Y%m%d_%H%M%S)");
  }
  assert.ok(text.includes("UPLOAD_DATE=$(date -u +%Y/%m/%d)"));
});

test("CI installs age before the tests with the real one", () => {
  const { text } = workflows.find(({ name }) => name === "ci-web.yml");
  const job = text.slice(text.indexOf("name: Repository Guardrails\n"));
  const install = job.search(AGE_INSTALL);
  assert.ok(install !== -1);
  assert.ok(install < job.indexOf("run: pnpm test:delivery\n"));
});

test("real age: the output hides the dump contents", {
  skip: hasAge
    ? false
    : "age is not installed on this machine; the stub tests above cover the fail-closed logic",
}, () => {
  const dir = mkdtempSync(join(tmpdir(), "age-real-"));
  try {
    const plain = join(dir, "x.dump");
    writeFileSync(plain, "PGDMP-secret-rows");
    const out = join(dir, "x.dump.age");
    const ok = agePython(
      `m.encrypt_file(${JSON.stringify(plain)}, ${JSON.stringify(out)})`
    );
    assert.equal(ok.status, 0, ok.stderr);
    const bytes = readFileSync(out);
    assert.ok(bytes.subarray(0, AGE_HEADER.length).toString() === AGE_HEADER);
    assert.ok(!bytes.includes("PGDMP-secret-rows"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ── backup-core.py end to end with fake docker and aws ───────────────────────

function coreRun({ ageOnPath }) {
  const work = mkdtempSync(join(tmpdir(), "core-enc-"));
  try {
    const bin = join(work, "bin");
    mkdirSync(bin);
    const bucket = join(work, "bucket");
    mkdirSync(bucket);
    writeFileSync(
      join(bin, "docker"),
      `#!/bin/bash
case "$*" in
  "ps -q"*) echo abc123 ;;
  *psql*) printf 'app_x\\nwx\\nwp\\njan\\ntr\\ner\\ncms\\n' ;;
  *pg_dump*) printf 'PGDMP-secret-rows' ;;
  *pg_restore*) cat >/dev/null ;;
esac
`
    );
    writeFileSync(
      join(bin, "aws"),
      `#!/bin/bash
if [[ "$1" == s3api && "$2" == get-bucket-lifecycle-configuration ]]; then
  echo '{"Rules":[{"Status":"Enabled","Expiration":{"Days":30},"Filter":{"Prefix":""}}]}'
elif [[ "$1" == s3api && "$2" == list-objects-v2 ]]; then
  echo '{}'
elif [[ "$1" == s3 && "$2" == cp ]]; then
  mkdir -p "$BUCKET/$(dirname "\${4#s3://*/}")"; cp "$3" "$BUCKET/\${4#s3://*/}"
elif [[ "$1" == s3api && "$2" == head-object ]]; then
  key=$(printf '%s\\n' "$@" | grep -A1 -x -- --key | tail -1)
  echo "{\\"ContentLength\\": $(stat -c %s "$BUCKET/$key")}"
fi
`
    );
    for (const tool of ["docker", "aws"]) chmodSync(join(bin, tool), 0o755);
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
    if (ageOnPath) writeFileSync(join(bin, "age"), AGE_STUB, { mode: 0o700 });
    const config = join(work, "production.env");
    writeFileSync(
      config,
      [
        "POSTGRES_DB=app_x",
        "WXWATCH_DB_NAME=wx",
        "WXPRODUCTS_DB_NAME=wp",
        "JANITORIAL_DB_NAME=jan",
        "TRANSPORT_DB_NAME=tr",
        "EREGISTER_DB_NAME=er",
        "CMS_DB_NAME=cms",
      ].join("\n")
    );
    const backups = join(work, "backups");
    const run = spawnSync(
      join(bin, "python3"),
      ["scripts/production/backup-core.py", "production", "grenmet", config],
      {
        cwd: ROOT,
        encoding: "utf8",
        env: {
          PATH: bin,
          BUCKET: bucket,
          BACKUP_DIR: backups,
          DO_SPACES_BUCKET: "b",
          DO_SPACES_ENDPOINT: "https://example.test",
          AWS_ACCESS_KEY_ID: "test",
          AWS_SECRET_ACCESS_KEY: "test",
          AWS_DEFAULT_REGION: "nyc3",
        },
      }
    );
    const keys = [];
    const walk = (dir, prefix = "") => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory())
          walk(join(dir, entry.name), `${prefix}${entry.name}/`);
        else keys.push(`${prefix}${entry.name}`);
      }
    };
    walk(bucket);
    const local = [];
    if (existsSync(backups)) {
      const files = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          if (entry.isDirectory()) files(join(dir, entry.name));
          else local.push(entry.name);
        }
      };
      files(backups);
    }
    const objects = keys.map((key) => ({
      key,
      body: readFileSync(join(bucket, key)),
    }));
    return { run, keys, local, objects };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

test("backup-core uploads and keeps only .age objects", {}, () => {
  const { run, keys, local, objects } = coreRun({ ageOnPath: true });
  assert.equal(run.status, 0, run.stderr + run.stdout);
  const dumps = keys.filter((key) => key.includes(".dump"));
  assert.equal(dumps.length, 7);
  assert.ok(
    dumps.every((key) => key.endsWith(".dump.age")),
    dumps.join()
  );
  for (const { key, body } of objects.filter((o) => o.key.includes(".dump"))) {
    assert.ok(
      body.subarray(0, AGE_HEADER.length).toString() === AGE_HEADER,
      key
    );
  }
  assert.ok(
    local.every((name) => !name.endsWith(".dump")),
    local.join()
  );
  const marker = objects.find((o) => o.key.endsWith("/latest-success.json"));
  assert.ok(marker.body.toString().includes(".dump.age"));
});

test("backup-core stops before any dump or upload when age is missing", () => {
  const { run, keys, local } = coreRun({ ageOnPath: false });
  assert.equal(run.status, 1);
  assert.match(run.stderr, INSTALL_HINT);
  assert.deepEqual(keys, []);
  assert.deepEqual(local, []);
});
