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

const WARNING_ANNOTATION = /::warning::/u;

const ENCRYPTED_UPLOAD = /\.dump\.age s3:\/\/\S+\.dump\.age$/u;
const INSTALL_HINT = /apt-get install -y age/u;
const UNENCRYPTED = /unencrypted/u;
const EREGISTER_UPLOAD = /aws s3 cp .*eregister_/u;
const HEARTBEAT =
  "https://uptime.betterstack.com/api/v1/heartbeat/DoNotEcho123";

const workflow = readFileSync(
  new URL("../../.github/workflows/backup-database.yml", import.meta.url),
  "utf8"
);
const steps = workflow
  .split("      - name: ")
  .slice(1)
  .filter((block) => block.includes("        run: |\n"))
  .map((block) => {
    const [name] = block.split("\n");
    const script = block
      .split("        run: |\n")[1]
      .split("\n")
      .filter((line) => line.startsWith("          ") || !line.trim())
      .map((line) => line.slice(10))
      .join("\n");
    return { name, script };
  });

for (const scenario of [
  "without CMS",
  "with CMS",
  "CMS dump failure",
  "eRegister dump failure",
  "restore failure",
]) {
  test(`established production backup: ${scenario}`, () => {
    const root = mkdtempSync(join(tmpdir(), "production-backup-"));
    try {
      const bin = join(root, "bin");
      mkdirSync(bin);
      const backup = join(root, "backups");
      const log = join(root, "calls");
      const envFile = join(root, "env");
      writeFileSync(envFile, "");
      writeFileSync(
        join(bin, "docker"),
        `#!/bin/bash
printf '%s\\n' "$*" >> "$TEST_LOG"
if [[ "$*" == *"pg_dump"* && "$*" == *"gms_cms"* && "$TEST_SCENARIO" == "CMS dump failure" ]]; then exit 1; fi
if [[ "$*" == *"pg_dump"* && "$*" == *"eregister"* && "$TEST_SCENARIO" == "eRegister dump failure" ]]; then exit 1; fi
if [[ "$*" == *"pg_restore"* && "$TEST_SCENARIO" == "restore failure" ]]; then exit 1; fi
if [[ "$1" == cp && "$2" == grenmet-db-1:/tmp/backup.dump ]]; then echo dump > "$3"; fi
if [[ "$*" == *"SELECT COUNT"* ]]; then echo 3; fi
`,
        { mode: 0o700 }
      );
      writeFileSync(
        join(bin, "aws"),
        '#!/bin/bash\nprintf "aws %s\\n" "$*" >> "$TEST_LOG"\n',
        { mode: 0o700 }
      );
      writeFileSync(join(bin, "age"), AGE_STUB, { mode: 0o700 });
      // Records that a heartbeat was sent, never the credential-bearing address.
      writeFileSync(
        join(bin, "curl"),
        '#!/bin/bash\n[[ "$*" != *betterstack* ]] || echo "address in arguments" >> "$TEST_LOG"\ngrep -q "^url = \\"https://uptime.betterstack.com/" || exit 3\necho "curl heartbeat" >> "$TEST_LOG"\n[[ "$TEST_CURL_FAILS" == 1 ]] && exit 22\nexit 0\n',
        { mode: 0o700 }
      );
      const env = {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        BACKUP_DIR: backup,
        RUNNER_TEMP: root,
        GITHUB_RUN_ID: "42",
        AGE_RECIPIENTS: new URL(
          "../../infra/backups/age-recipients.txt",
          import.meta.url
        ).pathname,
        BACKUP_RETENTION_DAYS: "30",
        POSTGRES_USER: "test",
        AWS_ACCESS_KEY_ID: "test",
        AWS_SECRET_ACCESS_KEY: "test",
        AWS_DEFAULT_REGION: "nyc3",
        DO_SPACES_BUCKET: "existing-backups",
        DO_SPACES_ENDPOINT: "https://example.test",
        GITHUB_ENV: envFile,
        TEST_LOG: log,
        TEST_SCENARIO: scenario,
        CMS_BACKUP_PATH: "",
        BACKUP_HEARTBEAT_URL: HEARTBEAT,
        TEST_CURL_FAILS: "0",
      };
      let status = 0;
      for (const step of steps) {
        if (scenario === "without CMS" && step.name.includes("gms_cms"))
          continue;
        const result = spawnSync("bash", ["-c", step.script], {
          env,
          encoding: "utf8",
          timeout: 10_000,
        });
        status = result.status;
        if (status !== 0) break;
        for (const line of readFileSync(envFile, "utf8").trim().split("\n")) {
          const index = line.indexOf("=");
          if (index > 0) env[line.slice(0, index)] = line.slice(index + 1);
        }
      }
      const calls = readFileSync(log, "utf8");
      const fails = scenario.endsWith("failure");
      const databaseCount = scenario === "without CMS" ? 6 : 7;
      assert.equal(status === 0, !fails);
      assert.equal(
        (calls.match(/aws s3 cp/gu) || []).length,
        fails ? 0 : databaseCount
      );
      if (!fails) {
        assert.ok(calls.includes("-d eregister"));
        assert.match(calls, EREGISTER_UPLOAD);
        // Events lives in the main database dump: no separate events dump.
        assert.ok(!calls.includes("-d events"));
        assert.equal((calls.match(/pg_restore/gu) || []).length, databaseCount);
        assert.ok(calls.includes("s3://existing-backups/production/"));
        assert.ok(calls.lastIndexOf("pg_restore") < calls.indexOf("aws s3 cp"));
        // Only encrypted objects leave the host, and no plaintext dump stays behind.
        const uploads = calls.match(/aws s3 cp \S+ \S+/gu) || [];
        assert.equal(uploads.length, databaseCount);
        for (const upload of uploads) {
          assert.match(upload, ENCRYPTED_UPLOAD);
        }
        assert.deepEqual(
          readdirSync(backup).filter((name) => name.endsWith(".dump")),
          []
        );
        assert.equal(
          readdirSync(backup).filter((name) => name.endsWith(".dump.age"))
            .length,
          databaseCount
        );
      }
      // The heartbeat means "all seven databases are safe off the host": it is
      // sent once, last, and never for a failed or CMS-less backup.
      const heartbeats = (calls.match(/curl heartbeat/gu) || []).length;
      assert.equal(heartbeats, scenario === "with CMS" ? 1 : 0);
      if (heartbeats) {
        assert.ok(
          calls.lastIndexOf("aws s3") < calls.indexOf("curl heartbeat")
        );
      }
      // The address goes to curl on stdin, never in its arguments.
      assert.ok(!calls.includes("address in arguments"));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

const heartbeatStep = steps.find(
  (step) => step.name === "Report success to monitoring"
);

function runHeartbeat(extra) {
  const root = mkdtempSync(join(tmpdir(), "production-backup-"));
  try {
    const bin = join(root, "bin");
    mkdirSync(bin);
    const log = join(root, "calls");
    writeFileSync(log, "");
    writeFileSync(
      join(bin, "curl"),
      '#!/bin/bash\n[[ "$*" != *betterstack* ]] || echo "address in arguments" >> "$TEST_LOG"\ngrep -q "^url = \\"https://uptime.betterstack.com/" || exit 3\necho "curl heartbeat" >> "$TEST_LOG"\n[[ "$TEST_CURL_FAILS" == 1 ]] && exit 22\nexit 0\n',
      { mode: 0o700 }
    );
    const result = spawnSync("bash", ["-c", heartbeatStep.script], {
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        TEST_LOG: log,
        TEST_CURL_FAILS: "0",
        CMS_BACKUP_PATH: "/var/backups/grenmet/gms_cms.dump",
        ...extra,
      },
      encoding: "utf8",
      timeout: 10_000,
    });
    return {
      status: result.status,
      output: result.stdout + result.stderr,
      sent: readFileSync(log, "utf8").includes("curl heartbeat"),
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("backup heartbeat: the monitoring step is the last step", () => {
  assert.equal(steps.at(-1).name, "Report success to monitoring");
});

test("backup heartbeat: no secret sends nothing and passes", () => {
  const result = runHeartbeat({});
  assert.equal(result.status, 0);
  assert.equal(result.sent, false);
});

test("backup heartbeat: an address that is not a Better Stack heartbeat fails without being echoed", () => {
  for (const url of [
    "https://example.test/api/v1/heartbeat/DoNotEcho123",
    "http://uptime.betterstack.com/api/v1/heartbeat/DoNotEcho123",
    "https://uptime.betterstack.com/api/v1/heartbeat/DoNotEcho123?x=1",
    "https://user:DoNotEcho123@uptime.betterstack.com/api/v1/heartbeat/a",
    "https://uptime.betterstack.com.evil.test/api/v1/heartbeat/DoNotEcho123",
  ]) {
    const result = runHeartbeat({ BACKUP_HEARTBEAT_URL: url });
    assert.notEqual(result.status, 0, url);
    assert.equal(result.sent, false, url);
    assert.ok(!result.output.includes("DoNotEcho123"), url);
  }
});

test("backup heartbeat: a failed delivery warns but does not fail the finished backup", () => {
  const result = runHeartbeat({
    BACKUP_HEARTBEAT_URL: HEARTBEAT,
    TEST_CURL_FAILS: "1",
  });
  assert.equal(result.status, 0);
  assert.equal(result.sent, true);
  assert.match(result.output, WARNING_ANNOTATION);
  assert.ok(!result.output.includes("DoNotEcho123"));
});

test("backup encryption: the first job step refuses to run without age and says how to install it", () => {
  const step = steps.find((item) => item.name.startsWith("Require age"));
  assert.ok(step, "an age preflight step is required");
  assert.ok(
    workflow.indexOf(step.name) < workflow.indexOf("- name: Backup app_prod")
  );
  const root = mkdtempSync(join(tmpdir(), "production-backup-"));
  try {
    const bin = join(root, "bin");
    mkdirSync(bin);
    // Only grep is reachable, so `age` is genuinely absent.
    symlinkSync("/usr/bin/grep", join(bin, "grep"));
    const result = spawnSync("/bin/bash", ["-c", step.script], {
      env: {
        PATH: bin,
        AGE_RECIPIENTS: new URL(
          "../../infra/backups/age-recipients.txt",
          import.meta.url
        ).pathname,
      },
      encoding: "utf8",
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, INSTALL_HINT);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("backup encryption: an empty recipients file stops the backup", () => {
  const step = steps.find((item) => item.name.startsWith("Require age"));
  const root = mkdtempSync(join(tmpdir(), "production-backup-"));
  try {
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "age"), "#!/bin/bash\nexit 0\n", { mode: 0o700 });
    symlinkSync("/usr/bin/grep", join(bin, "grep"));
    const recipients = join(root, "recipients.txt");
    writeFileSync(recipients, "# nothing here\n");
    const result = spawnSync("/bin/bash", ["-c", step.script], {
      env: { PATH: bin, AGE_RECIPIENTS: recipients },
      encoding: "utf8",
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, UNENCRYPTED);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("backup encryption: cleanup removes only this run's plaintext, never retained dumps", () => {
  const step = steps.find((item) => item.name === "Remove plaintext dumps");
  assert.ok(step);
  const root = mkdtempSync(join(tmpdir(), "production-backup-"));
  try {
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "docker"), "#!/bin/bash\nexit 0\n", {
      mode: 0o700,
    });
    const backups = join(root, "backups");
    mkdirSync(backups);
    const retained = join(backups, "app_prod_20260101_020000.dump");
    const mine = join(backups, "app_prod_20261210_020000.dump");
    const keptEncrypted = join(backups, "app_prod_20261210_020000.dump.age");
    for (const file of [retained, mine, keptEncrypted])
      writeFileSync(file, "x");
    writeFileSync(join(root, "backup-plaintext-42.list"), `${mine}\n`);
    const result = spawnSync("bash", ["-c", step.script], {
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        BACKUP_DIR: backups,
        RUNNER_TEMP: root,
        GITHUB_RUN_ID: "42",
      },
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(!existsSync(mine));
    assert.ok(existsSync(retained), "retained dumps must survive the cleanup");
    assert.ok(existsSync(keptEncrypted));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
