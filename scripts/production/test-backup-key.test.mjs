import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

// The owner's monthly decrypt test (docs/operations/restore-drill.md). CI has no age, so
// most cases use stand-ins; the last ones use the real age where it is installed.
const SCRIPT = new URL("test-backup-key.sh", import.meta.url).pathname;
const PATH = "/usr/bin:/bin";
const hasAge = spawnSync("age", ["--version"], { env: { PATH } }).status === 0;

const KEY = "AGE-SECRET-KEY-1MADEUPFORTHISTEST";
const hasPython = spawnSync("python3", ["--version"]).status === 0;
/** The name of a backup from so many days ago, in UTC. */
const backupName = (days, time = "020000") => {
  const day = new Date(Date.now() - days * 86_400_000).toISOString();
  return `app_prod_${day.slice(0, 10).replaceAll("-", "")}_${time}.dump.age`;
};
const NAME = backupName(1);
const HEADER = "age-encryption.org/v1\n";
const NAMED = "-- Name: app_prod; Type: DATABASE; Schema: -; Owner: postgres\n";
const SCHEMA = `${NAMED}CREATE DATABASE app_prod WITH TEMPLATE = template0;
-- Name: private_name; Type: TABLE; Schema: public; Owner: postgres
-- Name: employment_record; Type: TABLE; Schema: hr; Owner: postgres
-- Name: part_1; Type: TABLE; Schema: public; Owner: postgres
-- Name: part_1; Type: TABLE ATTACH; Schema: public; Owner: postgres
-- Name: v_names; Type: VIEW; Schema: public; Owner: postgres
-- Data for Name: private_name; Type: TABLE DATA; Schema: public; Owner: postgres
COPY public.private_name (note) FROM stdin;
`;
// More follows after the last row.
const END = `\\.
-- Name: private_name_key; Type: INDEX; Schema: public; Owner: postgres
`;
// A row can look like the line above a table.
const DUMP = `${SCHEMA}-- Name: row; Type: TABLE; Schema: public; Owner: postgres
a second row
${END}`;
const PASSPHRASE = "made-up words";

const STUBS = {
  // Opens a backup only with KEY, and fails when nobody reads all of it.
  age: `#!/bin/bash
[ "$1 $2 $4" = "-d -i --" ] || exit 64
key=$(tr -d "\\r" <"$3")
sleep "\${STUB_AGE_TAKES:-0}"
if [ -n "$STUB_AGE_ASKS" ]; then
  printf 'Enter passphrase: ' >/dev/tty
  IFS= read -rs answer </dev/tty
  [ "$answer" = "${PASSPHRASE}" ] || { echo 'age: error: reading "/dev/fd/63": incorrect passphrase' >&2; exit 1; }
fi
[ -n "$key" ] || { echo 'age: error: reading "/dev/fd/63": no secret keys found' >&2; exit 1; }
if [ -n "$STUB_AGE_SAYS" ]; then echo "age: error: $STUB_AGE_SAYS $key" >&2; exit 1; fi
[ "$(grep -v '^#\\|^$' <<<"$key")" = "${KEY}" ] || { echo "age: error: no identity matched any of the recipients" >&2; exit 1; }
tail -n +2 -- "$5" && head -c 3000000 /dev/zero || exit 1
`,
  // Like the real one it can stop before the end of the file.
  pg_restore: `#!/bin/bash
[ "$*" = "--create -f -" ] || exit 64
IFS= read -r first
printf '%s' "$STUB_DUMP"
[ -z "$STUB_RESTORE_SAYS" ] || { echo "pg_restore: error: $STUB_RESTORE_SAYS" >&2; exit 1; }
`,
  // Windows reads the file, whatever the case of its name. No other file exists there.
  "powershell.exe": `#!/bin/bash
case ":$WSLENV:" in *:KEY_FILE:*) ;; *) exit 64 ;; esac
[ "\${KEY_FILE,,}" = "\${STUB_WINDOWS_FILE,,}" ] || exit 1
printf '# created: today\\r\\n${KEY}\\r\\n'
`,
  // Knows one path, and fails for any other as the real one does.
  wslpath: `#!/bin/bash
[ "$1" = -u ] || exit 64
[ "$2" = "$STUB_WINDOWS_BACKUP" ] || { echo "wslpath: $2" >&2; exit 1; }
echo "$STUB_BACKUP"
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
  const key = join(root, "home", "my key.txt");
  writeFileSync(key, `# created: today\n# public key: age1x\n${KEY}\n`);
  return { root, backup, key };
}

