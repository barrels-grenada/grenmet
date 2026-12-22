import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// The owner's monthly decrypt test (docs/operations/restore-drill.md). CI has no age, so
// most cases use stand-ins; the last ones use the real age where it is installed.
const SCRIPT = new URL("test-backup-key.sh", import.meta.url).pathname;
const hasAge = spawnSync("age", ["--version"]).status === 0;

const KEY = "AGE-SECRET-KEY-1MADEUPFORTHISTEST";
const NAME = "app_prod_20261222_020000.dump.age";
const HEADER = "age-encryption.org/v1\n";
const LIST = `;
; Archive created at 2026-12-22 02:00:00 UTC
;
215; 1259 16386 TABLE public private_name postgres
216; 1259 16390 TABLE hr employment_record postgres
217; 1259 16391 TABLE public part_1 postgres
218; 0 0 TABLE ATTACH public part_1 postgres
219; 1259 16399 VIEW public v_names postgres
3456; 0 16386 TABLE DATA public private_name postgres
`;

const STUBS = {
  // Opens a backup only with KEY, and fails when nobody reads all of it.
  age: `#!/bin/bash
[ "$1 $2 $4" = "-d -i --" ] || exit 64
key=$(tr -d "\\r" <"$3")
[ -n "$key" ] || { echo 'age: error: reading "/dev/fd/63": no secret keys found' >&2; exit 1; }
if [ -n "$STUB_AGE_SAYS" ]; then echo "age: error: $STUB_AGE_SAYS $key" >&2; exit 1; fi
[ "$(grep -v '^#' <<<"$key")" = "${KEY}" ] || { echo "age: error: no identity matched any of the recipients" >&2; exit 1; }
tail -n +2 -- "$5" && head -c 3000000 /dev/zero || exit 1
`,
  // Like the real one it stops reading after the list.
  pg_restore: `#!/bin/bash
[ "$*" = --list ] || exit 64
IFS= read -r first
[ -z "$STUB_RESTORE_SAYS" ] || { echo "pg_restore: error: $STUB_RESTORE_SAYS" >&2; exit 1; }
printf '%s' "$STUB_LIST"
`,
  // Windows reads the file, whatever the case of its name. No other file exists there.
  "powershell.exe": `#!/bin/bash
case ":$WSLENV:" in *:KEY_FILE:*) ;; *) exit 64 ;; esac
[ "\${KEY_FILE,,}" = "\${STUB_WINDOWS_FILE,,}" ] || exit 1
printf '# created: today\\r\\n${KEY}\\r\\n'
`,
};

