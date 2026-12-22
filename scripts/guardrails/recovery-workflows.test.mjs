// Point-in-time recovery (#2195, docs/operations/pitr.md): what the workflows must
// pass to a deploy, and that the image outside the release is scanned.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const read = (path) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const deploy = read(".github/workflows/deploy.yml");
const scan = read(".github/workflows/recovery-image-scan.yml");
const REQUIRED = /\$\{(PITR_[A-Z0-9_]+):\?/gu;
const SECRET = /^PITR_(?:R2_|WALG_PGP_)/u;
const RUN_STEP = /id: approved\n {8}run: \|\n((?: {10}.*\n|\n)+)/u;
const LINE_START = /^ {2}(?=\S)/mu;
const expression = (name) => `\${{ ${name} }}`;

test("a deploy gets the recovery switch and every value the overlay requires", () => {
  const overlay = read("infra/docker/docker-compose.pitr.yml");
  const names = [...overlay.matchAll(REQUIRED)].map((match) => match[1]);
  assert.ok(names.length >= 7, `found ${names}`);
  for (const name of ["PITR_ENABLED", ...names]) {
    // The image comes from a reviewed file, never from a setting.
    if (name === "PITR_POSTGRES_IMAGE") {
      assert.equal(deploy.includes(name), false);
      continue;
    }
    // GitHub hides secrets in the public logs, not variables.
    const source = SECRET.test(name) ? "secrets" : "vars";
    const line = `${name}: ${expression(`${source}.${name}`)}`;
    assert.equal(deploy.split(line).length - 1, 1, line);
  }
});

const job = (name) =>
  scan
    .split("\njobs:\n")[1]
    .split(LINE_START)
    .find((block) => block.startsWith(`${name}:`));

const PULL_REQUEST_PATHS =
  /^ {2}pull_request:\n {4}branches: \[dev\]\n {4}types: \[(.*)\].*\n {4}paths:\n((?: {6}- .*\n)+)/mu;
const DAILY = /^ {2}schedule:\n {4}- cron: "\d+ \d+ \* \* \*"\n/mu;
const CONDITION = /^ {4}if: (.*)$/mu;
const condition = (name) => CONDITION.exec(job(name))?.[1];

test("the recovery image is scanned when it changes, when it is approved and every day", () => {
  const [, types, paths] = PULL_REQUEST_PATHS.exec(scan);
  // The default three, and a pull request whose base is changed to dev.
  assert.equal(types, "opened, synchronize, reopened, edited");
  assert.ok(paths.includes("- infra/postgres/pitr/**\n"));
  assert.ok(paths.includes("- scripts/production/recovery-image.txt\n"));
  assert.match(scan, DAILY);
  assert.equal(
    condition("build"),
    expression("github.event_name == 'pull_request'")
  );
  // Every trigger: the pull request that approves an image, the schedule and by hand.
  assert.equal(condition("published"), undefined);
  for (const name of ["build", "published"]) {
    assert.ok(job(name).includes("uses: ./.github/actions/scan-image"), name);
    assert.equal(job(name).includes("continue-on-error"), false, name);
  }
  assert.ok(
    job("published").includes(
      `image: ${expression("steps.approved.outputs.image")}`
    )
  );
  assert.ok(job("published").includes("source: remote"));
});

test("a failed daily scan of the approved image alerts the owner", () => {
  assert.ok(job("alert").includes("    needs: published\n"));
  assert.equal(
    condition("alert"),
    expression(
      "always() && github.event_name != 'pull_request' && needs.published.result != 'success'"
    )
  );
  assert.ok(job("alert").includes("gh issue comment"));
});

test("the recovery image scan never publishes an image", () => {
  assert.ok(job("build").includes("push: false"));
  assert.equal(scan.includes("push: true"), false);
  assert.equal(scan.includes("packages: write"), false);
});

// Without the caller's GIT_* values: in a git hook they point at the real repository.
const CLEAN_ENV = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))
);
const IDENTITY = ["-c", "user.name=t", "-c", "user.email=t@t.invalid"];
const git = (cwd, ...words) =>
  assert.equal(
    spawnSync("git", [...IDENTITY, ...words], { cwd, env: CLEAN_ENV }).status,
    0,
    words.join(" ")
  );

/**
 * Runs the step that reads the approved image, on a file with this text. With `base`, as
 * on a pull request: the last commit is a merge, and its first parent holds that text.
 */
function approved(text, base) {
  const directory = mkdtempSync(join(tmpdir(), "recovery-image-"));
  try {
    mkdirSync(join(directory, "scripts/production"), { recursive: true });
    const file = join(directory, "scripts/production/recovery-image.txt");
    if (base !== undefined) {
      git(directory, "init", "-q");
      writeFileSync(file, base);
      git(directory, "add", "-A");
      git(directory, "commit", "-qm", "base");
    }
    if (text !== null) writeFileSync(file, text);
    if (base !== undefined)
      git(directory, "commit", "-qam", "merge", "--allow-empty");
    const [, body] = RUN_STEP.exec(job("published"));
    const { status } = spawnSync("bash", ["-eo", "pipefail", "-c", body], {
      cwd: directory,
      env: {
        PATH: process.env.PATH,
        GITHUB_EVENT_NAME: base === undefined ? "schedule" : "pull_request",
        GITHUB_OUTPUT: join(directory, "output"),
        GITHUB_STEP_SUMMARY: join(directory, "summary"),
      },
    });
    if (status !== 0) return "refused";
    const output = join(directory, "output");
    return existsSync(output) ? readFileSync(output, "utf8") : "not asked";
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

const APPROVED = `ghcr.io/barrels-grenada/postgres-walg@sha256:${"c".repeat(64)}`;

test("a pull request scans the image it approves, not the one already in use", () => {
  const next = `${APPROVED.replace("ccc", "ddd")}\n`;
  for (const [base, text, expected] of [
    ["# none yet\n", next, `image=${next}`],
    [`${APPROVED}\n`, next, `image=${next}`],
    [`${APPROVED}\n`, `${APPROVED}\n`, "not asked"],
    [`${APPROVED}\n`, "# none yet\n", "image=\n"],
    ["# none yet\n", "postgres:18\n", "refused"],
    ["# none yet\n", `# note\r${APPROVED}\n`, "refused"],
  ])
    assert.equal(approved(text, base), expected, text);
});

test("the daily scan takes the approved digest, and only that", () => {
  const image = APPROVED;
  for (const [text, expected] of [
    [null, "refused"],
    ["# none yet\n", "image=\n"],
    [`# approved\n\n${image}\n`, `image=${image}\n`],
    [`${image}\n${image}\n`, "refused"],
    [`# note\u0000b\n${image}\n`, "refused"],
    ["ghcr.io/barrels-grenada/postgres-walg:latest\n", "refused"],
    [`${image.replace("barrels-grenada", "someone")}\n`, "refused"],
    // Line breaks of another kind, which some readers would split at.
    ...["\r", "\f", "\v", "\u0085", "\u2028"].map((lineBreak) => [
      `# note${lineBreak}${image}\n`,
      "refused",
    ]),
  ])
    assert.equal(approved(text), expected, String(text));
});

test("the scan reads the file that deploys read", (t) => {
  const settings = read("scripts/production/render-env.py");
  if (!settings.includes("PITR_ENABLED"))
    return t.skip("the deploy scripts do not support recovery yet");
  assert.ok(settings.includes('"recovery-image.txt"'));
});