/** Every file with its size, so that a copy shows wherever it was written. */
const files = (root) =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .map((path) => `${path} ${statSync(path).size}`)
    .sort();

/** Runs the test as the owner does: `typed` is what goes into the window. */
function run({ root }, typed, { args = [], ...env } = {}) {
  const before = files(root);
  const result = spawnSync("bash", [SCRIPT, ...args], {
    cwd: join(root, "tmp"),
    encoding: "utf8",
    input: `${typed}\n`,
    env: {
      PATH: `${join(root, "bin")}:${PATH}`,
      HOME: join(root, "home"),
      TMPDIR: join(root, "tmp"),
      BACKUP_DOWNLOADS: `${root}/Users/*/Downloads`,
      STUB_DUMP: DUMP,
      TZ: "UTC",
      ...env,
    },
    timeout: 20_000,
  });
  const said = result.stdout + result.stderr;
  assert.equal(said.includes("AGE-SECRET-KEY-1M"), false, "the key was shown");
  assert.equal(said.includes("private_name"), false, "contents were shown");
  assert.deepEqual(files(root), before, "a file was left");
  return {
    status: result.status,
    said,
    last: result.stdout.trimEnd().split("\n").at(-1),
  };
}

const passes = (result) => {
  assert.equal(result.last, "PASSED: 3 tables, 2 rows", result.said);
  assert.equal(result.status, 0);
};

test("key test: counts the tables and gives the line for the practice record", (t) => {
  const box = computer(t);
  const result = run(box, box.key, { args: [box.backup] });
  passes(result);
  const today = new Date().toISOString().slice(0, 7);
  assert.ok(
    result.said.includes(
      `| Open a production backup with the private key | ${today}`
    )
  );
  assert.ok(result.said.includes(`| PASSED: 3 tables, 2 rows, \`${NAME}\` |`));
});

test("key test: takes the key file in every way that a person gives it", (t) => {
  const box = computer(t);
  for (const typed of [
    box.key,
    `  ${box.key} \r`,
    `'${box.key}'`,
    `"${box.key}"`,
    "~/my key.txt",
    `\n${box.key}`,
    `Key file:\n\n${box.key}\nkept since 2026`,
  ]) {
    passes(run(box, typed));
  }
  // As Notepad on Windows saves it.
  writeFileSync(box.key, `# created: today\r\n\r\n${KEY}\r\n`);
  passes(run(box, box.key));
});

// What a person can paste by mistake: the key itself, with other lines around it.
const PASTES = {
  "the key": KEY,
  "a blank line first": `\n${KEY}\n`,
  "a title first": `Backup key\n\nPrivate: ${KEY}`,
  "Windows line ends": `# created: today\r\n\r\n${KEY}\r\n`,
  "more lines after the key": `${KEY}\nkept since 2026\n${KEY}`,
};

test("key test: does not take the key itself, and says so", (t) => {
  const box = computer(t);
  for (const pasted of Object.values(PASTES)) {
    const result = run(box, pasted);
    assert.ok(result.last.startsWith("FAILED: no key file"), result.said);
    assert.ok(result.said.includes("That is not a key file."), result.said);
    assert.equal(result.status, 1);
  }
});

test("key test: Windows reads a key file that WSL does not see", (t) => {
  const box = computer(t);
  const windows = { STUB_WINDOWS_FILE: "Q:\\keys\\my key.txt" };
  passes(run(box, '"Q:\\keys\\my key.txt"', windows));
  passes(run(box, "/mnt/q/keys/my key.txt", windows));
});