function computer(t) {
  const root = mkdtempSync(join(tmpdir(), "backup-key-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ["bin", "tmp", "home", "Users/one/Downloads"]) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  for (const [name, body] of Object.entries(STUBS)) {
    writeFileSync(join(root, "bin", name), body);
    chmodSync(join(root, "bin", name), 0o755);
  }
  const backup = join(root, "Users/one/Downloads", NAME);
  writeFileSync(backup, `${HEADER}dump\n`);
  return { root, backup };
}

/** Runs the test as the owner does: `typed` is what goes into the window. */
function run({ root }, typed, { args = [], ...env } = {}) {
  const result = spawnSync("bash", [SCRIPT, ...args], {
    cwd: join(root, "tmp"),
    encoding: "utf8",
    input: `${typed}\n`,
    env: {
      PATH: `${join(root, "bin")}:/usr/bin:/bin`,
      HOME: join(root, "home"),
      TMPDIR: join(root, "tmp"),
      BACKUP_DOWNLOADS: `${root}/Users/*/Downloads`,
      STUB_LIST: LIST,
      ...env,
    },
    timeout: 20_000,
  });
  const said = result.stdout + result.stderr;
  assert.equal(said.includes("AGE-SECRET-KEY-1M"), false, "the key was shown");
  assert.equal(said.includes("private_name"), false, "contents were shown");
  assert.deepEqual(readdirSync(join(root, "tmp")), [], "a file was left");
  return {
    status: result.status,
    said,
    last: result.stdout.trimEnd().split("\n").at(-1),
  };
}

const passes = (result) => {
  assert.equal(result.last, "PASSED: 3 tables", result.said);
  assert.equal(result.status, 0);
};

test("key test: counts the tables and gives the line for the practice record", (t) => {
  const box = computer(t);
  const result = run(box, KEY, { args: [box.backup] });
  passes(result);
  const today = new Date().toISOString().slice(0, 7);
  assert.ok(
    result.said.includes(
      `| Open a production backup with the private key | ${today}`
    )
  );
  assert.ok(result.said.includes(`| PASSED: 3 tables, \`${NAME}\` |`));
});

test("key test: takes the key as text or as a file, as a person gives it", (t) => {
  const box = computer(t);
  const file = join(box.root, "home", "my key.txt");
  writeFileSync(file, `# created: today\n# public key: age1x\n${KEY}\n`);
  for (const typed of [
    `  ${KEY} \r`,
    `# created: today\r\n# public key: age1x\r\n${KEY}\r`,
    file,
    `'${file}'`,
    "~/my key.txt",
  ]) {
    passes(run(box, typed));
  }
});

test("key test: Windows reads a key file that WSL does not see", (t) => {
  const box = computer(t);
  const windows = { STUB_WINDOWS_FILE: "Q:\\keys\\my key.txt" };
  passes(run(box, '"Q:\\keys\\my key.txt"', windows));
  passes(run(box, "/mnt/q/keys/my key.txt", windows));
});

test("key test: without a file it takes the newest app_prod backup by its name", (t) => {
  const box = computer(t);
  mkdirSync(join(box.root, "Users/a two/Downloads"), { recursive: true });
  const newest = "app_prod_20261222_140000.dump.age";
  for (const name of [newest, "wxwatch_20261223_020000.dump.age"]) {
    writeFileSync(
      join(box.root, "Users/a two/Downloads", name),
      `${HEADER}dump\n`
    );
  }
  const result = run(box, KEY);
  passes(result);
  assert.ok(result.said.includes(`Backup: ${newest}`), result.said);
});

const FAILURES = {
  "the key is another one": [
    `${KEY}X`,
    {},
    "this key does not open this backup",
  ],
  "the key is cut off": [
    KEY,
    { STUB_AGE_SAYS: 'reading "/dev/fd/63": malformed secret key:' },
    "not an age private key",
  ],
  "the passphrase of the key file is wrong": [
    KEY,
    { STUB_AGE_SAYS: 'reading "/dev/fd/63": incorrect passphrase' },
    "passphrase",
  ],
  "the backup is cut off": [
    KEY,
    { STUB_AGE_SAYS: "failed to decrypt and authenticate payload chunk" },
    "damaged or cut off",
  ],
  "age fails in another way": [KEY, { STUB_AGE_SAYS: "x" }, "could not open"],
  "pg_restore is too old": [
    KEY,
    { STUB_RESTORE_SAYS: "unsupported version (1.17) in file header" },
    "too old",
  ],
  "it is not a dump": [
    KEY,
    { STUB_RESTORE_SAYS: "input file does not appear to be a valid archive" },
    "not a readable database dump",
  ],
  "it holds no tables": [KEY, { STUB_LIST: ";\n" }, "holds no tables"],
  "nothing is typed": ["", {}, "no key was given"],
  "the key file is not there": ["/nowhere/key.txt", {}, "no key file"],
  "Windows cannot read the key file": ["R:\\key.txt", {}, "could not be read"],
  "nothing was downloaded": [
    KEY,
    { BACKUP_DOWNLOADS: "/nowhere" },
    "no app_prod backup in the Downloads folder",
  ],
  "the backup file is not there": [
    KEY,
    { args: ["/nowhere/app_prod.dump.age"] },
    "cannot read the backup file",
  ],
};

for (const [label, [typed, options, expected]] of Object.entries(FAILURES)) {
  test(`key test: says FAILED when ${label}`, (t) => {
    const result = run(computer(t), typed, options);
    assert.ok(result.last.startsWith("FAILED: "), result.said);
    assert.ok(result.last.includes(expected), result.said);
    assert.equal(result.status, 1);
    assert.equal(result.said.includes("PASSED"), false);
  });
}

test("key test: says FAILED for a file that is not encrypted", (t) => {
  const box = computer(t);
  writeFileSync(box.backup, "PGDMP\u0000\u0001 plain");
  const result = run(box, KEY);
  assert.ok(result.last.startsWith("FAILED: this is not an encrypted backup"));
});

test("key test: with the real age, only the right key and a whole file pass", {
  skip: !hasAge && "age is not installed",
}, (t) => {
  const box = computer(t);
  rmSync(join(box.root, "bin/age"));
  const [good, wrong] = [1, 2].map(
    () => spawnSync("age-keygen", { encoding: "utf8" }).stdout
  );
  const { stdout: recipient } = spawnSync("age-keygen", ["-y"], {
    encoding: "utf8",
    input: good,
  });
  const { stdout: whole } = spawnSync("age", ["-r", recipient.trim()], {
    input: Buffer.alloc(300_000, "dump\n"),
  });
  writeFileSync(box.backup, whole);
  const typed = good.trimEnd();
  const keyLine = typed.split("\n").at(-1);
  for (const key of [typed, keyLine]) {
    const result = run(box, key);
    passes(result);
    assert.equal(result.said.includes(keyLine.slice(20)), false);
  }
  const other = run(box, wrong.trimEnd());
  assert.ok(other.last.startsWith("FAILED: this key does not"), other.said);
  const half = run(box, keyLine.slice(0, 40));
  assert.ok(half.last.startsWith("FAILED: what you gave is not"), half.said);
  // In the first line, in the middle, at the end of a part, and by one byte.
  const part = 65_552;
  const start = whole.length - 300_000 - 5 * 16;
  for (const length of [100, 100_000, start + 2 * part, whole.length - 1]) {
    writeFileSync(box.backup, whole.subarray(0, length));
    const cut = run(box, keyLine);
    assert.ok(cut.last.startsWith("FAILED: the backup file is"), cut.said);
  }
});