test("key test: takes a backup that is dragged in from Windows", (t) => {
  const box = computer(t);
  const kept = join(box.root, NAME);
  writeFileSync(kept, `${HEADER}dump\n`);
  // The one in Downloads would fail, so a pass shows that the given file was read.
  writeFileSync(box.backup, "cut off");
  for (const windows of [
    `D:\\my files\\${NAME}`,
    `D:/my files/${NAME}`,
    `\\\\wsl.localhost\\Ubuntu\\${NAME}`,
  ]) {
    const env = { STUB_WINDOWS_BACKUP: windows, STUB_BACKUP: kept };
    passes(run(box, box.key, { args: [windows], ...env }));
  }
});

test("key test: without a file it takes the newest app_prod backup by its name", (t) => {
  const box = computer(t);
  mkdirSync(join(box.root, "Users/a two/Downloads"), { recursive: true });
  const newest = backupName(1, "140000");
  for (const name of [newest, "app_prod_notes.age", "app_prod_99999999.age"]) {
    writeFileSync(
      join(box.root, "Users/a two/Downloads", name),
      `${HEADER}dump\n`
    );
  }
  const result = run(box, box.key);
  passes(result);
  assert.ok(result.said.includes(`Backup: ${newest}`), result.said);
});

const FAILURES = {
  "the key is another one": [
    { key: `${KEY}X` },
    "this key does not open this backup",
  ],
  "the key is cut off": [
    { STUB_AGE_SAYS: 'reading "/dev/fd/63": malformed secret key:' },
    "not an age key file",
  ],
  "the key file is empty": [{ key: "" }, "not an age key file"],
  "the passphrase of the key file is wrong": [
    { STUB_AGE_SAYS: 'reading "/dev/fd/63": incorrect passphrase' },
    "passphrase",
  ],
  "the backup is cut off": [
    { STUB_AGE_SAYS: "failed to decrypt and authenticate payload chunk" },
    "damaged or cut off",
  ],
  "age fails in another way": [{ STUB_AGE_SAYS: "x" }, "could not open"],
  "pg_restore is too old": [
    { STUB_RESTORE_SAYS: "unsupported version (1.17) in file header" },
    "too old",
  ],
  "it is not a complete dump": [
    { STUB_RESTORE_SAYS: "could not read from input file: end of file" },
    "not a complete database dump",
  ],
  "it is another database": [
    { STUB_DUMP: DUMP.replaceAll("app_prod", "wxwatch") },
    "not of the database app_prod",
  ],
  "it holds no tables": [{ STUB_DUMP: NAMED }, "holds no data"],
  "it holds no rows": [{ STUB_DUMP: SCHEMA + END }, "holds no data"],
  "the backup is given as the key": [
    {
      STUB_AGE_SAYS:
        "identity file is encrypted with age but not with a passphrase",
    },
    "not an age key file",
  ],
  "nothing is typed": [{ typed: "" }, "no key file was given"],
  "the key file is not there": [
    { typed: "/nowhere/key.txt" },
    "no key file was given",
  ],
  "Windows cannot read the key file": [
    { typed: "R:\\key.txt" },
    "could not be read",
  ],
  "nothing was downloaded": [
    { BACKUP_DOWNLOADS: "/nowhere" },
    "no app_prod backup in the Downloads folder",
  ],
  "the backup file is not there": [
    { args: [`/nowhere/${NAME}`] },
    "cannot read the backup file",
  ],
  "Windows does not know the backup file": [
    { args: [`Q:\\none\\${NAME}`] },
    "cannot read the backup file",
  ],
  "the path of the backup lost its backslashes": [
    { args: [`C:UsersmeDownloads${NAME}`] },
    "cannot read the backup file",
  ],
  "a folder is given": [{ args: ["/tmp"] }, "cannot read the backup file"],
};

for (const [label, [change, expected]] of Object.entries(FAILURES)) {
  test(`key test: says FAILED when ${label}`, (t) => {
    const box = computer(t);
    const { key, typed = box.key, ...options } = change;
    if (key !== undefined) writeFileSync(box.key, key);
    const result = run(box, typed, options);
    assert.ok(result.last.startsWith("FAILED: "), result.said);
    assert.ok(result.last.includes(expected), result.said);
    assert.ok(result.said.includes("share only the next line"), result.said);
    assert.equal(result.status, 1);
    assert.equal(result.said.includes("PASSED"), false);
  });
}

test("key test: takes only a new app_prod backup", (t) => {
  const box = computer(t);
  for (const [name, expected] of [
    [backupName(1), "PASSED: 3 tables"],
    [backupName(3), "PASSED: 3 tables"],
    [backupName(5), "is not from the last days"],
    [backupName(-2), "has a date that is still to come"],
    [NAME.replace("app_prod", "wxwatch"), "not the name of an app_prod backup"],
    [`${NAME.slice(0, -4)}\u001B[2J.age`, "not the name of an app_prod backup"],
    [`x${NAME}`, "not the name of an app_prod backup"],
  ]) {
    const file = join(box.root, name);
    writeFileSync(file, `${HEADER}dump\n`);
    const result = run(box, box.key, { args: [file] });
    assert.ok(result.last.includes(expected), result.said);
    assert.equal(result.said.includes("\u001B"), false);
  }
});

test("key test: takes the last download of the same backup", (t) => {
  // By its time, because in the sorted list " (1)" stands before the first download.
  const box = computer(t);
  const copies = ["", " (1)", " (2)", "(3)"].map(
    (copy) => `${box.backup.slice(0, -".age".length)}${copy}.age`
  );
  for (const last of copies) {
    for (const copy of copies) {
      writeFileSync(copy, copy === last ? `${HEADER}dump\n` : "cut off");
      const time = new Date(copy === last ? 2_000_000 : 1_000_000);
      utimesSync(copy, time, time);
    }
    const result = run(box, box.key);
    passes(result);
    assert.ok(result.said.includes(`\`${NAME}\` |`), result.said);
  }
});

test("key test: what it holds in memory goes through pipes only", () => {
  // bash writes a long here-string or here-document to a temporary file.
  const long = readFileSync(SCRIPT, "utf8")
    .split("\n")
    .filter((line) => line.includes("<<"));
  assert.deepEqual(long, [`read -r _ opened complete <<<"\${said##*$'\\n'}"`]);
});

// A real terminal with a shell in it, as the owner has. Each argument after the script is one
// paste or key press, a moment after the one before. Prints all that the terminal showed, and
// then the shell's history.
const TERMINAL = `
import os, pty, select, sys, time
pid, fd = pty.fork()
if pid == 0:
    os.execvp("bash", ["bash", "--norc", "--noprofile", "-i"])
shown = b""
def until(word, seconds=15):
    global shown
    end, start = time.time() + seconds, len(shown)
    while time.time() < end and word not in shown[start:]:
        if select.select([fd], [], [], 0.2)[0]:
            shown += os.read(fd, 65536)
os.write(fd, b"PS1=ready:; HISTFILE=$PWD/history\\r")
until(b"\\nready:")
os.write(fd, b"bash " + sys.argv[1].encode() + b"\\r")
until(b"Nothing shows")
for sent in sys.argv[2:]:
    time.sleep(0.2)
    os.write(fd, sent.encode())
    time.sleep(1.3)
until(b"ready:")
os.write(fd, b"history -w; stty -a | grep -q ' echo ' && printf 'echo%s' :on; echo; echo closed\\r")
until(b"\\nclosed")
os.write(fd, b"\\x04")
sys.stdout.buffer.write(shown)
sys.stdout.write("\\nHISTORY\\n" + open("history").read())
`;

async function terminal({ root }, sent, env = {}) {
  const { stdout } = await promisify(execFile)(
    "python3",
    ["-c", TERMINAL, SCRIPT, ...sent],
    {
      cwd: join(root, "tmp"),
      env: {
        PATH: `${join(root, "bin")}:${PATH}`,
        HOME: join(root, "home"),
        TERM: "dumb",
        BACKUP_DOWNLOADS: `${root}/Users/*/Downloads`,
        STUB_DUMP: DUMP,
        ...env,
      },
      timeout: 60_000,
    }
  );
  assert.equal(stdout.includes("SECRET-KEY-1M"), false, "the key was left");
  assert.equal(stdout.includes("since 2026"), false, "a line was left");
  assert.ok(stdout.includes("\nHISTORY\n"), stdout);
  assert.ok(stdout.includes("echo:on"), "the terminal does not echo again");
  return stdout.includes("PASSED: 3 tables");
}

const CTRL_C = "\u0003";
const CTRL_Z = "\u001A";
test("key test: leaves nothing of a paste for the shell", {
  skip: !hasPython && "python3 is not installed",
}, async (t) => {
  const pastes = Object.values(PASTES).map((text) =>
    text.replaceAll(/\r?\n/gu, "\r")
  );
  const cases = pastes.map((paste) => {
    const box = computer(t);
    return terminal(box, [paste, "\r", `'${box.key}'\r`]);
  });
  // Lines after the file; a key press that would put the script aside; a stop.
  const box = computer(t);
  const paste = pastes.at(-1);
  cases.push(terminal(box, [CTRL_Z + paste, "\r", `${box.key}\r${paste}`]));
  assert.deepEqual(
    await Promise.all(cases),
    cases.map(() => true)
  );
  assert.equal(await terminal(computer(t), [paste, CTRL_C]), false);
});

test("key test: leaves nothing of a paste while age works or asks", {
  skip: !hasPython && "python3 is not installed",
}, async (t) => {
  const paste = PASTES["a title first"].replaceAll("\n", "\r");
  const asks = { STUB_AGE_ASKS: "1" };
  const cases = [
    [[`${paste}\r`], { STUB_AGE_TAKES: "4" }, true],
    [[`${paste}\r`], asks, false],
    [[`${PASSPHRASE}\r${paste}\r`], asks, true],
    [[CTRL_C], asks, false],
  ];
  const results = await Promise.all(
    cases.map(([sent, env]) => {
      const box = computer(t);
      return terminal(box, [`${box.key}\r`, ...sent], env);
    })
  );
  assert.deepEqual(
    results,
    cases.map(([, , passed]) => passed)
  );
});

test("key test: says FAILED for a file that is empty or not encrypted", (t) => {
  const box = computer(t);
  writeFileSync(box.backup, "");
  const empty = run(box, box.key);
  assert.ok(empty.last.startsWith("FAILED: the backup file is empty"));
  writeFileSync(box.backup, "PGDMP\u0000\u0001 plain");
  const result = run(box, box.key);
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
  const keyLine = good.trimEnd().split("\n").at(-1);
  const withKey = (text) => {
    writeFileSync(box.key, text);
    const result = run(box, box.key);
    assert.equal(result.said.includes(keyLine.slice(20)), false);
    return result;
  };
  for (const text of [good, good.replaceAll("\n", "\r\n"), keyLine]) {
    passes(withKey(text));
  }
  const other = withKey(wrong);
  assert.ok(other.last.startsWith("FAILED: this key does not"), other.said);
  const half = withKey(keyLine.slice(0, 40));
  assert.ok(half.last.startsWith("FAILED: that file is not"), half.said);
  // In the first line, in the middle, at the end of a part, and by one byte.
  const part = 65_552;
  const start = whole.length - 300_000 - 5 * 16;
  for (const length of [100, 100_000, start + 2 * part, whole.length - 1]) {
    writeFileSync(box.backup, whole.subarray(0, length));
    const cut = withKey(good);
    assert.ok(cut.last.startsWith("FAILED: the backup file is"), cut.said);
  }
});
